//! Share rules shared by the REST API and the MCP tools: creating shares,
//! receiving files (resumable chunks), completing, access checks, zips.

use super::db::{FileRow, ReverseShare, Share};
use super::storage::Storage;
use super::{mail, scan, ApiError, ApiResult, AppState, Caller, State};
use crate::util;
use axum::http::StatusCode;
use base64::Engine;
use bytes::Bytes;
use futures::{Stream, StreamExt};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tokio::io::AsyncWriteExt;

// ---------------------------------------------------------------- passwords

pub fn hash_password(pw: &str) -> ApiResult<String> {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    let salt = SaltString::generate(&mut OsRng);
    argon2::Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| anyhow::anyhow!("hashing failed: {e}").into())
}

pub fn verify_password(pw: &str, hash: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    PasswordHash::new(hash).is_ok_and(|h| argon2::Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
}

// ---------------------------------------------------------------- inputs

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct InlineFile {
    pub name: String,
    pub content: String,
    /// "text" (default) or "base64".
    pub encoding: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CreateShareInput {
    pub id: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub expiration: Option<String>,
    pub password: Option<String>,
    pub max_views: Option<i64>,
    pub recipients: Vec<String>,
    pub metadata: Option<Value>,
    pub reverse_share_token: Option<String>,
    /// Name or email of the person sending through an upload link.
    pub sender: Option<String>,
    pub files: Vec<InlineFile>,
    /// Lock the share and make it visible. Defaults to true when files are included inline.
    pub complete: Option<bool>,
}

pub fn decode_inline(f: &InlineFile) -> ApiResult<Bytes> {
    match f.encoding.as_deref().unwrap_or("text") {
        "base64" | "b64" => base64::engine::general_purpose::STANDARD
            .decode(f.content.trim())
            .map(Bytes::from)
            .map_err(|e| ApiError::bad("bad_base64", format!("{}: invalid base64 ({e})", f.name))),
        _ => Ok(Bytes::from(f.content.clone().into_bytes())),
    }
}

// ---------------------------------------------------------------- creating

pub fn valid_reverse_share(state: &AppState, token: &str) -> ApiResult<ReverseShare> {
    let rs = state
        .db
        .reverse_share(token)?
        .filter(|r| r.token == token)
        .ok_or_else(|| ApiError::not_found("Upload link not found"))?;
    if (rs.expires_at > 0 && rs.expires_at < util::now()) || rs.remaining_uses <= 0 {
        return Err(ApiError::new(StatusCode::GONE, "link_used_up", "This upload link has expired or was used up"));
    }
    Ok(rs)
}

/// Create a share. Returns it with its owner key (lets the creator add files,
/// complete or delete without an account; shown once).
pub async fn create_share(state: &State, caller: &Caller, input: CreateShareInput) -> ApiResult<(Share, String)> {
    let now = util::now();
    let reverse = match input.reverse_share_token.as_deref().filter(|t| !t.is_empty()) {
        Some(t) => Some(valid_reverse_share(state, t)?),
        None => None,
    };
    let creator_id = match (&reverse, &caller.user) {
        (_, Some(_)) => Some(caller.require("write")?.id.clone()),
        (Some(_), None) => None,
        (None, None) => {
            if !state.flag("shares.allow_anonymous") {
                return Err(ApiError::unauthorized("Sign in or use an API key to create shares"));
            }
            None
        }
    };
    if reverse.is_some() && restricts_access(input.id.as_deref(), input.password.as_deref(), input.max_views, &input.recipients) {
        return Err(not_for_upload_links());
    }
    let created_via = match (&caller.token_hash, caller.via_api_key) {
        (Some(hash), true) => state.db.token_by_hash(hash)?.map(|t| t.name).unwrap_or_default(),
        _ => String::new(),
    };

    let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            if !util::valid_share_id(id) {
                return Err(ApiError::bad("bad_id", "Share ids are 3-64 letters, digits, '-' or '_'"));
            }
            if state.db.share(id)?.is_some() {
                return Err(ApiError::bad("id_taken", "That share id is already in use"));
            }
            id.to_string()
        }
        None => {
            let len = state.number("shares.id_length").clamp(4, 32) as usize;
            let mut id = util::random_id(len);
            while state.db.share(&id)?.is_some() {
                id = util::random_id(len);
            }
            id
        }
    };

    let expires_at = if let Some(rs) = &reverse {
        rs.expires_at
    } else {
        let wanted = input.expiration.clone().unwrap_or_else(|| state.setting("shares.default_expiration"));
        let exp = util::parse_expiration(&wanted).map_err(|e| ApiError::bad("bad_expiration", e))?;
        let max = util::parse_duration_secs(&state.setting("shares.max_expiration")).unwrap_or(0);
        if max > 0 && (exp == 0 || exp > now + max) {
            return Err(ApiError::bad(
                "expiration_too_long",
                format!("Shares can expire at most {} from now", state.setting("shares.max_expiration")),
            ));
        }
        if exp != 0 && exp <= now {
            return Err(ApiError::bad("bad_expiration", "The expiration is in the past"));
        }
        exp
    };

    let recipients = clean_recipients(state, &input.recipients)?;
    let metadata = match input.metadata {
        None | Some(Value::Null) => json!({}),
        Some(v @ Value::Object(_)) => {
            if v.to_string().len() > 16_384 {
                return Err(ApiError::bad("metadata_too_big", "Metadata is limited to 16 KB of JSON"));
            }
            v
        }
        Some(_) => return Err(ApiError::bad("bad_metadata", "metadata must be a JSON object")),
    };
    let password_hash = match input.password.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => Some(hash_password(p)?),
        None => None,
    };
    let owner_key = format!("ok_{}", util::random_secret(32));
    let share = Share {
        id,
        name: input.name.unwrap_or_default().trim().chars().take(200).collect(),
        description: input.description.unwrap_or_default().chars().take(4000).collect(),
        creator_id,
        reverse_share_id: reverse.as_ref().map(|r| r.id.clone()),
        created_at: now,
        expires_at,
        completed: false,
        zip_ready: false,
        views: 0,
        password_hash,
        max_views: input.max_views.filter(|v| *v > 0),
        removed_reason: None,
        metadata,
        upload_key_hash: util::sha256_hex(owner_key.as_bytes()),
        storage: state.storage.kind.clone(),
        sender: input.sender.unwrap_or_default().trim().chars().take(200).collect(),
        created_via,
        link: String::new(),
        received_by: reverse.as_ref().map(|r| r.creator_id.clone()),
    };
    state.db.insert_share(&share, &recipients)?;

    let auto_complete = input.complete.unwrap_or(!input.files.is_empty());
    for f in &input.files {
        let data = decode_inline(f)?;
        add_file_bytes(state, &share, &f.name, data).await?;
    }
    let share = if auto_complete { complete_share(state, &share.id).await? } else { share };
    Ok((share, owner_key))
}

