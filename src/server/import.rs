//! `hatch import-pingvin`: copy users, upload links, shares and files from a Pingvin Share
//! data folder (`pingvin-share.db` plus `uploads/shares/<share>/<file>`).
//!
//! Ids are kept, so old links (`/s/<id>`, `/share/<id>`, `/api/shares/<id>/files/<file>`) keep
//! working, and Pingvin's argon2 password hashes (accounts and shares) verify as they are.
//! Running it again only adds what is still missing, so it can catch up after a first pass.

use super::db::{FileRow, ReverseShare, Share, User};
use super::storage::Storage;
use super::{shares, State};
use crate::util;
use anyhow::Context;
use rusqlite::{types::Value, Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Default, Debug)]
pub struct Report {
    pub users: usize,
    pub upload_links: usize,
    pub shares: usize,
    pub files: usize,
    pub bytes: u64,
    pub notes: Vec<String>,
}

/// Pingvin (Prisma on SQLite) stores dates as milliseconds; older rows may hold text.
fn secs(v: Value) -> i64 {
    match v {
        Value::Integer(ms) => ms / 1000,
        Value::Text(t) => chrono::DateTime::parse_from_rfc3339(&t)
            .map(|d| d.timestamp())
            .or_else(|_| chrono::NaiveDateTime::parse_from_str(&t, "%Y-%m-%d %H:%M:%S").map(|d| d.and_utc().timestamp()))
            .unwrap_or(0),
        _ => 0,
    }
}

fn flag(v: Value) -> bool {
    matches!(v, Value::Integer(n) if n != 0)
}

