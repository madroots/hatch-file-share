//! The HTTP server: REST API for people and agents, MCP endpoint, web pages.

pub mod api;
pub mod db;
pub mod docs;
pub mod import;
pub mod mail;
pub mod mcp;
pub mod scan;
pub mod shares;
pub mod storage;
pub mod web;

#[cfg(test)]
mod tests;

use crate::config::{self, BootConfig};
use crate::util;
use axum::{
    extract::{rejection::JsonRejection, FromRequest, FromRequestParts},
    http::{request::Parts, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use db::{Db, User};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct AppState {
    pub db: Db,
    pub storage: storage::Storage,
    pub boot: BootConfig,
    overrides: RwLock<BTreeMap<String, String>>,
    pub data_dir: PathBuf,
    pub secret: String,
}

pub type State = Arc<AppState>;

impl AppState {
    pub fn new(boot: BootConfig, data_dir: PathBuf) -> anyhow::Result<Self> {
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(data_dir.join("staging"))?;
        std::fs::create_dir_all(data_dir.join("tmp"))?;
        let db = Db::open(&data_dir.join("database.sqlite"))?;
        let storage = storage::Storage::from_config(&boot, &data_dir)?;
        let mut overrides = BTreeMap::new();
        let mut secret = String::new();
        for (k, v) in db.settings()? {
            if k == "internal.secret" {
                secret = v;
            } else if config::def(&k).is_some_and(|d| d.editable) {
                overrides.insert(k, v);
            }
        }
        if secret.is_empty() {
            secret = util::random_secret(64);
            db.set_setting("internal.secret", Some(&secret))?;
        }
        Ok(Self { db, storage, boot, overrides: RwLock::new(overrides), data_dir, secret })
    }

    pub fn setting(&self, key: &str) -> String {
        if let Some(v) = self.overrides.read().unwrap().get(key) {
            return v.clone();
        }
        self.boot.get(key)
    }
    pub fn flag(&self, key: &str) -> bool {
        matches!(self.setting(key).trim(), "true" | "1" | "yes" | "on")
    }
    pub fn number(&self, key: &str) -> u64 {
        let v = self.setting(key);
        v.trim().parse().ok().or_else(|| util::parse_size(&v).ok()).unwrap_or_else(|| {
            config::def(key).and_then(|d| d.default.parse().ok()).unwrap_or(0)
        })
    }
    pub fn is_overridden(&self, key: &str) -> bool {
        self.overrides.read().unwrap().contains_key(key)
    }
    pub fn set_override(&self, key: &str, value: Option<String>) -> anyhow::Result<()> {
        self.db.set_setting(key, value.as_deref())?;
        let mut o = self.overrides.write().unwrap();
        match value {
            Some(v) => o.insert(key.to_string(), v),
            None => o.remove(key),
        };
        Ok(())
    }
    pub fn public_url(&self) -> String {
        self.setting("server.public_url").trim_end_matches('/').to_string()
    }
    /// The address recipients open: the custom link when the share has one, else its id.
    pub fn share_url(&self, share: &db::Share) -> String {
        let name = if share.link.is_empty() { &share.id } else { &share.link };
        format!("{}/s/{name}", self.public_url())
    }
    pub fn app_name(&self) -> String {
        self.setting("brand.name")
    }
    /// Logo badge letters: the configured ones, else the product name's initials ("Acme Files" -> "AF").
    pub fn logo_letters(&self) -> String {
        let set = self.setting("brand.logo_text");
        if !set.trim().is_empty() {
            return set.trim().chars().take(2).collect();
        }
        self.app_name().split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase()
    }
    pub fn staging_dir(&self) -> PathBuf {
        self.data_dir.join("staging")
    }
}

// ---------------------------------------------------------------- errors

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub extra: Option<serde_json::Value>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), extra: None }
    }
    pub fn bad(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", message)
    }
    pub fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, code, message)
    }
    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", message)
    }
    pub fn with(mut self, extra: serde_json::Value) -> Self {
        self.extra = Some(extra);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.code, "message": self.message });
        if let Some(serde_json::Value::Object(extra)) = self.extra {
            for (k, v) in extra {
                body[k] = v;
            }
        }
        (self.status, Json(body)).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        if let rusqlite::Error::SqliteFailure(f, _) = &e {
            if f.code == rusqlite::ErrorCode::ConstraintViolation {
                return ApiError::bad("conflict", "That name or email is already taken");
            }
        }
        tracing::error!("database error: {e}");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "Database error")
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!("{e:#}");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", format!("{e:#}"))
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        anyhow::Error::from(e).into()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// JSON request body. Malformed bodies and unknown fields answer in the API's
/// `{"error", "message"}` shape instead of axum's plain-text rejection.
#[derive(FromRequest)]
#[from_request(via(Json), rejection(ApiError))]
pub struct JsonBody<T>(pub T);

impl From<JsonRejection> for ApiError {
    fn from(r: JsonRejection) -> Self {
        ApiError::new(r.status(), "invalid_body", r.body_text())
    }
}

// ---------------------------------------------------------------- callers

/// Who is calling: a signed-in person (session token), an agent (API key), or nobody.
#[derive(Clone, Debug, Default)]
pub struct Caller {
    pub user: Option<User>,
    pub scopes: Vec<String>,
    pub via_api_key: bool,
    pub token_hash: Option<String>,
}

impl Caller {
    pub fn user(&self) -> ApiResult<&User> {
        self.user.as_ref().ok_or_else(|| ApiError::unauthorized("Sign in or send an API key (Authorization: Bearer ...)"))
    }
    pub fn has_scope(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == scope || (scope == "read" && s == "write"))
    }
    pub fn require(&self, scope: &str) -> ApiResult<&User> {
        let u = self.user()?;
        if !self.has_scope(scope) {
            return Err(ApiError::forbidden("missing_scope", format!("This key needs the '{scope}' scope")));
        }
        Ok(u)
    }
    pub fn is_admin(&self) -> bool {
        self.user.as_ref().is_some_and(|u| u.is_admin) && self.has_scope("admin")
    }
    pub fn require_admin(&self) -> ApiResult<&User> {
        let u = self.user()?;
        if !self.is_admin() {
            return Err(ApiError::forbidden("admin_only", "Only admins can do this"));
        }
        Ok(u)
    }
    pub fn user_id(&self) -> Option<&str> {
        self.user.as_ref().map(|u| u.id.as_str())
    }
}