/// Whether options are set that only the person sharing may choose. Files sent through an
/// upload link belong to the link's owner, so the sender can't lock them or pick their link.
pub fn restricts_access(id: Option<&str>, password: Option<&str>, max_views: Option<i64>, recipients: &[String]) -> bool {
    id.is_some_and(|s| !s.trim().is_empty())
        || password.is_some_and(|p| !p.is_empty())
        || max_views.is_some_and(|v| v > 0)
        || recipients.iter().any(|r| !r.trim().is_empty())
}

pub fn not_for_upload_links() -> ApiError {
    ApiError::bad("not_allowed", "Files sent through an upload link can't have a custom link, password, view limit or recipients")
}

/// Trimmed recipient addresses; fails when emailing recipients is off or an address is malformed.
pub fn clean_recipients(state: &AppState, list: &[String]) -> ApiResult<Vec<String>> {
    let recipients: Vec<String> = list.iter().map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect();
    if !recipients.is_empty() && !state.flag("email.recipients_enabled") {
        return Err(ApiError::bad("email_disabled", "Emailing recipients is turned off on this server"));
    }
    if let Some(r) = recipients.iter().find(|r| !r.contains('@')) {
        return Err(ApiError::bad("bad_email", format!("'{r}' is not an email address")));
    }
    Ok(recipients)
}

// ---------------------------------------------------------------- permissions

/// The person who shared it, the owner of the upload link it came through, or an admin.
pub fn is_owner(caller: &Caller, share: &Share) -> bool {
    let me = caller.user_id();
    caller.is_admin()
        || (me.is_some() && (me == share.creator_id.as_deref() || me == share.received_by.as_deref()))
}

