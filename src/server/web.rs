//! Web app: a single-page app (upload, share pages, upload links, my shares,
//! API keys, agent docs, admin) plus the agent docs files.

use super::{docs, State};
use axum::{
    extract::State as St,
    http::header,
    response::{Html, IntoResponse, Response},
    routing::get,
    Json, Router,
};

const INDEX: &str = include_str!("../../web/index.html");
const APP_JS: &str = include_str!("../../web/app.js");
const APP_CSS: &str = include_str!("../../web/app.css");

pub fn routes() -> Router<State> {
    let mut r = Router::new()
        .route("/assets/app.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], APP_JS) }))
        .route("/assets/app.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], APP_CSS) }))
        .route("/favicon.svg", get(favicon))
        .route("/llms.txt", get(llms))
        .route("/api/v1/openapi.json", get(openapi))
        .route("/openapi.json", get(openapi));
    for p in ["/", "/signin", "/signup", "/setup", "/upload", "/shares", "/links", "/docs", "/account", "/account/keys", "/admin", "/admin/users", "/admin/shares", "/admin/settings", "/s/{id}", "/u/{token}"] {
        r = r.route(p, get(index));
    }
    r.fallback(fallback)
}

async fn fallback(st: St<State>, uri: axum::http::Uri) -> Response {
    if uri.path().starts_with("/api/") {
        return super::ApiError::not_found("No such API route").into_response();
    }
    index(st).await.into_response()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn safe_color(c: &str) -> String {
    let ok = c.starts_with('#') && c.len() <= 9 && c[1..].chars().all(|ch| ch.is_ascii_hexdigit());
    if ok { c.to_string() } else { "#7C5CFF".into() }
}

async fn index(St(state): St<State>) -> Html<String> {
    let html = INDEX
        .replace("{{NAME}}", &esc(&state.app_name()))
        .replace("{{TAGLINE}}", &esc(&state.setting("brand.tagline")))
        .replace("{{ACCENT}}", &safe_color(&state.setting("brand.accent")));
    Html(html)
}

async fn favicon(St(state): St<State>) -> Response {
    let letters = esc(&state.logo_letters());
    let accent = safe_color(&state.setting("brand.accent"));
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="{accent}"/><text x="32" y="43" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="30" font-weight="700" fill="#fff" text-anchor="middle">{letters}</text></svg>"##
    );
    ([(header::CONTENT_TYPE, "image/svg+xml")], svg).into_response()
}

async fn llms(St(state): St<State>) -> Response {
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], docs::llms_txt(&state)).into_response()
}

async fn openapi(St(state): St<State>) -> Json<serde_json::Value> {
    Json(docs::openapi(&state))
}