pub fn bearer(parts: &Parts) -> Option<String> {
    if let Some(v) = parts.headers.get("authorization").and_then(|v| v.to_str().ok()) {
        let v = v.trim();
        if let Some(rest) = v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")) {
            return Some(rest.trim().to_string());
        }
    }
    if let Some(v) = parts.headers.get("x-api-key").and_then(|v| v.to_str().ok()) {
        return Some(v.trim().to_string());
    }
    None
}

pub fn resolve_token(state: &AppState, raw: &str) -> ApiResult<Caller> {
    let hash = util::sha256_hex(raw.as_bytes());
    let Some(tok) = state.db.token_by_hash(&hash)? else {
        return Err(ApiError::unauthorized("Unknown or revoked token"));
    };
    let now = util::now();
    if tok.expires_at > 0 && tok.expires_at < now {
        return Err(ApiError::unauthorized("This token has expired"));
    }
    let Some(user) = state.db.user(&tok.user_id)? else {
        return Err(ApiError::unauthorized("The token's account no longer exists"));
    };
    if now - tok.last_used_at > 60 {
        let _ = state.db.touch_token(&tok.id, now);
    }
    let scopes = tok.scopes.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    Ok(Caller { user: Some(user), scopes, via_api_key: tok.kind == "api", token_hash: Some(hash) })
}

impl FromRequestParts<State> for Caller {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Self::Rejection> {
        match bearer(parts) {
            Some(raw) if !raw.is_empty() => resolve_token(state, &raw),
            _ => Ok(Caller::default()),
        }
    }
}