pub fn owner_key_ok(share: &Share, key: Option<&str>) -> bool {
    key.is_some_and(|k| !k.is_empty() && util::sha256_hex(k.as_bytes()) == share.upload_key_hash)
}

/// May this caller change the share (add files, complete, edit, delete)?
pub fn can_manage(caller: &Caller, share: &Share, owner_key: Option<&str>) -> ApiResult<()> {
    if owner_key_ok(share, owner_key) {
        return Ok(());
    }
    let me = caller.user_id();
    if me.is_some() && (me == share.creator_id.as_deref() || me == share.received_by.as_deref()) {
        caller.require("write")?;
        return Ok(());
    }
    if caller.is_admin() {
        return Ok(());
    }
    if caller.user.is_none() {
        return Err(ApiError::unauthorized("Sign in, send an API key, or send the share's owner key (X-Owner-Key)"));
    }
    Err(ApiError::forbidden("not_owner", "You don't own this share"))
}

/// The share named in a URL, by its id or its custom link. Callers use `share.id` from here on.
pub fn load_share(state: &AppState, id: &str) -> ApiResult<Share> {
    state.db.share(id)?.ok_or_else(|| ApiError::not_found("Share not found"))
}

/// Sets (or with "" clears) the custom link of a draft. Published links don't change: people
/// already have them.
pub fn set_link(state: &AppState, share: &mut Share, link: &str) -> ApiResult<()> {
    let link = link.trim();
    if link == share.link || (link == share.id && share.link.is_empty()) {
        return Ok(());
    }
    if share.completed {
        return Err(ApiError::bad("share_completed", "The link can't change once the share is published"));
    }
    if share.reverse_share_id.is_some() {
        return Err(not_for_upload_links());
    }
    if !link.is_empty() {
        if !util::valid_share_id(link) {
            return Err(ApiError::bad("bad_link", "Use 3-64 letters, numbers, dashes or underscores"));
        }
        if state.db.share(link)?.is_some_and(|other| other.id != share.id) {
            return Err(ApiError::new(StatusCode::CONFLICT, "link_taken", "That link is already taken"));
        }
    }
    state.db.set_share_link(&share.id, link).map_err(|e| match e {
        // Two drafts claimed the same link at once: the unique index decides.
        rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => {
            ApiError::new(StatusCode::CONFLICT, "link_taken", "That link is already taken")
        }
        e => e.into(),
    })?;
    share.link = link.to_string();
    Ok(())
}

/// May this caller see the share and its files?
pub fn check_access(state: &AppState, caller: &Caller, share: &Share, share_token: Option<&str>, owner_key: Option<&str>) -> ApiResult<bool> {
    if let Some(reason) = &share.removed_reason {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "share_removed", reason.clone()));
    }
    let owner = is_owner(caller, share) || owner_key_ok(share, owner_key);
    if owner {
        return Ok(true);
    }
    if !share.completed {
        return Err(ApiError::not_found("Share not found"));
    }
    if share.expires_at > 0 && share.expires_at < util::now() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "share_expired", "This share has expired"));
    }
    if share.password_hash.is_some() || share.max_views.is_some() {
        if !share_token.is_some_and(|t| verify_share_token(state, share, t)) {
            return Err(ApiError::forbidden("share_token_required", "This share is protected. Get a token with POST /api/v1/shares/{id}/token")
                .with(json!({ "has_password": share.password_hash.is_some() })));
        }
    }
    Ok(false)
}

type HmacSha = Hmac<Sha256>;

