//! REST API (`/api/v1/...`). Every response is JSON; errors are
//! `{"error": "<code>", "message": "..."}`.

use super::db::{ReverseShare, User};
use super::shares::{self, CreateShareInput};
use super::storage::Storage;
use super::{issue_token, ApiError, ApiResult, Caller, JsonBody, State, VERSION};
use crate::config::{self, Kind, DEFS};
use crate::util;
use axum::{
    body::Body,
    extract::{Multipart, Path, Query, State as St},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/api/v1/info", get(info))
        .route("/api/v1/health", get(health))
        .route("/api/v1/auth/setup", post(setup))
        .route("/api/v1/auth/register", post(register))
        .route("/api/v1/auth/login", post(login))
        .route("/api/v1/auth/logout", post(logout))
        .route("/api/v1/me", get(me).patch(update_me).delete(delete_me))
        .route("/api/v1/me/password", post(change_password))
        .route("/api/v1/me/keys", get(list_keys).post(create_key))
        .route("/api/v1/me/keys/{id}", delete(delete_key))
        .route("/api/v1/shares", get(my_shares).post(create_share))
        .route("/api/v1/shares/all", get(all_shares))
        .route("/api/v1/shares/available/{id}", get(id_available))
        .route("/api/v1/shares/{id}", get(get_share).patch(update_share).delete(delete_share))
        .route("/api/v1/shares/{id}/token", post(share_token))
        .route("/api/v1/shares/{id}/complete", post(complete).delete(reopen))
        .route("/api/v1/shares/{id}/files", put(upload_chunk).post(upload_multipart))
        .route("/api/v1/shares/{id}/files/{file}", get(download).delete(delete_file))
        .route("/api/v1/shares/{id}/files/{file}/text", get(read_text))
        .route("/api/v1/shares/{id}/zip", get(download_zip).post(retry_zip))
        .route("/api/v1/upload", post(quick_upload).put(quick_upload))
        .route("/api/v1/upload/", post(quick_upload).put(quick_upload))
        .route("/api/v1/upload/{name}", post(quick_upload_named).put(quick_upload_named))
        .route("/api/v1/reverse-shares", get(my_reverse_shares).post(create_reverse_share))
        .route("/api/v1/reverse-shares/{token}", get(get_reverse_share).delete(delete_reverse_share))
        .route("/api/v1/admin/users", get(admin_users).post(admin_create_user))
        .route("/api/v1/admin/users/{id}", axum::routing::patch(admin_update_user).delete(admin_delete_user))
        .route("/api/v1/admin/settings", get(admin_settings).patch(admin_update_settings))
        .route("/api/v1/admin/stats", get(admin_stats))
        .route("/api/v1/admin/test-email", post(admin_test_email))
}

// ---------------------------------------------------------------- helpers

fn header_str(h: &HeaderMap, name: &str) -> Option<String> {
    h.get(name).and_then(|v| v.to_str().ok()).map(|s| s.to_string())
}

