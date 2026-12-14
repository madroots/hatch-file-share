//! SQLite database: users, tokens, shares, files, upload links, settings.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

pub struct Db(Mutex<Connection>);

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    display_name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reverse_shares (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    max_share_size INTEGER NOT NULL,
    remaining_uses INTEGER NOT NULL,
    notify INTEGER NOT NULL DEFAULT 0,
    simplified INTEGER NOT NULL DEFAULT 0,
    public_access INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    creator_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    reverse_share_id TEXT REFERENCES reverse_shares(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    zip_ready INTEGER NOT NULL DEFAULT 0,
    views INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    max_views INTEGER,
    removed_reason TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    upload_key_hash TEXT NOT NULL DEFAULT '',
    storage TEXT NOT NULL DEFAULT 'local',
    sender TEXT NOT NULL DEFAULT '',
    created_via TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS share_recipients (
    share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    email TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_share ON files(share_id);
CREATE INDEX IF NOT EXISTS shares_creator ON shares(creator_id);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

#[derive(Clone, Debug, Serialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub email: String,
    #[serde(skip)]
    pub password_hash: String,
    pub is_admin: bool,
    pub created_at: i64,
    /// Full name shown to people the user shares with; empty means "use the username".
    pub display_name: String,
}

impl User {
    /// The name to show other people: the display name, or the username when none is set.
    pub fn shown_name(&self) -> &str {
        if self.display_name.is_empty() { &self.username } else { &self.display_name }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Token {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub name: String,
    pub prefix: String,
    pub scopes: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub last_used_at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Share {
    pub id: String,
    pub name: String,
    pub description: String,
    pub creator_id: Option<String>,
    pub reverse_share_id: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
    pub completed: bool,
    pub zip_ready: bool,
    pub views: i64,
    #[serde(skip)]
    pub password_hash: Option<String>,
    pub max_views: Option<i64>,
    pub removed_reason: Option<String>,
    pub metadata: serde_json::Value,
    #[serde(skip)]
    pub upload_key_hash: String,
    pub storage: String,
    /// Who sent it, as typed on an upload-link page.
    pub sender: String,
    /// Name of the API key that created it, if an agent did.
    pub created_via: String,
    /// Custom link (`/s/<link>`) chosen while it was a draft; empty for none. The id never changes,
    /// so stored files keep their keys.
    pub link: String,
    /// Owner of the upload link it came through (read-only, joined in).
    #[serde(skip)]
    pub received_by: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FileRow {
    pub id: String,
    pub share_id: String,
    pub name: String,
    pub size: i64,
    pub mime: String,
    pub sha256: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ReverseShare {
    pub id: String,
    pub token: String,
    pub creator_id: String,
    pub name: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub max_share_size: i64,
    pub remaining_uses: i64,
    pub notify: bool,
    pub simplified: bool,
    pub public_access: bool,
}

fn user_row(r: &Row) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        username: r.get(1)?,
        email: r.get(2)?,
        password_hash: r.get(3)?,
        is_admin: r.get::<_, i64>(4)? != 0,
        created_at: r.get(5)?,
        display_name: r.get(6)?,
    })
}
const USER_COLS: &str = "id, username, email, password_hash, is_admin, created_at, display_name";

fn token_row(r: &Row) -> rusqlite::Result<Token> {
    Ok(Token {
        id: r.get(0)?,
        user_id: r.get(1)?,
        kind: r.get(2)?,
        name: r.get(3)?,
        prefix: r.get(4)?,
        scopes: r.get(5)?,
        created_at: r.get(6)?,
        expires_at: r.get(7)?,
        last_used_at: r.get(8)?,
    })
}
const TOKEN_COLS: &str = "id, user_id, kind, name, prefix, scopes, created_at, expires_at, last_used_at";

fn share_row(r: &Row) -> rusqlite::Result<Share> {
    let meta: String = r.get(13)?;
    Ok(Share {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        creator_id: r.get(3)?,
        reverse_share_id: r.get(4)?,
        created_at: r.get(5)?,
        expires_at: r.get(6)?,
        completed: r.get::<_, i64>(7)? != 0,
        zip_ready: r.get::<_, i64>(8)? != 0,
        views: r.get(9)?,
        password_hash: r.get(10)?,
        max_views: r.get(11)?,
        removed_reason: r.get(12)?,
        metadata: serde_json::from_str(&meta).unwrap_or(serde_json::json!({})),
        upload_key_hash: r.get(14)?,
        storage: r.get(15)?,
        sender: r.get(16)?,
        created_via: r.get(17)?,
        link: r.get(18)?,
        received_by: r.get(19)?,
    })
}
macro_rules! share_cols {
    () => {
        "id, name, description, creator_id, reverse_share_id, created_at, expires_at, completed, zip_ready, views, password_hash, max_views, removed_reason, metadata, upload_key_hash, storage, sender, created_via, link"
    };
}
const SHARE_COLS: &str = share_cols!();
/// Stored columns plus the owner of the upload link the share came through.
const SHARE_SELECT: &str =
    concat!(share_cols!(), ", (SELECT creator_id FROM reverse_shares WHERE reverse_shares.id = shares.reverse_share_id)");

fn file_row(r: &Row) -> rusqlite::Result<FileRow> {
    Ok(FileRow {
        id: r.get(0)?,
        share_id: r.get(1)?,
        name: r.get(2)?,
        size: r.get(3)?,
        mime: r.get(4)?,
        sha256: r.get(5)?,
        created_at: r.get(6)?,
    })
}
const FILE_COLS: &str = "id, share_id, name, size, mime, sha256, created_at";

fn rs_row(r: &Row) -> rusqlite::Result<ReverseShare> {
    Ok(ReverseShare {
        id: r.get(0)?,
        token: r.get(1)?,
        creator_id: r.get(2)?,
        name: r.get(3)?,
        created_at: r.get(4)?,
        expires_at: r.get(5)?,
        max_share_size: r.get(6)?,
        remaining_uses: r.get(7)?,
        notify: r.get::<_, i64>(8)? != 0,
        simplified: r.get::<_, i64>(9)? != 0,
        public_access: r.get::<_, i64>(10)? != 0,
    })
}
const RS_COLS: &str = "id, token, creator_id, name, created_at, expires_at, max_share_size, remaining_uses, notify, simplified, public_access";

pub type DbResult<T> = rusqlite::Result<T>;

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(SCHEMA)?;
        // Columns added after the first release: CREATE TABLE IF NOT EXISTS leaves older databases without them.
        for (table, col) in [("shares", "sender"), ("shares", "created_via"), ("users", "display_name"), ("shares", "link")] {
            let present = conn.prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2")?.exists([table, col])?;
            if !present {
                conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} TEXT NOT NULL DEFAULT ''"), [])?;
            }
        }
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS shares_link ON shares(link) WHERE link != ''", [])?;
        Ok(Self(Mutex::new(conn)))
    }

    fn c(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ---------- settings ----------
    pub fn settings(&self) -> DbResult<Vec<(String, String)>> {
        let c = self.c();
        let mut st = c.prepare("SELECT key, value FROM settings")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect()
    }
    pub fn set_setting(&self, key: &str, value: Option<&str>) -> DbResult<()> {
        let c = self.c();
        match value {
            Some(v) => c.execute(
                "INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, v],
            )?,
            None => c.execute("DELETE FROM settings WHERE key = ?1", params![key])?,
        };
        Ok(())
    }

    // ---------- users ----------
    pub fn user_count(&self) -> DbResult<i64> {
        self.c().query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
    }
    pub fn insert_user(&self, u: &User) -> DbResult<()> {
        self.c().execute(
            &format!("INSERT INTO users({USER_COLS}) VALUES(?1,?2,?3,?4,?5,?6,?7)"),
            params![u.id, u.username, u.email, u.password_hash, u.is_admin as i64, u.created_at, u.display_name],
        )?;
        Ok(())
    }
    pub fn user(&self, id: &str) -> DbResult<Option<User>> {
        self.c()
            .query_row(&format!("SELECT {USER_COLS} FROM users WHERE id = ?1"), [id], user_row)
            .optional()
    }
    pub fn user_by_login(&self, login: &str) -> DbResult<Option<User>> {
        self.c()
            .query_row(
                &format!("SELECT {USER_COLS} FROM users WHERE username = ?1 OR email = ?1"),
                [login],
                user_row,
            )
            .optional()
    }
    pub fn users(&self) -> DbResult<Vec<User>> {
        let c = self.c();
        let mut st = c.prepare(&format!("SELECT {USER_COLS} FROM users ORDER BY created_at"))?;
        let rows = st.query_map([], user_row)?;
        rows.collect()
    }
    pub fn update_user(&self, u: &User) -> DbResult<()> {
        self.c().execute(
            "UPDATE users SET username=?2, email=?3, password_hash=?4, is_admin=?5, display_name=?6 WHERE id=?1",
            params![u.id, u.username, u.email, u.password_hash, u.is_admin as i64, u.display_name],
        )?;
        Ok(())
    }
    pub fn delete_user(&self, id: &str) -> DbResult<()> {
        self.c().execute("DELETE FROM users WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn admin_count(&self) -> DbResult<i64> {
        self.c().query_row("SELECT COUNT(*) FROM users WHERE is_admin = 1", [], |r| r.get(0))
    }

    // ---------- tokens ----------
    pub fn insert_token(&self, t: &Token, hash: &str) -> DbResult<()> {
        self.c().execute(
            "INSERT INTO tokens(id, user_id, kind, name, token_hash, prefix, scopes, created_at, expires_at, last_used_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,0)",
            params![t.id, t.user_id, t.kind, t.name, hash, t.prefix, t.scopes, t.created_at, t.expires_at],
        )?;
        Ok(())
    }
    pub fn token_by_hash(&self, hash: &str) -> DbResult<Option<Token>> {
        self.c()
            .query_row(&format!("SELECT {TOKEN_COLS} FROM tokens WHERE token_hash = ?1"), [hash], token_row)
            .optional()
    }
    pub fn touch_token(&self, id: &str, at: i64) -> DbResult<()> {
        self.c().execute("UPDATE tokens SET last_used_at = ?2 WHERE id = ?1", params![id, at])?;
        Ok(())
    }
    pub fn tokens_for(&self, user_id: &str, kind: &str) -> DbResult<Vec<Token>> {
        let c = self.c();
        let mut st = c.prepare(&format!(
            "SELECT {TOKEN_COLS} FROM tokens WHERE user_id = ?1 AND kind = ?2 ORDER BY created_at DESC"
        ))?;
        let rows = st.query_map(params![user_id, kind], token_row)?;
        rows.collect()
    }
    pub fn delete_token(&self, id: &str, user_id: &str) -> DbResult<usize> {
        self.c().execute("DELETE FROM tokens WHERE id = ?1 AND user_id = ?2", params![id, user_id])
    }
    pub fn delete_token_by_hash(&self, hash: &str) -> DbResult<()> {
        self.c().execute("DELETE FROM tokens WHERE token_hash = ?1", [hash])?;
        Ok(())
    }
    pub fn delete_expired_tokens(&self, now: i64) -> DbResult<usize> {
        self.c().execute("DELETE FROM tokens WHERE expires_at > 0 AND expires_at < ?1", [now])
    }

    // ---------- shares ----------
    pub fn insert_share(&self, s: &Share, recipients: &[String]) -> DbResult<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        tx.execute(
            &format!("INSERT INTO shares({SHARE_COLS}) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)"),
            params![
                s.id, s.name, s.description, s.creator_id, s.reverse_share_id, s.created_at, s.expires_at,
                s.completed as i64, s.zip_ready as i64, s.views, s.password_hash, s.max_views,
                s.removed_reason, s.metadata.to_string(), s.upload_key_hash, s.storage, s.sender, s.created_via, s.link
            ],
        )?;
        for r in recipients {
            tx.execute("INSERT INTO share_recipients(share_id, email) VALUES(?1, ?2)", params![s.id, r])?;
        }
        tx.commit()
    }
    pub fn set_recipients(&self, share_id: &str, recipients: &[String]) -> DbResult<()> {
        let mut c = self.c();
        let tx = c.transaction()?;
        tx.execute("DELETE FROM share_recipients WHERE share_id = ?1", [share_id])?;
        for r in recipients {
            tx.execute("INSERT INTO share_recipients(share_id, email) VALUES(?1, ?2)", params![share_id, r])?;
        }
        tx.commit()
    }
    /// A share by its id or its custom link: both name it in URLs, and neither may repeat the other.
    pub fn share(&self, id: &str) -> DbResult<Option<Share>> {
        self.c()
            .query_row(&format!("SELECT {SHARE_SELECT} FROM shares WHERE id = ?1 OR (link = ?1 AND link != '')"), [id], share_row)
            .optional()
    }
    pub fn set_share_link(&self, id: &str, link: &str) -> DbResult<()> {
        self.c().execute("UPDATE shares SET link = ?2 WHERE id = ?1", params![id, link])?;
        Ok(())
    }
    pub fn update_share(&self, s: &Share) -> DbResult<()> {
        self.c().execute(
            "UPDATE shares SET name=?2, description=?3, expires_at=?4, completed=?5, zip_ready=?6, views=?7, password_hash=?8, max_views=?9, removed_reason=?10, metadata=?11, sender=?12 WHERE id=?1",
            params![
                s.id, s.name, s.description, s.expires_at, s.completed as i64, s.zip_ready as i64, s.views,
                s.password_hash, s.max_views, s.removed_reason, s.metadata.to_string(), s.sender
            ],
        )?;
        Ok(())
    }
    pub fn set_zip_ready(&self, id: &str, ready: bool) -> DbResult<()> {
        self.c().execute("UPDATE shares SET zip_ready = ?2 WHERE id = ?1", params![id, ready as i64])?;
        Ok(())
    }
    pub fn add_view(&self, id: &str) -> DbResult<()> {
        self.c().execute("UPDATE shares SET views = views + 1 WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn delete_share(&self, id: &str) -> DbResult<()> {
        self.c().execute("DELETE FROM shares WHERE id = ?1", [id])?;
        Ok(())
    }
    /// Completed shares of a user that are not expired, newest first.
    pub fn shares_by_user(&self, user_id: &str, now: i64) -> DbResult<Vec<Share>> {
        let c = self.c();
        let mut st = c.prepare(&format!(
            "SELECT {SHARE_SELECT} FROM shares WHERE creator_id = ?1 AND completed = 1 AND (expires_at = 0 OR expires_at > ?2) ORDER BY created_at DESC"
        ))?;
        let rows = st.query_map(params![user_id, now], share_row)?;
        rows.collect()
    }
    pub fn all_shares(&self) -> DbResult<Vec<Share>> {
        let c = self.c();
        let mut st = c.prepare(&format!("SELECT {SHARE_SELECT} FROM shares ORDER BY created_at DESC"))?;
        let rows = st.query_map([], share_row)?;
        rows.collect()
    }
    pub fn shares_by_reverse(&self, rs_id: &str) -> DbResult<Vec<Share>> {
        let c = self.c();
        let mut st = c.prepare(&format!(
            "SELECT {SHARE_SELECT} FROM shares WHERE reverse_share_id = ?1 AND completed = 1 ORDER BY created_at DESC"
        ))?;
        let rows = st.query_map([rs_id], share_row)?;
        rows.collect()
    }
    pub fn expired_share_ids(&self, now: i64) -> DbResult<Vec<String>> {
        self.ids("SELECT id FROM shares WHERE expires_at > 0 AND expires_at < ?1", now)
    }
    pub fn unfinished_share_ids(&self, before: i64) -> DbResult<Vec<String>> {
        self.ids("SELECT id FROM shares WHERE completed = 0 AND created_at < ?1", before)
    }
    fn ids(&self, sql: &str, arg: i64) -> DbResult<Vec<String>> {
        let c = self.c();
        let mut st = c.prepare(sql)?;
        let rows = st.query_map([arg], |r| r.get(0))?;
        rows.collect()
    }
    pub fn recipients(&self, share_id: &str) -> DbResult<Vec<String>> {
        let c = self.c();
        let mut st = c.prepare("SELECT email FROM share_recipients WHERE share_id = ?1")?;
        let rows = st.query_map([share_id], |r| r.get(0))?;
        rows.collect()
    }

    // ---------- files ----------
    pub fn insert_file(&self, f: &FileRow) -> DbResult<()> {
        self.c().execute(
            &format!("INSERT INTO files({FILE_COLS}) VALUES(?1,?2,?3,?4,?5,?6,?7)"),
            params![f.id, f.share_id, f.name, f.size, f.mime, f.sha256, f.created_at],
        )?;
        Ok(())
    }
    pub fn files(&self, share_id: &str) -> DbResult<Vec<FileRow>> {
        let c = self.c();
        let mut st = c.prepare(&format!("SELECT {FILE_COLS} FROM files WHERE share_id = ?1 ORDER BY name COLLATE NOCASE"))?;
        let rows = st.query_map([share_id], file_row)?;
        rows.collect()
    }
    pub fn file(&self, share_id: &str, file_id: &str) -> DbResult<Option<FileRow>> {
        self.c()
            .query_row(
                &format!("SELECT {FILE_COLS} FROM files WHERE share_id = ?1 AND (id = ?2 OR name = ?2) ORDER BY id = ?2 DESC LIMIT 1"),
                params![share_id, file_id],
                file_row,
            )
            .optional()
    }
    pub fn delete_file(&self, file_id: &str) -> DbResult<()> {
        self.c().execute("DELETE FROM files WHERE id = ?1", [file_id])?;
        Ok(())
    }
    pub fn share_size(&self, share_id: &str) -> DbResult<i64> {
        self.c().query_row("SELECT COALESCE(SUM(size),0) FROM files WHERE share_id = ?1", [share_id], |r| r.get(0))
    }
    pub fn totals(&self) -> DbResult<(i64, i64, i64, i64)> {
        let c = self.c();
        // Every share, unfinished drafts included: the admin list shows them too, so the counts agree.
        let shares: i64 = c.query_row("SELECT COUNT(*) FROM shares", [], |r| r.get(0))?;
        let files: i64 = c.query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))?;
        let bytes: i64 = c.query_row("SELECT COALESCE(SUM(size),0) FROM files", [], |r| r.get(0))?;
        let users: i64 = c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?;
        Ok((shares, files, bytes, users))
    }

    // ---------- reverse shares ----------
    pub fn insert_reverse_share(&self, r: &ReverseShare) -> DbResult<()> {
        self.c().execute(
            &format!("INSERT INTO reverse_shares({RS_COLS}) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)"),
            params![
                r.id, r.token, r.creator_id, r.name, r.created_at, r.expires_at, r.max_share_size,
                r.remaining_uses, r.notify as i64, r.simplified as i64, r.public_access as i64
            ],
        )?;
        Ok(())
    }
    pub fn reverse_share(&self, id_or_token: &str) -> DbResult<Option<ReverseShare>> {
        self.c()
            .query_row(
                &format!("SELECT {RS_COLS} FROM reverse_shares WHERE id = ?1 OR token = ?1"),
                [id_or_token],
                rs_row,
            )
            .optional()
    }
    pub fn reverse_shares_by_user(&self, user_id: &str) -> DbResult<Vec<ReverseShare>> {
        let c = self.c();
        let mut st = c.prepare(&format!(
            "SELECT {RS_COLS} FROM reverse_shares WHERE creator_id = ?1 ORDER BY created_at DESC"
        ))?;
        let rows = st.query_map([user_id], rs_row)?;
        rows.collect()
    }
    pub fn use_reverse_share(&self, id: &str) -> DbResult<()> {
        self.c().execute("UPDATE reverse_shares SET remaining_uses = remaining_uses - 1 WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn delete_reverse_share(&self, id: &str) -> DbResult<()> {
        self.c().execute("DELETE FROM reverse_shares WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn expired_reverse_share_ids(&self, now: i64) -> DbResult<Vec<String>> {
        self.ids("SELECT id FROM reverse_shares WHERE expires_at > 0 AND expires_at < ?1", now)
    }
}