fn sign(state: &AppState, share: &Share, exp: i64) -> String {
    let mut mac = HmacSha::new_from_slice(state.secret.as_bytes()).expect("hmac key");
    mac.update(format!("{}.{}.{}", share.id, exp, share.created_at).as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn make_share_token(state: &AppState, share: &Share) -> String {
    let mut exp = util::now() + 86_400;
    if share.expires_at > 0 {
        exp = exp.min(share.expires_at);
    }
    format!("{exp}.{}", sign(state, share, exp))
}

pub fn verify_share_token(state: &AppState, share: &Share, token: &str) -> bool {
    let Some((exp, sig)) = token.split_once('.') else { return false };
    let Ok(exp) = exp.parse::<i64>() else { return false };
    exp >= util::now() && sign(state, share, exp) == sig
}

/// Check the password / view limit and hand out a share token (counts a view).
pub fn issue_share_token(state: &AppState, caller: &Caller, share: &Share, password: Option<&str>) -> ApiResult<String> {
    if share.removed_reason.is_some() || !share.completed {
        return Err(ApiError::not_found("Share not found"));
    }
    if is_owner(caller, share) {
        return Ok(make_share_token(state, share));
    }
    if let Some(hash) = &share.password_hash {
        match password.filter(|p| !p.is_empty()) {
            None => return Err(ApiError::forbidden("share_password_required", "This share is password protected")),
            Some(p) if !verify_password(p, hash) => return Err(ApiError::forbidden("wrong_password", "Wrong password")),
            _ => {}
        }
    }
    if let Some(max) = share.max_views {
        if share.views >= max {
            return Err(ApiError::forbidden("share_max_views_exceeded", "This share reached its view limit"));
        }
    }
    state.db.add_view(&share.id)?;
    Ok(make_share_token(state, share))
}

// ---------------------------------------------------------------- receiving files

fn share_limit(state: &AppState, share: &Share) -> ApiResult<u64> {
    let mut limit = state.number("shares.max_size");
    if let Some(rs_id) = &share.reverse_share_id {
        if let Some(rs) = state.db.reverse_share(rs_id)? {
            limit = limit.min(rs.max_share_size.max(0) as u64);
        }
    }
    Ok(limit)
}

fn staged_dir(state: &AppState, share_id: &str) -> PathBuf {
    state.staging_dir().join(share_id)
}

async fn staged_bytes(dir: &std::path::Path) -> u64 {
    let mut total = 0;
    if let Ok(mut rd) = tokio::fs::read_dir(dir).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            if let Ok(m) = e.metadata().await {
                total += m.len();
            }
        }
    }
    total
}

#[derive(Debug, serde::Serialize)]
pub struct ChunkResult {
    pub file_id: String,
    pub received_bytes: u64,
    pub complete: bool,
    pub file: Option<Value>,
}

/// Receive one piece of a file. `offset` must equal what was received so far
/// (so an interrupted upload can resume). With `is_final` the file is stored.
pub async fn receive_chunk<S, E>(
    state: &State,
    share: &Share,
    file_id: Option<String>,
    name: &str,
    offset: u64,
    mut body: S,
    is_final: bool,
) -> ApiResult<ChunkResult>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    if share.completed && share.reverse_share_id.is_some() {
        return Err(sent_files_are_fixed());
    }
    let file_id = match file_id.filter(|f| !f.is_empty()) {
        Some(f) => {
            if uuid::Uuid::parse_str(&f).is_err() {
                return Err(ApiError::bad("bad_file_id", "file_id must be the id returned by the first chunk"));
            }
            f
        }
        None => uuid::Uuid::new_v4().to_string(),
    };
    let dir = staged_dir(state, &share.id);
    tokio::fs::create_dir_all(&dir).await?;
    let part = dir.join(format!("{file_id}.part"));
    let current = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    if current != offset {
        return Err(ApiError::new(StatusCode::CONFLICT, "unexpected_offset", format!("Expected offset {current}, got {offset}"))
            .with(json!({ "expected_offset": current, "file_id": file_id })));
    }
    let limit = share_limit(state, share)?;
    let already = state.db.share_size(&share.id)? as u64 + staged_bytes(&dir).await;
    let mut file = tokio::fs::OpenOptions::new().create(true).append(true).open(&part).await?;
    let mut written = 0u64;
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| ApiError::bad("upload_interrupted", format!("Upload interrupted: {e}")))?;
        written += chunk.len() as u64;
        if already + written > limit {
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "share_too_large", format!(
                "This share may hold at most {}", util::human_size(limit)
            )));
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    drop(file);
    let received = current + written;
    if !is_final {
        return Ok(ChunkResult { file_id, received_bytes: received, complete: false, file: None });
    }
    let row = finalize_file(state, share, &file_id, name, &part).await?;
    if share.completed {
        files_changed(state, &share.id).await?;
    }
    Ok(ChunkResult { file_id, received_bytes: received, complete: true, file: Some(file_json(state, share, &row)) })
}

fn sent_files_are_fixed() -> ApiError {
    ApiError::bad("share_completed", "Files sent through an upload link can't be changed")
}