pub async fn import_pingvin(state: &State, dir: &Path, skip_emails: &[String]) -> anyhow::Result<Report> {
    let db_path = dir.join("pingvin-share.db");
    let src = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("can't open {}", db_path.display()))?;
    let mut report = Report::default();
    let now = util::now();
    let skip: HashSet<String> = skip_emails.iter().map(|e| e.trim().to_lowercase()).collect();

    // Users: same id, so shares keep their owner.
    let mut users = HashSet::new();
    let rows: Vec<(String, Value, String, String, Option<String>, Value)> = src
        .prepare("SELECT id, createdAt, username, email, password, isAdmin FROM User")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
        .collect::<Result<_, _>>()?;
    for (id, created, username, email, password, admin) in rows {
        if skip.contains(&email.to_lowercase()) {
            report.notes.push(format!("skipped user {username} <{email}> as asked, with their shares"));
            continue;
        }
        if state.db.user(&id)?.is_some() {
            users.insert(id);
            continue;
        }
        if state.db.user_by_login(&username)?.is_some() || state.db.user_by_login(&email)?.is_some() {
            report.notes.push(format!("skipped user {username} <{email}>: that username or email is already taken here"));
            continue;
        }
        // Accounts that only signed in through OAuth/LDAP have no password: they reset it to get in.
        let password_hash = password.unwrap_or_else(|| "!".into());
        state.db.insert_user(&User { id: id.clone(), username, email, password_hash, is_admin: flag(admin), created_at: secs(created), display_name: String::new() })?;
        users.insert(id);
        report.users += 1;
    }

    // Upload links ("reverse shares").
    let mut links = HashSet::new();
    let rows: Vec<(String, Value, String, Value, String, Value, i64, Value, Value, String)> = src
        .prepare("SELECT id, createdAt, token, shareExpiration, maxShareSize, sendEmailNotification, remainingUses, simplified, publicAccess, creatorId FROM ReverseShare")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?)))?
        .collect::<Result<_, _>>()?;
    for (id, created, token, expires, max_size, notify, uses, simplified, public, creator) in rows {
        if !users.contains(&creator) {
            continue;
        }
        if state.db.reverse_share(&id)?.is_none() {
            state.db.insert_reverse_share(&ReverseShare {
                id: id.clone(),
                token,
                creator_id: creator,
                name: String::new(),
                created_at: secs(created),
                expires_at: secs(expires),
                max_share_size: max_size.trim().parse().unwrap_or(state.number("shares.max_size") as i64),
                remaining_uses: uses,
                notify: flag(notify),
                simplified: flag(simplified),
                public_access: flag(public),
            })?;
            report.upload_links += 1;
        }
        links.insert(id);
    }

    // Shares and their files.
    type ShareRow = (String, Value, Option<String>, Value, i64, Value, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<i64>);
    let rows: Vec<ShareRow> = src
        .prepare(
            "SELECT s.id, s.createdAt, s.name, s.uploadLocked, s.views, s.expiration, s.description, s.removedReason, s.creatorId, s.reverseShareId,
                    x.password, x.maxViews
             FROM Share s LEFT JOIN ShareSecurity x ON x.shareId = s.id ORDER BY s.createdAt",
        )?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?))
        })?
        .collect::<Result<_, _>>()?;
    let mut files_q = src.prepare("SELECT id, createdAt, name, size FROM File WHERE shareId = ?1 ORDER BY createdAt")?;
    for (id, created, name, locked, views, expiration, description, removed, creator, rs, password, max_views) in rows {
        if creator.as_ref().is_some_and(|c| !users.contains(c)) || rs.as_ref().is_some_and(|r| !links.contains(r)) {
            continue;
        }
        let expires_at = secs(expiration);
        if expires_at > 0 && expires_at < now {
            report.notes.push(format!("skipped {id}: expired"));
            continue;
        }
        let files: Vec<(String, Value, String, String)> =
            files_q.query_map([&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<_, _>>()?;
        let on_disk: Vec<(String, Value, String, PathBuf)> = files
            .into_iter()
            .map(|(fid, c, n, _)| {
                let p = dir.join("uploads/shares").join(&id).join(&fid);
                (fid, c, n, p)
            })
            .filter(|f| f.3.is_file())
            .collect();
        let listed: i64 = src.query_row("SELECT COUNT(*) FROM File WHERE shareId = ?1", [&id], |r| r.get(0))?;
        if on_disk.is_empty() {
            report.notes.push(format!("skipped {id}: none of its {listed} file(s) are on disk"));
            continue;
        }
        if (on_disk.len() as i64) < listed {
            report.notes.push(format!("{id}: {} of {listed} file(s) are missing on disk and were left out", listed - on_disk.len() as i64));
        }
        let mut share = match state.db.share(&id)? {
            Some(s) => s,
            None => {
                let s = Share {
                    id: id.clone(),
                    name: name.unwrap_or_default(),
                    description: description.unwrap_or_default(),
                    creator_id: creator,
                    reverse_share_id: rs,
                    created_at: secs(created),
                    expires_at,
                    completed: flag(locked),
                    zip_ready: false,
                    views,
                    password_hash: password,
                    max_views,
                    removed_reason: removed,
                    metadata: serde_json::json!({}),
                    upload_key_hash: String::new(),
                    storage: state.storage.kind.clone(),
                    sender: String::new(),
                    created_via: String::new(),
                    link: String::new(),
                    received_by: None,
                };
                state.db.insert_share(&s, &[])?;
                report.shares += 1;
                s
            }
        };
        let have: HashSet<String> = state.db.files(&id)?.into_iter().map(|f| f.id).collect();
        let mut added = false;
        for (fid, fcreated, fname, path) in on_disk {
            if have.contains(&fid) {
                continue;
            }
            let p = path.clone();
            let (size, sha) = tokio::task::spawn_blocking(move || -> std::io::Result<(u64, String)> {
                let mut f = std::fs::File::open(&p)?;
                let mut h = Sha256::new();
                let size = std::io::copy(&mut f, &mut h)?;
                Ok((size, hex::encode(h.finalize())))
            })
            .await??;
            state.storage.put_file(&Storage::file_key(&id, &fid), &path).await.with_context(|| format!("uploading {}", path.display()))?;
            let name = util::clean_file_name(&fname);
            let mime = mime_guess::from_path(&name).first_or_octet_stream().essence_str().to_string();
            state.db.insert_file(&FileRow { id: fid, share_id: id.clone(), name, size: size as i64, mime, sha256: sha, created_at: secs(fcreated) })?;
            report.files += 1;
            report.bytes += size;
            added = true;
        }
        if added && share.zip_ready {
            share.zip_ready = false;
            state.db.update_share(&share)?;
        }
        if share.completed && !share.zip_ready && state.flag("shares.zip_enabled") && state.db.files(&id)?.len() > 1 {
            shares::build_zip(state, &id).await.with_context(|| format!("zipping {id}"))?;
        }
        println!("  {id}: {} file(s)", state.db.files(&id)?.len());
    }
    Ok(report)
}

/// The importer reads a real Pingvin layout; this lets tests build one.
#[cfg(test)]
pub fn pingvin_schema() -> &'static str {
    r#"
CREATE TABLE "User" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL, "updatedAt" DATETIME NOT NULL, "username" TEXT NOT NULL,
  "email" TEXT NOT NULL, "password" TEXT, "isAdmin" BOOLEAN NOT NULL DEFAULT false, "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
  "totpVerified" BOOLEAN NOT NULL DEFAULT false, "totpSecret" TEXT, "ldapDN" TEXT);
CREATE TABLE "ReverseShare" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL, "token" TEXT NOT NULL, "shareExpiration" DATETIME NOT NULL,
  "maxShareSize" TEXT NOT NULL, "sendEmailNotification" BOOLEAN NOT NULL, "remainingUses" INTEGER NOT NULL, "simplified" BOOLEAN NOT NULL DEFAULT false,
  "publicAccess" BOOLEAN NOT NULL DEFAULT true, "creatorId" TEXT NOT NULL);
CREATE TABLE "Share" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL, "name" TEXT, "uploadLocked" BOOLEAN NOT NULL DEFAULT false,
  "isZipReady" BOOLEAN NOT NULL DEFAULT false, "views" INTEGER NOT NULL DEFAULT 0, "expiration" DATETIME NOT NULL, "description" TEXT,
  "removedReason" TEXT, "creatorId" TEXT, "reverseShareId" TEXT, "storageProvider" TEXT NOT NULL DEFAULT 'LOCAL');
CREATE TABLE "ShareSecurity" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL, "password" TEXT, "maxViews" INTEGER, "shareId" TEXT);
CREATE TABLE "File" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL, "name" TEXT NOT NULL, "size" TEXT NOT NULL, "shareId" TEXT NOT NULL);
"#
}