fn cookie(h: &HeaderMap, name: &str) -> Option<String> {
    let all = header_str(h, "cookie")?;
    all.split(';').find_map(|c| {
        let (k, v) = c.trim().split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

/// Share token from header, query or cookie; owner key from header or query.
fn credentials(h: &HeaderMap, q: &HashMap<String, String>, share_id: &str) -> (Option<String>, Option<String>) {
    let token = header_str(h, "x-share-token")
        .or_else(|| q.get("token").cloned())
        .or_else(|| cookie(h, &format!("share_{share_id}_token")));
    let owner = header_str(h, "x-owner-key").or_else(|| q.get("owner_key").cloned());
    (token, owner)
}

fn validate_account(username: &str, email: &str, password: Option<&str>) -> ApiResult<()> {
    let u = username.trim();
    if u.len() < 3 || u.len() > 32 || !u.chars().all(|c| c.is_alphanumeric() || "._-".contains(c)) {
        return Err(ApiError::bad("bad_username", "Usernames are 3-32 letters, digits, '.', '_' or '-'"));
    }
    if !email.contains('@') || email.len() < 3 {
        return Err(ApiError::bad("bad_email", "Enter a valid email address"));
    }
    if let Some(p) = password {
        if p.len() < 8 {
            return Err(ApiError::bad("weak_password", "Passwords need at least 8 characters"));
        }
    }
    Ok(())
}

/// Trimmed full name; empty means "show the username".
fn display_name(name: &str) -> ApiResult<String> {
    let n = name.trim();
    if n.chars().count() > 100 || n.chars().any(char::is_control) {
        return Err(ApiError::bad("bad_display_name", "Full names are up to 100 characters on one line"));
    }
    Ok(n.to_string())
}

fn new_user(state: &State, username: &str, display: &str, email: &str, password: &str, is_admin: bool) -> ApiResult<User> {
    validate_account(username, email, Some(password))?;
    let user = User {
        id: uuid::Uuid::new_v4().to_string(),
        username: username.trim().to_string(),
        email: email.trim().to_string(),
        password_hash: shares::hash_password(password)?,
        is_admin,
        created_at: util::now(),
        display_name: display_name(display)?,
    };
    state.db.insert_user(&user)?;
    Ok(user)
}

fn session_response(state: &State, user: &User) -> ApiResult<Json<Value>> {
    let days = state.number("session.days").max(1) as i64;
    let expires = util::now() + days * 86_400;
    let (raw, _) = issue_token(state, &user.id, "session", "sign-in", "read,write,admin", expires)?;
    Ok(Json(json!({ "token": raw, "expires_at": expires, "user": user })))
}

fn content_disposition(name: &str, inline: bool) -> String {
    let ascii: String = name.chars().map(|c| if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' { c } else { '_' }).collect();
    let mut enc = String::new();
    for b in name.as_bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(b) {
            enc.push(*b as char);
        } else {
            enc.push_str(&format!("%{b:02X}"));
        }
    }
    let kind = if inline { "inline" } else { "attachment" };
    format!("{kind}; filename=\"{ascii}\"; filename*=UTF-8''{enc}")
}

// ---------------------------------------------------------------- info

pub fn info_json(state: &State) -> Value {
    let mut v = serde_json::Map::new();
    for d in DEFS.iter().filter(|d| d.public) {
        let raw = state.setting(d.key);
        let val = match d.kind {
            Kind::Bool => json!(state.flag(d.key)),
            Kind::Number => json!(state.number(d.key)),
            _ => json!(raw),
        };
        v.insert(d.key.to_string(), val);
    }
    v.insert("setup_required".into(), json!(state.db.user_count().unwrap_or(0) == 0));
    v.insert("version".into(), json!(VERSION));
    v.insert("storage".into(), json!(state.storage.kind));
    v.insert("smtp_enabled".into(), json!(state.flag("smtp.enabled")));
    Value::Object(v)
}

async fn info(St(state): St<State>) -> Json<Value> {
    Json(info_json(&state))
}

async fn health(St(state): St<State>) -> Json<Value> {
    Json(json!({ "ok": true, "version": VERSION, "storage": state.storage.kind }))
}

// ---------------------------------------------------------------- auth

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewAccount {
    username: String,
    #[serde(default)]
    display_name: String,
    email: String,
    password: String,
}

async fn setup(St(state): St<State>, JsonBody(b): JsonBody<NewAccount>) -> ApiResult<Json<Value>> {
    if state.db.user_count()? > 0 {
        return Err(ApiError::forbidden("already_set_up", "This server already has an admin"));
    }
    let user = new_user(&state, &b.username, &b.display_name, &b.email, &b.password, true)?;
    session_response(&state, &user)
}

async fn register(St(state): St<State>, JsonBody(b): JsonBody<NewAccount>) -> ApiResult<Json<Value>> {
    if state.db.user_count()? == 0 {
        return setup(St(state), JsonBody(b)).await;
    }
    if !state.flag("shares.allow_registration") {
        return Err(ApiError::forbidden("registration_closed", "Sign-up is turned off on this server"));
    }
    let user = new_user(&state, &b.username, &b.display_name, &b.email, &b.password, false)?;
    session_response(&state, &user)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    #[serde(alias = "username", alias = "email")]
    login: String,
    password: String,
}

async fn login(St(state): St<State>, JsonBody(b): JsonBody<Login>) -> ApiResult<Json<Value>> {
    let user = state.db.user_by_login(b.login.trim())?;
    match user {
        Some(u) if shares::verify_password(&b.password, &u.password_hash) => session_response(&state, &u),
        _ => Err(ApiError::unauthorized("Wrong username or password")),
    }
}

async fn logout(St(state): St<State>, caller: Caller) -> ApiResult<StatusCode> {
    if let (Some(h), false) = (&caller.token_hash, caller.via_api_key) {
        state.db.delete_token_by_hash(h)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn me(caller: Caller) -> ApiResult<Json<Value>> {
    let u = caller.user()?;
    Ok(Json(json!({ "user": u, "scopes": caller.scopes, "via_api_key": caller.via_api_key })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateMe {
    username: Option<String>,
    display_name: Option<String>,
    email: Option<String>,
}

async fn update_me(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<UpdateMe>) -> ApiResult<Json<User>> {
    let mut u = caller.require("write")?.clone();
    if let Some(n) = b.username {
        u.username = n.trim().to_string();
    }
    if let Some(n) = b.display_name {
        u.display_name = display_name(&n)?;
    }
    if let Some(e) = b.email {
        u.email = e.trim().to_string();
    }
    validate_account(&u.username, &u.email, None)?;
    state.db.update_user(&u)?;
    Ok(Json(u))
}

async fn delete_me(St(state): St<State>, caller: Caller) -> ApiResult<StatusCode> {
    let u = caller.require("write")?.clone();
    if caller.via_api_key {
        return Err(ApiError::forbidden("not_with_key", "Delete your account from a signed-in session"));
    }
    if u.is_admin && state.db.admin_count()? <= 1 {
        return Err(ApiError::bad("last_admin", "You are the only admin; make someone else admin first"));
    }
    for s in state.db.all_shares()?.iter().filter(|s| s.creator_id.as_deref() == Some(&u.id)) {
        shares::remove_share(&state, &s.id).await;
    }
    for rs in state.db.reverse_shares_by_user(&u.id)? {
        shares::remove_reverse_share(&state, &rs.id).await;
    }
    state.db.delete_user(&u.id)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangePassword {
    #[serde(default)]
    old_password: String,
    new_password: String,
}

async fn change_password(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<ChangePassword>) -> ApiResult<StatusCode> {
    let mut u = caller.require("write")?.clone();
    if !shares::verify_password(&b.old_password, &u.password_hash) {
        return Err(ApiError::forbidden("wrong_password", "Your current password is wrong"));
    }
    if b.new_password.len() < 8 {
        return Err(ApiError::bad("weak_password", "Passwords need at least 8 characters"));
    }
    u.password_hash = shares::hash_password(&b.new_password)?;
    state.db.update_user(&u)?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- API keys

async fn list_keys(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let u = caller.user()?;
    Ok(Json(json!({ "keys": state.db.tokens_for(&u.id, "api")? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewKey {
    name: String,
    #[serde(default)]
    scopes: Vec<String>,
    /// Days until the key stops working; 0 or missing for never.
    #[serde(default)]
    expires_days: i64,
}

async fn create_key(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<NewKey>) -> ApiResult<Json<Value>> {
    let u = caller.require("write")?.clone();
    if caller.via_api_key && !caller.has_scope("admin") {
        return Err(ApiError::forbidden("not_with_key", "Create keys from a signed-in session"));
    }
    let mut scopes: Vec<String> = b.scopes.into_iter().filter(|s| ["read", "write", "admin"].contains(&s.as_str())).collect();
    if scopes.is_empty() {
        scopes = vec!["read".into(), "write".into()];
    }
    if scopes.iter().any(|s| s == "admin") && !u.is_admin {
        return Err(ApiError::forbidden("admin_only", "Only admins can create admin keys"));
    }
    let name = if b.name.trim().is_empty() { "Agent key".to_string() } else { b.name.trim().chars().take(80).collect() };
    let expires = if b.expires_days > 0 { util::now() + b.expires_days * 86_400 } else { 0 };
    let (raw, tok) = issue_token(&state, &u.id, "api", &name, &scopes.join(","), expires)?;
    Ok(Json(json!({ "key": raw, "info": tok })))
}

async fn delete_key(St(state): St<State>, caller: Caller, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let u = caller.require("write")?;
    if state.db.delete_token(&id, &u.id)? == 0 {
        return Err(ApiError::not_found("Key not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- shares

async fn my_shares(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let u = caller.require("read")?;
    let list: Vec<Value> = state
        .db
        .shares_by_user(&u.id, util::now())?
        .iter()
        .map(|s| shares::share_json(&state, s, &state.db.files(&s.id).unwrap_or_default(), true))
        .collect();
    Ok(Json(json!({ "shares": list })))
}

async fn all_shares(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    let list: Vec<Value> = state
        .db
        .all_shares()?
        .iter()
        .map(|s| shares::share_json(&state, s, &state.db.files(&s.id).unwrap_or_default(), true))
        .collect();
    Ok(Json(json!({ "shares": list })))
}

async fn id_available(St(state): St<State>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "available": util::valid_share_id(&id) && state.db.share(&id)?.is_none() })))
}

async fn create_share(St(state): St<State>, caller: Caller, headers: HeaderMap, JsonBody(mut b): JsonBody<CreateShareInput>) -> ApiResult<(StatusCode, Json<Value>)> {
    if b.reverse_share_token.is_none() {
        b.reverse_share_token = header_str(&headers, "x-reverse-share");
    }
    let (share, owner_key) = shares::create_share(&state, &caller, b).await?;
    let files = state.db.files(&share.id)?;
    let mut v = shares::share_json(&state, &share, &files, true);
    v["owner_key"] = json!(owner_key);
    Ok((StatusCode::CREATED, Json(v)))
}

async fn get_share(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (token, owner_key) = credentials(&headers, &q, &id);
    let owner = shares::check_access(&state, &caller, &share, token.as_deref(), owner_key.as_deref())?;
    if !owner && share.password_hash.is_none() && share.max_views.is_none() && q.get("count_view").is_none_or(|v| v != "false") {
        state.db.add_view(&id)?;
    }
    let files = state.db.files(&id)?;
    Ok(Json(shares::share_json(&state, &share, &files, owner)))
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct UpdateShare {
    name: Option<String>,
    description: Option<String>,
    expiration: Option<String>,
    metadata: Option<Value>,
    password: Option<String>,
    max_views: Option<i64>,
    /// Who gets the link by email when the share is completed; only before that.
    recipients: Option<Vec<String>>,
    /// Name or email of the person sending through an upload link.
    sender: Option<String>,
    /// Custom link (`/s/<link>`), while the share is a draft; "" for the random id.
    link: Option<String>,
}

async fn update_share(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    JsonBody(b): JsonBody<UpdateShare>,
) -> ApiResult<Json<Value>> {
    let mut share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    if share.reverse_share_id.is_some()
        && shares::restricts_access(None, b.password.as_deref(), b.max_views, b.recipients.as_deref().unwrap_or_default())
    {
        return Err(shares::not_for_upload_links());
    }
    if let Some(l) = b.link {
        shares::set_link(&state, &mut share, &l)?;
    }
    if let Some(s) = b.sender {
        share.sender = s.trim().chars().take(200).collect();
    }
    if let Some(n) = b.name {
        share.name = n.chars().take(200).collect();
    }
    if let Some(d) = b.description {
        share.description = d.chars().take(4000).collect();
    }
    if let Some(e) = b.expiration {
        let exp = util::parse_expiration(&e).map_err(|e| ApiError::bad("bad_expiration", e))?;
        let max = util::parse_duration_secs(&state.setting("shares.max_expiration")).unwrap_or(0);
        if max > 0 && (exp == 0 || exp > util::now() + max) && !caller.is_admin() {
            return Err(ApiError::bad("expiration_too_long", "That expiration exceeds the server's limit"));
        }
        share.expires_at = exp;
    }
    if let Some(m) = b.metadata {
        if !m.is_object() {
            return Err(ApiError::bad("bad_metadata", "metadata must be a JSON object"));
        }
        share.metadata = m;
    }
    if let Some(p) = b.password {
        share.password_hash = if p.is_empty() { None } else { Some(shares::hash_password(&p)?) };
    }
    if let Some(v) = b.max_views {
        share.max_views = (v > 0).then_some(v);
    }
    if let Some(r) = b.recipients {
        if share.completed {
            return Err(ApiError::bad("share_completed", "Recipients are emailed when a share is completed; this one already is"));
        }
        state.db.set_recipients(&id, &shares::clean_recipients(&state, &r)?)?;
    }
    state.db.update_share(&share)?;
    let files = state.db.files(&id)?;
    Ok(Json(shares::share_json(&state, &share, &files, true)))
}

async fn delete_share(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<StatusCode> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    shares::remove_share(&state, &id).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct PasswordBody {
    password: Option<String>,
}

async fn share_token(St(state): St<State>, caller: Caller, Path(id): Path<String>, body: bytes::Bytes) -> ApiResult<Response> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    // The body is optional: shares with only a view limit need no password.
    let pw = if body.iter().all(u8::is_ascii_whitespace) {
        None
    } else {
        serde_json::from_slice::<PasswordBody>(&body).map_err(|e| ApiError::bad("invalid_body", e.to_string()))?.password
    };
    let token = shares::issue_share_token(&state, &caller, &share, pw.as_deref())?;
    let cookie = format!("share_{id}_token={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400");
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({ "token": token }))).into_response())
}

async fn complete(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    let share = shares::complete_share(&state, &id).await?;
    let files = state.db.files(&id)?;
    Ok(Json(shares::share_json(&state, &share, &files, true)))
}

async fn reopen(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    if share.reverse_share_id.is_some() && !caller.is_admin() && share.creator_id.is_none() {
        return Err(ApiError::forbidden("not_owner", "Shares sent through an upload link can't be reopened"));
    }
    let share = shares::reopen_share(&state, &id).await?;
    let files = state.db.files(&id)?;
    Ok(Json(shares::share_json(&state, &share, &files, true)))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ChunkQuery {
    name: Option<String>,
    file_id: Option<String>,
    offset: u64,
    #[serde(rename = "final")]
    is_final: Option<bool>,
    owner_key: Option<String>,
}

/// `PUT /shares/{id}/files?name=a.txt` with the raw bytes as body.
/// For big files: send pieces with `offset` and `final=false`, reuse the returned `file_id`.
async fn upload_chunk(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<ChunkQuery>,
    body: Body,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let owner_key = header_str(&headers, "x-owner-key").or(q.owner_key.clone());
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    let name = q.name.clone().or_else(|| header_str(&headers, "x-file-name")).unwrap_or_default();
    let is_final = q.is_final.unwrap_or(true);
    if is_final && name.trim().is_empty() {
        return Err(ApiError::bad("name_required", "Give the file a name (?name=report.pdf)"));
    }
    let res = shares::receive_chunk(&state, &share, q.file_id.clone(), &name, q.offset, Box::pin(body.into_data_stream()), is_final).await?;
    Ok(Json(serde_json::to_value(res).unwrap_or_default()))
}

/// `POST /shares/{id}/files` as multipart/form-data; every file field is stored.
async fn upload_multipart(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    let mut out = vec![];
    while let Some(field) = mp.next_field().await.map_err(|e| ApiError::bad("bad_multipart", e.to_string()))? {
        let Some(fname) = field.file_name().map(|s| s.to_string()) else { continue };
        let res = shares::receive_chunk(&state, &share, None, &fname, 0, Box::pin(field), true).await?;
        out.push(res.file);
    }
    Ok(Json(json!({ "files": out })))
}

async fn delete_file(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path((id, file)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<StatusCode> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (_, owner_key) = credentials(&headers, &q, &id);
    shares::can_manage(&caller, &share, owner_key.as_deref())?;
    shares::remove_file(&state, &share, &file).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn parse_range(h: &HeaderMap, size: u64) -> Option<(u64, u64)> {
    let v = header_str(h, "range")?;
    let spec = v.strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        (size.saturating_sub(n), size)
    } else {
        let s: u64 = a.parse().ok()?;
        let e = if b.is_empty() { size } else { b.parse::<u64>().ok()?.saturating_add(1).min(size) };
        (s, e)
    };
    (start < end && end <= size).then_some((start, end))
}

async fn download(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path((id, file)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Response> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (token, owner_key) = credentials(&headers, &q, &id);
    shares::check_access(&state, &caller, &share, token.as_deref(), owner_key.as_deref())?;
    let f = state.db.file(&id, &file)?.ok_or_else(|| ApiError::not_found("File not found"))?;
    let inline = q.get("download").is_some_and(|v| v == "false");
    let key = Storage::file_key(&id, &f.id);
    let size = f.size as u64;
    // Anything that could run script (HTML, SVG, XML...) opens sandboxed. Types that can't stay
    // unsandboxed, because browsers refuse to show a PDF inside a sandboxed page.
    let inert = f.mime == "application/pdf"
        || f.mime == "text/plain"
        || ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].contains(&f.mime.as_str())
        || f.mime.starts_with("video/")
        || f.mime.starts_with("audio/");
    let common = [
        (header::CONTENT_TYPE, f.mime.clone()),
        (header::CONTENT_DISPOSITION, content_disposition(&f.name, inline)),
        (header::CONTENT_SECURITY_POLICY, if inert { "frame-ancestors 'self'" } else { "sandbox" }.to_string()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        (header::ACCEPT_RANGES, "bytes".to_string()),
        (header::ETAG, format!("\"{}\"", f.sha256)),
    ];
    if let Some((start, end)) = parse_range(&headers, size) {
        let end = end.min(start + 32 * 1024 * 1024);
        let data = state.storage.get_range(&key, start as usize, end as usize).await?;
        let mut resp = (StatusCode::PARTIAL_CONTENT, common, data).into_response();
        resp.headers_mut().insert(header::CONTENT_RANGE, format!("bytes {start}-{}/{size}", end - 1).parse().unwrap());
        return Ok(resp);
    }
    let stream = state.storage.get_stream(&key).await?;
    let mut resp = (common, Body::from_stream(stream)).into_response();
    resp.headers_mut().insert(header::CONTENT_LENGTH, size.into());
    Ok(resp)
}

/// Read part of a file as text (or base64 for binary). Made for agents.
async fn read_text(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path((id, file)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (token, owner_key) = credentials(&headers, &q, &id);
    shares::check_access(&state, &caller, &share, token.as_deref(), owner_key.as_deref())?;
    let f = state.db.file(&id, &file)?.ok_or_else(|| ApiError::not_found("File not found"))?;
    let offset: u64 = q.get("offset").and_then(|v| v.parse().ok()).unwrap_or(0);
    let max = state.number("shares.text_preview_limit").max(1024);
    let limit: u64 = q.get("limit").and_then(|v| v.parse().ok()).unwrap_or(max).min(max);
    let force_b64 = q.get("encoding").is_some_and(|e| e == "base64");
    Ok(Json(read_slice(&state, &f, offset, limit, force_b64).await?))
}

pub async fn read_slice(state: &State, f: &super::db::FileRow, offset: u64, limit: u64, force_b64: bool) -> ApiResult<Value> {
    use base64::Engine;
    let size = f.size as u64;
    let start = offset.min(size);
    let end = (start + limit).min(size);
    let data = state.storage.get_range(&Storage::file_key(&f.share_id, &f.id), start as usize, end as usize).await?;
    let (encoding, content, used) = if force_b64 {
        ("base64", base64::engine::general_purpose::STANDARD.encode(&data), data.len())
    } else {
        let looks_binary = data.iter().take(8192).any(|b| *b == 0 || (*b < 0x20 && !b"\t\n\r\x0c\x1b".contains(b)));
        if looks_binary {
            ("base64", base64::engine::general_purpose::STANDARD.encode(&data), data.len())
        } else {
        match std::str::from_utf8(&data) {
            Ok(s) => ("utf8", s.to_string(), data.len()),
            Err(e) if e.error_len().is_none() && e.valid_up_to() > 0 => {
                let n = e.valid_up_to();
                ("utf8", String::from_utf8_lossy(&data[..n]).into_owned(), n)
            }
            Err(_) => ("base64", base64::engine::general_purpose::STANDARD.encode(&data), data.len()),
        }
        }
    };
    let next = start + used as u64;
    Ok(json!({
        "file_id": f.id,
        "name": f.name,
        "mime": f.mime,
        "size": size,
        "offset": start,
        "length": used,
        "encoding": encoding,
        "content": content,
        "next_offset": if next < size { json!(next) } else { Value::Null },
        "truncated": next < size,
    }))
}

async fn download_zip(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Response> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (token, owner_key) = credentials(&headers, &q, &id);
    shares::check_access(&state, &caller, &share, token.as_deref(), owner_key.as_deref())?;
    if !share.zip_ready {
        return Err(ApiError::new(StatusCode::CONFLICT, "zip_not_ready", "The zip is still being prepared; try again shortly"));
    }
    let stream = state.storage.get_stream(&Storage::zip_key(&id)).await?;
    let name = if share.name.is_empty() { id.clone() } else { share.name.clone() };
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (header::CONTENT_DISPOSITION, content_disposition(&format!("{name}.zip"), false)),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

/// `POST /shares/{id}/zip`: build the zip again (after a failed build). 202 while it's on its way.
async fn retry_zip(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<StatusCode> {
    let share = shares::load_share(&state, &id)?;
    let id = share.id.clone();
    let (token, owner_key) = credentials(&headers, &q, &id);
    shares::check_access(&state, &caller, &share, token.as_deref(), owner_key.as_deref())?;
    shares::retry_zip(&state, &share)?;
    Ok(if share.zip_ready { StatusCode::OK } else { StatusCode::ACCEPTED })
}

// ---------------------------------------------------------------- quick upload

fn quick_options(q: &HashMap<String, String>) -> CreateShareInput {
    CreateShareInput {
        id: q.get("id").cloned(),
        name: q.get("share_name").or(q.get("title")).cloned(),
        description: q.get("description").cloned(),
        expiration: q.get("expiration").or(q.get("expires")).cloned(),
        password: q.get("password").cloned(),
        max_views: q.get("max_views").and_then(|v| v.parse().ok()),
        reverse_share_token: q.get("reverse_share_token").cloned(),
        complete: Some(false),
        ..Default::default()
    }
}

/// One request, one link: `curl -T report.pdf https://host/api/v1/upload/`
/// or `curl -F file=@report.pdf https://host/api/v1/upload`.
async fn quick_upload(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    req: axum::extract::Request,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let name = q.get("name").cloned().or_else(|| header_str(&headers, "x-file-name"));
    quick(state, caller, headers, q, name, req).await
}

async fn quick_upload_named(
    St(state): St<State>,
    caller: Caller,
    headers: HeaderMap,
    Path(name): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    req: axum::extract::Request,
) -> ApiResult<(StatusCode, Json<Value>)> {
    quick(state, caller, headers, q, Some(name), req).await
}

async fn quick(
    state: State,
    caller: Caller,
    headers: HeaderMap,
    q: HashMap<String, String>,
    name: Option<String>,
    req: axum::extract::Request,
) -> ApiResult<(StatusCode, Json<Value>)> {
    use axum::extract::FromRequest;
    let mut opts = quick_options(&q);
    if opts.reverse_share_token.is_none() {
        opts.reverse_share_token = header_str(&headers, "x-reverse-share");
    }
    let is_multipart = header_str(&headers, "content-type").is_some_and(|c| c.starts_with("multipart/form-data"));
    let (share, owner_key) = shares::create_share(&state, &caller, opts).await?;
    let result: ApiResult<()> = async {
        if is_multipart {
            let mut mp = Multipart::from_request(req, &state).await.map_err(|e| ApiError::bad("bad_multipart", e.to_string()))?;
            while let Some(field) = mp.next_field().await.map_err(|e| ApiError::bad("bad_multipart", e.to_string()))? {
                let Some(fname) = field.file_name().map(|s| s.to_string()) else { continue };
                shares::receive_chunk(&state, &share, None, &fname, 0, Box::pin(field), true).await?;
            }
        } else {
            let name = name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "upload.bin".into());
            let body = req.into_body();
            shares::receive_chunk(&state, &share, None, &name, 0, Box::pin(body.into_data_stream()), true).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = result {
        shares::remove_share(&state, &share.id).await;
        return Err(e);
    }
    let share = shares::complete_share(&state, &share.id).await?;
    let files = state.db.files(&share.id)?;
    let mut v = shares::share_json(&state, &share, &files, true);
    v["owner_key"] = json!(owner_key);
    Ok((StatusCode::CREATED, Json(v)))
}

// ---------------------------------------------------------------- reverse shares

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct NewReverseShare {
    pub name: String,
    /// How long the link (and shares made with it) last, e.g. "7d".
    pub expiration: Option<String>,
    pub max_share_size: Option<String>,
    pub max_uses: Option<i64>,
    pub notify: bool,
    pub simplified: bool,
    pub public_access: Option<bool>,
}

pub fn make_reverse_share(state: &State, caller: &Caller, b: NewReverseShare) -> ApiResult<ReverseShare> {
    let u = caller.require("write")?;
    let exp_text = b.expiration.unwrap_or_else(|| "7d".into());
    let secs = util::parse_duration_secs(&exp_text).map_err(|e| ApiError::bad("bad_expiration", e))?;
    if secs <= 0 {
        return Err(ApiError::bad("bad_expiration", "Upload links need an expiration (e.g. 7d)"));
    }
    let max = util::parse_duration_secs(&state.setting("shares.max_expiration")).unwrap_or(0);
    if max > 0 && secs > max {
        return Err(ApiError::bad("expiration_too_long", "That expiration exceeds the server's limit"));
    }
    let global = state.number("shares.max_size");
    let size = match b.max_share_size.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) => util::parse_size(s).map_err(|e| ApiError::bad("bad_size", e))?,
        None => global,
    };
    if size == 0 {
        return Err(ApiError::bad("bad_size", "The size limit must be more than 0"));
    }
    if size > global {
        return Err(ApiError::bad("size_too_big", format!("The largest allowed share is {}", util::human_size(global))));
    }
    if b.notify && !state.flag("smtp.enabled") {
        return Err(ApiError::bad("email_disabled", "Email is turned off, so notifications can't be sent"));
    }
    let rs = ReverseShare {
        id: uuid::Uuid::new_v4().to_string(),
        token: util::random_secret(24),
        creator_id: u.id.clone(),
        name: b.name.chars().take(120).collect(),
        created_at: util::now(),
        expires_at: util::now() + secs,
        max_share_size: size as i64,
        remaining_uses: b.max_uses.unwrap_or(1).clamp(1, 1_000_000),
        notify: b.notify,
        simplified: b.simplified,
        public_access: b.public_access.unwrap_or(true),
    };
    state.db.insert_reverse_share(&rs)?;
    Ok(rs)
}

async fn create_reverse_share(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<NewReverseShare>) -> ApiResult<(StatusCode, Json<Value>)> {
    let rs = make_reverse_share(&state, &caller, b)?;
    Ok((StatusCode::CREATED, Json(shares::reverse_share_json(&state, &rs, false))))
}

async fn my_reverse_shares(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    let u = caller.require("read")?;
    let now = util::now();
    let list: Vec<Value> = state
        .db
        .reverse_shares_by_user(&u.id)?
        .iter()
        .filter(|r| r.expires_at == 0 || r.expires_at > now)
        .map(|r| shares::reverse_share_json(&state, r, true))
        .collect();
    Ok(Json(json!({ "reverse_shares": list })))
}

/// Public: what an upload link allows (for the upload page).
async fn get_reverse_share(St(state): St<State>, Path(token): Path<String>) -> ApiResult<Json<Value>> {
    let rs = shares::valid_reverse_share(&state, &token)?;
    let owner = state.db.user(&rs.creator_id)?.map(|u| u.shown_name().to_string());
    Ok(Json(json!({
        "name": rs.name,
        "expires_at": rs.expires_at,
        "max_share_size": rs.max_share_size,
        "remaining_uses": rs.remaining_uses,
        "simplified": rs.simplified,
        "public_access": rs.public_access,
        "owner": owner,
        "notify": rs.notify,
    })))
}

async fn delete_reverse_share(St(state): St<State>, caller: Caller, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let u = caller.require("write")?;
    let rs = state.db.reverse_share(&id)?.ok_or_else(|| ApiError::not_found("Upload link not found"))?;
    if rs.creator_id != u.id && !caller.is_admin() {
        return Err(ApiError::forbidden("not_owner", "This isn't your upload link"));
    }
    shares::remove_reverse_share(&state, &rs.id).await;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------- admin

async fn admin_users(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    Ok(Json(json!({ "users": state.db.users()? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdminNewUser {
    username: String,
    #[serde(default)]
    display_name: String,
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    is_admin: bool,
}

async fn admin_create_user(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<AdminNewUser>) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    let generated = b.password.is_empty();
    let password = if generated { util::random_secret(14) } else { b.password.clone() };
    let user = new_user(&state, &b.username, &b.display_name, &b.email, &password, b.is_admin)?;
    if state.flag("smtp.enabled") {
        let body = format!(
            "Hi {}!\n\nYou were invited to {}: {}\n\nSign in as \"{}\" with the password \"{}\" and change it afterwards.",
            user.shown_name(),
            state.app_name(),
            state.public_url(),
            user.username,
            password
        );
        super::mail::send_later(state.clone(), user.email.clone(), format!("{} invite", state.app_name()), body);
    }
    Ok(Json(json!({ "user": user, "password": if generated { Some(password) } else { None } })))
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct AdminUpdateUser {
    username: Option<String>,
    display_name: Option<String>,
    email: Option<String>,
    password: Option<String>,
    is_admin: Option<bool>,
}

async fn admin_update_user(St(state): St<State>, caller: Caller, Path(id): Path<String>, JsonBody(b): JsonBody<AdminUpdateUser>) -> ApiResult<Json<User>> {
    let me = caller.require_admin()?.clone();
    let mut u = state.db.user(&id)?.ok_or_else(|| ApiError::not_found("User not found"))?;
    if let Some(n) = b.username {
        u.username = n.trim().into();
    }
    if let Some(n) = b.display_name {
        u.display_name = display_name(&n)?;
    }
    if let Some(e) = b.email {
        u.email = e.trim().into();
    }
    if let Some(p) = b.password.filter(|p| !p.is_empty()) {
        if p.len() < 8 {
            return Err(ApiError::bad("weak_password", "Passwords need at least 8 characters"));
        }
        u.password_hash = shares::hash_password(&p)?;
    }
    if let Some(a) = b.is_admin {
        if !a && u.id == me.id {
            return Err(ApiError::bad("last_admin", "You can't remove your own admin rights"));
        }
        u.is_admin = a;
    }
    validate_account(&u.username, &u.email, None)?;
    state.db.update_user(&u)?;
    Ok(Json(u))
}

async fn admin_delete_user(St(state): St<State>, caller: Caller, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let me = caller.require_admin()?;
    if me.id == id {
        return Err(ApiError::bad("self", "You can't delete yourself here"));
    }
    for s in state.db.all_shares()?.iter().filter(|s| s.creator_id.as_deref() == Some(&id)) {
        shares::remove_share(&state, &s.id).await;
    }
    for rs in state.db.reverse_shares_by_user(&id)? {
        shares::remove_reverse_share(&state, &rs.id).await;
    }
    state.db.delete_user(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_settings(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    let list: Vec<Value> = DEFS
        .iter()
        .map(|d| {
            let value = state.setting(d.key);
            let secret = d.kind == Kind::Secret;
            json!({
                "key": d.key,
                "label": d.label,
                "help": d.help,
                "group": d.group,
                "kind": d.kind,
                "default": if secret { "" } else { d.default },
                "value": if secret { String::new() } else { value.clone() },
                "is_set": !value.is_empty(),
                "editable": d.editable,
                "overridden": state.is_overridden(d.key),
                "env": config::env_name(d.key),
            })
        })
        .collect();
    Ok(Json(json!({ "settings": list, "storage": state.storage.description, "config_file": state.boot.file.as_ref().map(|p| p.display().to_string()) })))
}

async fn admin_update_settings(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<serde_json::Map<String, Value>>) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    for (k, v) in &b {
        let d = config::def(k).ok_or_else(|| ApiError::bad("unknown_setting", format!("Unknown setting '{k}'")))?;
        if !d.editable {
            return Err(ApiError::bad("not_editable", format!("'{k}' can only be set in the config file or environment ({})", config::env_name(k))));
        }
        let value = match v {
            Value::Null => None,
            Value::String(s) => Some(s.clone()),
            other => Some(other.to_string()),
        };
        if let Some(val) = &value {
            match d.kind {
                Kind::Bool if !["true", "false"].contains(&val.as_str()) => {
                    return Err(ApiError::bad("bad_value", format!("{}: use true or false", d.label)))
                }
                Kind::Number if val.trim().parse::<u64>().is_err() && util::parse_size(val).is_err() => {
                    return Err(ApiError::bad("bad_value", format!("{}: enter a number", d.label)))
                }
                Kind::Color if !(val.starts_with('#') && (val.len() == 7 || val.len() == 4)) => {
                    return Err(ApiError::bad("bad_value", format!("{}: use a hex colour like #1F5BD6", d.label)))
                }
                _ => {}
            }
            if k == "shares.default_expiration" || k == "shares.max_expiration" {
                util::parse_duration_secs(val).map_err(|e| ApiError::bad("bad_value", e))?;
            }
        }
        // An empty secret means "keep the current one".
        if d.kind == Kind::Secret && value.as_deref() == Some("") {
            continue;
        }
        state.set_override(k, value)?;
    }
    admin_settings(St(state), caller).await
}

async fn admin_stats(St(state): St<State>, caller: Caller) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    let (shares, files, bytes, users) = state.db.totals()?;
    Ok(Json(json!({
        "shares": shares, "files": files, "bytes": bytes, "users": users,
        "storage": state.storage.description, "storage_kind": state.storage.kind,
        "version": VERSION, "data_dir": state.data_dir.display().to_string(),
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestEmail {
    to: String,
}

async fn admin_test_email(St(state): St<State>, caller: Caller, JsonBody(b): JsonBody<TestEmail>) -> ApiResult<Json<Value>> {
    caller.require_admin()?;
    super::mail::send(&state, &b.to, &format!("{} test email", state.app_name()), "It works! Email is set up correctly.")
        .await
        .map_err(|e| ApiError::bad("email_failed", format!("{e:#}")))?;
    Ok(Json(json!({ "sent": true })))
}