pub async fn add_file_bytes(state: &State, share: &Share, name: &str, data: Bytes) -> ApiResult<FileRow> {
    let stream = futures::stream::once(async move { Ok::<_, std::io::Error>(data) });
    let res = receive_chunk(state, share, None, name, 0, Box::pin(stream), true).await?;
    state.db.file(&share.id, &res.file_id)?.ok_or_else(|| ApiError::not_found("file vanished"))
}

async fn finalize_file(state: &State, share: &Share, file_id: &str, name: &str, part: &std::path::Path) -> ApiResult<FileRow> {
    let name = util::clean_file_name(name);
    let path = part.to_path_buf();
    let (size, sha) = tokio::task::spawn_blocking(move || -> std::io::Result<(u64, String)> {
        let mut f = std::fs::File::open(&path)?;
        let mut h = Sha256::new();
        let size = std::io::copy(&mut f, &mut h)?;
        Ok((size, hex::encode(h.finalize())))
    })
    .await
    .map_err(|e| anyhow::anyhow!(e))??;
    state.storage.put_file(&Storage::file_key(&share.id, file_id), part).await?;
    let _ = tokio::fs::remove_file(part).await;
    let mime = mime_guess::from_path(&name).first_or_octet_stream().essence_str().to_string();
    let row = FileRow {
        id: file_id.to_string(),
        share_id: share.id.clone(),
        name,
        size: size as i64,
        mime,
        sha256: sha,
        created_at: util::now(),
    };
    state.db.insert_file(&row)?;
    Ok(row)
}

pub async fn remove_file(state: &State, share: &Share, file_id: &str) -> ApiResult<()> {
    let f = state.db.file(&share.id, file_id)?.ok_or_else(|| ApiError::not_found("File not found"))?;
    if share.completed {
        if share.reverse_share_id.is_some() {
            return Err(sent_files_are_fixed());
        }
        if state.db.files(&share.id)?.len() <= 1 {
            return Err(ApiError::bad("share_empty", "A share needs at least one file; delete the share instead"));
        }
    }
    state.storage.delete(&Storage::file_key(&share.id, &f.id)).await?;
    state.db.delete_file(&f.id)?;
    if share.completed {
        files_changed(state, &share.id).await?;
    }
    Ok(())
}

/// A finished share gained or lost a file: rebuild its zip and scan what's new.
async fn files_changed(state: &State, id: &str) -> ApiResult<()> {
    state.db.set_zip_ready(id, false)?;
    let _ = state.storage.delete(&Storage::zip_key(id)).await;
    start_jobs(state, id, state.db.files(id)?.len());
    Ok(())
}

/// Zip builds running per share, so a retry doesn't start a second build beside a running one.
static ZIP_BUILDS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, usize>>> = std::sync::LazyLock::new(Default::default);

/// Counts one running build; dropping it (also when the build panics) ends the count.
struct Building(String);

impl Building {
    fn start(id: &str) -> Self {
        *ZIP_BUILDS.lock().unwrap_or_else(|e| e.into_inner()).entry(id.to_string()).or_default() += 1;
        Building(id.to_string())
    }
}

impl Drop for Building {
    fn drop(&mut self) {
        let mut builds = ZIP_BUILDS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = builds.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                builds.remove(&self.0);
            }
        }
    }
}

/// When each share's last zip build failed, so a retry can't restart a failing build back to back.
static ZIP_FAILED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, i64>>> = std::sync::LazyLock::new(Default::default);
const ZIP_RETRY_COOLDOWN_SECS: i64 = 60;

fn spawn_zip(state: &State, id: &str) {
    let st = state.clone();
    let building = Building::start(id);
    tokio::spawn(async move {
        ZIP_FAILED.lock().unwrap_or_else(|e| e.into_inner()).remove(&building.0);
        if let Err(e) = build_zip(&st, &building.0).await {
            tracing::warn!("zip for {} failed: {e:#}", building.0);
            ZIP_FAILED.lock().unwrap_or_else(|e| e.into_inner()).insert(building.0.clone(), util::now());
        }
    });
}