/// Create a session or API token. Returns (raw token shown once, stored row).
pub fn issue_token(
    state: &AppState,
    user_id: &str,
    kind: &str,
    name: &str,
    scopes: &str,
    expires_at: i64,
) -> ApiResult<(String, db::Token)> {
    let prefix = if kind == "api" { "hk_" } else { "hs_" };
    let raw = format!("{prefix}{}", util::random_secret(40));
    let tok = db::Token {
        id: uuid::Uuid::new_v4().to_string(),
        user_id: user_id.to_string(),
        kind: kind.to_string(),
        name: name.to_string(),
        prefix: raw.chars().take(10).collect(),
        scopes: scopes.to_string(),
        created_at: util::now(),
        expires_at,
        last_used_at: 0,
    };
    state.db.insert_token(&tok, &util::sha256_hex(raw.as_bytes()))?;
    Ok((raw, tok))
}

// ---------------------------------------------------------------- start-up

pub fn default_data_dir(boot: &BootConfig) -> PathBuf {
    let configured = boot.get("server.data_dir");
    if configured.trim().is_empty() {
        PathBuf::from("data")
    } else {
        PathBuf::from(configured.trim())
    }
}

pub fn router(state: State) -> axum::Router {
    use tower_http::cors::{Any, CorsLayer};
    let origins = state.boot.get("server.cors_origins");
    let cors = if origins.trim() == "*" || origins.trim().is_empty() {
        CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any)
    } else {
        let list: Vec<_> = origins.split(',').filter_map(|o| o.trim().parse().ok()).collect();
        CorsLayer::new().allow_origin(list).allow_methods(Any).allow_headers(Any)
    };
    axum::Router::new()
        .merge(api::routes())
        .merge(mcp::routes())
        .merge(web::routes())
        .layer(axum::extract::DefaultBodyLimit::disable())
        .layer(cors)
        .with_state(state)
}

/// Run the server until the process ends (or `shutdown` resolves).
pub async fn run(state: State, bind: &str, shutdown: impl std::future::Future<Output = ()> + Send + 'static) -> anyhow::Result<()> {
    let listener = tokio::net::TcpListener::bind(bind).await.map_err(|e| anyhow::anyhow!("cannot listen on {bind}: {e}"))?;
    serve_listener(state, listener, shutdown).await
}

pub async fn serve_listener(
    state: State,
    listener: tokio::net::TcpListener,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> anyhow::Result<()> {
    if let Err(e) = state.storage.self_test().await {
        tracing::error!("Storage check failed ({}): {e:#}", state.storage.description);
    }
    tokio::spawn(jobs(state.clone()));
    tracing::info!(
        "{} {} listening on http://{} (public address {}), storage: {}",
        state.app_name(),
        VERSION,
        listener.local_addr()?,
        state.public_url(),
        state.storage.description
    );
    axum::serve(listener, router(state)).with_graceful_shutdown(shutdown).await?;
    Ok(())
}

/// Hourly clean-up: expired shares and upload links, unfinished uploads, old sessions.
async fn jobs(state: State) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(3600));
    loop {
        tick.tick().await;
        let now = util::now();
        let mut removed = 0;
        for id in state.db.expired_share_ids(now).unwrap_or_default() {
            shares::remove_share(&state, &id).await;
            removed += 1;
        }
        for id in state.db.unfinished_share_ids(now - 86_400).unwrap_or_default() {
            shares::remove_share(&state, &id).await;
            removed += 1;
        }
        for id in state.db.expired_reverse_share_ids(now).unwrap_or_default() {
            shares::remove_reverse_share(&state, &id).await;
        }
        let _ = state.db.delete_expired_tokens(now);
        // stale staging files (abandoned uploads)
        if let Ok(mut rd) = tokio::fs::read_dir(state.staging_dir()).await {
            while let Ok(Some(e)) = rd.next_entry().await {
                if let Ok(meta) = e.metadata().await {
                    let old = meta.modified().ok().and_then(|m| m.elapsed().ok()).is_some_and(|d| d.as_secs() > 86_400);
                    if old {
                        let _ = tokio::fs::remove_dir_all(e.path()).await;
                    }
                }
            }
        }
        if removed > 0 {
            tracing::info!("Removed {removed} expired or unfinished shares");
        }
    }
}