/// Someone who can open the share asks for its zip again, e.g. after a build failed. Nothing
/// happens when it is ready or a build is already running.
pub fn retry_zip(state: &State, share: &Share) -> ApiResult<()> {
    if !state.flag("shares.zip_enabled") {
        return Err(ApiError::bad("zip_disabled", "Downloading all files as one zip is turned off on this server"));
    }
    if !share.completed || state.db.files(&share.id)?.len() < 2 {
        return Err(ApiError::bad("zip_not_needed", "Only finished shares with more than one file have a zip"));
    }
    if share.zip_ready || ZIP_BUILDS.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&share.id) {
        return Ok(());
    }
    if let Some(at) = ZIP_FAILED.lock().unwrap_or_else(|e| e.into_inner()).get(&share.id) {
        let wait = at + ZIP_RETRY_COOLDOWN_SECS - util::now();
        if wait > 0 {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "zip_cooldown", format!("The last try failed just now. Try again in {wait} seconds.")));
        }
    }
    spawn_zip(state, &share.id);
    Ok(())
}

fn start_jobs(state: &State, id: &str, file_count: usize) {
    if file_count > 1 && state.flag("shares.zip_enabled") {
        spawn_zip(state, id);
    }
    if state.flag("scan.enabled") {
        let st = state.clone();
        let sid = id.to_string();
        tokio::spawn(async move { scan::scan_share(&st, &sid).await });
    }
}

// ---------------------------------------------------------------- completing

pub async fn complete_share(state: &State, id: &str) -> ApiResult<Share> {
    let mut share = load_share(state, id)?;
    if share.completed {
        return Err(ApiError::bad("share_completed", "Share already completed"));
    }
    let files = state.db.files(id)?;
    if files.is_empty() {
        return Err(ApiError::bad("share_empty", "Add at least one file before completing the share"));
    }
    share.completed = true;
    share.zip_ready = false;
    state.db.update_share(&share)?;
    let _ = tokio::fs::remove_dir_all(staged_dir(state, id)).await;

    if let Some(rs_id) = &share.reverse_share_id {
        if let Some(rs) = state.db.reverse_share(rs_id)? {
            state.db.use_reverse_share(&rs.id)?;
            if rs.notify {
                if let Some(owner) = state.db.user(&rs.creator_id)? {
                    let (subject, body) = mail::reverse_share_mail(state, &share);
                    mail::send_later(state.clone(), owner.email, subject, body);
                }
            }
        }
    }
    let recipients = state.db.recipients(id)?;
    if !recipients.is_empty() {
        let creator = share.creator_id.as_deref().and_then(|c| state.db.user(c).ok().flatten());
        let (subject, body) = mail::recipient_mail(state, &share, creator.as_ref());
        for r in recipients {
            mail::send_later(state.clone(), r, subject.clone(), body.clone());
        }
        // Emailed once: completing again after a reopen must not send it twice.
        state.db.set_recipients(id, &[])?;
    }
    start_jobs(state, id, files.len());
    Ok(share)
}

pub async fn reopen_share(state: &State, id: &str) -> ApiResult<Share> {
    let mut share = load_share(state, id)?;
    share.completed = false;
    share.zip_ready = false;
    state.db.update_share(&share)?;
    let _ = state.storage.delete(&Storage::zip_key(id)).await;
    Ok(share)
}

pub(crate) async fn build_zip(state: &State, share_id: &str) -> anyhow::Result<()> {
    let files = state.db.files(share_id)?;
    let zipped: Vec<String> = files.iter().map(|f| f.id.clone()).collect();
    let unchanged = || -> anyhow::Result<bool> { Ok(state.db.files(share_id)?.iter().map(|f| &f.id).eq(zipped.iter())) };
    let tmp = state.data_dir.join("tmp").join(format!("{share_id}-{}.zip", util::random_id(6)));
    let level = state.number("shares.zip_level").min(9) as i64;
    let storage = state.storage.clone();
    let handle = tokio::runtime::Handle::current();
    let tmp2 = tmp.clone();
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        use std::io::Write;
        let out = std::fs::File::create(&tmp2)?;
        let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(out));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(level))
            .large_file(true);
        let mut used = std::collections::HashSet::new();
        for f in files {
            let mut name = f.name.clone();
            let mut n = 1;
            while !used.insert(name.clone()) {
                name = format!("{n}-{}", f.name);
                n += 1;
            }
            zip.start_file(name, opts)?;
            let mut stream = handle.block_on(storage.get_stream(&Storage::file_key(&f.share_id, &f.id)))?;
            while let Some(chunk) = handle.block_on(stream.next()) {
                zip.write_all(&chunk?)?;
            }
        }
        zip.finish()?.flush()?;
        Ok(())
    })
    .await??;
    // Files changed while zipping: a newer build is on its way, so this one must not replace it.
    if !unchanged()? {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Ok(());
    }
    state.storage.put_file(&Storage::zip_key(share_id), &tmp).await?;
    let _ = tokio::fs::remove_file(&tmp).await;
    // Only mark ready if the share is still completed (it may have been reopened).
    if unchanged()? && state.db.share(share_id)?.is_some_and(|s| s.completed) {
        state.db.set_zip_ready(share_id, true)?;
    }
    Ok(())
}

// ---------------------------------------------------------------- removing

pub async fn remove_share(state: &AppState, id: &str) {
    if let Err(e) = state.storage.delete_share(id).await {
        tracing::warn!("could not delete files of {id}: {e:#}");
    }
    let _ = tokio::fs::remove_dir_all(staged_dir(state, id)).await;
    let _ = state.db.delete_share(id);
}

pub async fn remove_reverse_share(state: &AppState, id: &str) {
    for s in state.db.shares_by_reverse(id).unwrap_or_default() {
        remove_share(state, &s.id).await;
    }
    let _ = state.db.delete_reverse_share(id);
}

// ---------------------------------------------------------------- views

pub fn file_json(state: &AppState, share: &Share, f: &FileRow) -> Value {
    let base = format!("{}/api/v1/shares/{}/files/{}", state.public_url(), share.id, f.id);
    json!({
        "id": f.id,
        "name": f.name,
        "size": f.size,
        "mime": f.mime,
        "sha256": f.sha256,
        "created_at": f.created_at,
        "download_url": base,
        "view_url": format!("{base}?download=false"),
        "text_url": format!("{base}/text"),
    })
}

pub fn share_json(state: &AppState, share: &Share, files: &[FileRow], owner: bool) -> Value {
    let size: i64 = files.iter().map(|f| f.size).sum();
    let creator = share.creator_id.as_deref().and_then(|c| state.db.user(c).ok().flatten());
    let creator_name = creator.as_ref().map(|u| u.shown_name().to_string());
    let creator = creator.map(|u| u.username);
    let received_by = share.received_by.as_deref().and_then(|id| state.db.user(id).ok().flatten()).map(|u| u.shown_name().to_string());
    let reverse_share_name =
        share.reverse_share_id.as_deref().and_then(|id| state.db.reverse_share(id).ok().flatten()).map(|r| r.name);
    let mut v = json!({
        "id": share.id,
        "name": share.name,
        "description": share.description,
        "url": state.share_url(share),
        "link": share.link,
        "created_at": share.created_at,
        "expires_at": share.expires_at,
        "completed": share.completed,
        "views": share.views,
        "max_views": share.max_views,
        "has_password": share.password_hash.is_some(),
        "metadata": share.metadata,
        "size": size,
        "file_count": files.len(),
        "zip_url": if share.zip_ready { Value::String(format!("{}/api/v1/shares/{}/zip", state.public_url(), share.id)) } else { Value::Null },
        "creator": creator,
        "creator_name": creator_name,
        "received_by": received_by,
        "reverse_share_name": reverse_share_name,
        "sender": share.sender,
        "files": files.iter().map(|f| file_json(state, share, f)).collect::<Vec<_>>(),
    });
    if owner {
        v["created_via"] = json!(share.created_via);
        v["recipients"] = json!(state.db.recipients(&share.id).unwrap_or_default());
        v["reverse_share_id"] = json!(share.reverse_share_id);
        v["storage"] = json!(share.storage);
    }
    v
}

pub fn reverse_share_json(state: &AppState, rs: &ReverseShare, with_shares: bool) -> Value {
    let mut v = json!({
        "id": rs.id,
        "token": rs.token,
        "name": rs.name,
        "link": format!("{}/u/{}", state.public_url(), rs.token),
        "created_at": rs.created_at,
        "expires_at": rs.expires_at,
        "max_share_size": rs.max_share_size,
        "remaining_uses": rs.remaining_uses,
        "notify": rs.notify,
        "simplified": rs.simplified,
        "public_access": rs.public_access,
    });
    if with_shares {
        let shares: Vec<Value> = state
            .db
            .shares_by_reverse(&rs.id)
            .unwrap_or_default()
            .iter()
            .map(|s| {
                let files = state.db.files(&s.id).unwrap_or_default();
                share_json(state, s, &files, true)
            })
            .collect();
        v["shares"] = json!(shares);
    }
    v
}
