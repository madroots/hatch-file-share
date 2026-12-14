//! Web app: a single-page app (upload, share pages, upload links, my shares,
//! API keys, agent docs, admin) plus the agent docs files.

use super::{docs, State};
use axum::{
    extract::State as St,
    http::header,
    extract::{Path, RawQuery},
    response::{Html, IntoResponse, Redirect, Response},
    routing::get,
    Json, Router,
};

const INDEX: &str = include_str!("../../web/index.html");
const APP_JS: &str = include_str!("../../web/app.js");
const APP_CSS: &str = include_str!("../../web/app.css");
const ICONS_JS: &str = include_str!("../../web/icons.js");

/// IBM Plex Sans / Mono (SIL Open Font License), Latin and Latin Extended subsets.
const FONTS: &[(&str, &[u8])] = &[
    ("plex-sans-latin-400.woff2", include_bytes!("../../web/fonts/plex-sans-latin-400.woff2")),
    ("plex-sans-latin-500.woff2", include_bytes!("../../web/fonts/plex-sans-latin-500.woff2")),
    ("plex-sans-latin-600.woff2", include_bytes!("../../web/fonts/plex-sans-latin-600.woff2")),
    ("plex-sans-latin-700.woff2", include_bytes!("../../web/fonts/plex-sans-latin-700.woff2")),
    ("plex-sans-latin-ext-400.woff2", include_bytes!("../../web/fonts/plex-sans-latin-ext-400.woff2")),
    ("plex-sans-latin-ext-500.woff2", include_bytes!("../../web/fonts/plex-sans-latin-ext-500.woff2")),
    ("plex-sans-latin-ext-600.woff2", include_bytes!("../../web/fonts/plex-sans-latin-ext-600.woff2")),
    ("plex-sans-latin-ext-700.woff2", include_bytes!("../../web/fonts/plex-sans-latin-ext-700.woff2")),
    ("plex-mono-latin-400.woff2", include_bytes!("../../web/fonts/plex-mono-latin-400.woff2")),
    ("plex-mono-latin-500.woff2", include_bytes!("../../web/fonts/plex-mono-latin-500.woff2")),
    ("plex-mono-latin-ext-400.woff2", include_bytes!("../../web/fonts/plex-mono-latin-ext-400.woff2")),
    ("plex-mono-latin-ext-500.woff2", include_bytes!("../../web/fonts/plex-mono-latin-ext-500.woff2")),
];

pub fn routes() -> Router<State> {
    let mut r = Router::new()
        .route("/assets/app.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], APP_JS) }))
        .route("/assets/app.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], APP_CSS) }))
        .route("/assets/icons.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], ICONS_JS) }))
        .route("/assets/fonts/{name}", get(font))
        .route("/favicon.svg", get(favicon))
        .route("/llms.txt", get(llms))
        .route("/api/v1/openapi.json", get(openapi))
        .route("/openapi.json", get(openapi))
        // Links handed out by Pingvin Share, for servers that imported its shares.
        .route("/share/{id}", get(pingvin_share))
        .route("/api/shares/{id}/files/{file}", get(pingvin_download));
    for p in ["/", "/signin", "/signup", "/setup", "/upload", "/shares", "/links", "/docs", "/account", "/account/keys", "/admin", "/admin/users", "/admin/shares", "/admin/settings", "/s/{id}", "/u/{token}"] {
        r = r.route(p, get(index));
    }
    r.fallback(fallback)
}

async fn font(axum::extract::Path(name): axum::extract::Path<String>) -> Response {
    match FONTS.iter().find(|(n, _)| *n == name) {
        Some((_, bytes)) => (
            [(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "public, max-age=31536000, immutable")],
            *bytes,
        )
            .into_response(),
        None => super::ApiError::not_found("No such font").into_response(),
    }
}

/// Pingvin share ids and file ids are letters, digits, `-` and `_`; anything else is not one of its links.
fn pingvin_id(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

async fn pingvin_share(Path(id): Path<String>) -> Response {
    if !pingvin_id(&id) {
        return super::ApiError::not_found("Share not found").into_response();
    }
    Redirect::permanent(&format!("/s/{id}")).into_response()
}

async fn pingvin_download(Path((id, file)): Path<(String, String)>, RawQuery(q): RawQuery) -> Response {
    if !pingvin_id(&id) || !pingvin_id(&file) {
        return super::ApiError::not_found("File not found").into_response();
    }
    let to = if file == "zip" { format!("/api/v1/shares/{id}/zip") } else { format!("/api/v1/shares/{id}/files/{file}") };
    // Pingvin's `?download=false` shows a file inline, like ours; anything else downloads.
    let inline = q.is_some_and(|q| q.split('&').any(|p| p == "download=false"));
    Redirect::permanent(&if inline { format!("{to}?download=false") } else { to }).into_response()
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
    if ok { c.to_string() } else { "#1F5BD6".into() }
}

/// Changes whenever the web app does. Asset URLs carry it, so browsers and CDNs that keep
/// `/assets/*` for hours fetch the new files right after an upgrade.
static ASSET_VERSION: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    for part in [APP_JS, APP_CSS, ICONS_JS] {
        h.update(part.as_bytes());
    }
    hex::encode(&h.finalize()[..6])
});

async fn index(St(state): St<State>) -> Html<String> {
    let html = INDEX
        .replace("{{V}}", &ASSET_VERSION)
        .replace("{{NAME}}", &esc(&state.app_name()))
        .replace("{{TAGLINE}}", &esc(&state.setting("brand.tagline")))
        .replace("{{ACCENT}}", &safe_color(&state.setting("brand.accent")));
    Html(html)
}

async fn favicon(St(state): St<State>) -> Response {
    let letters = esc(&state.logo_letters());
    let accent = safe_color(&state.setting("brand.accent"));
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><clipPath id="c"><rect width="28" height="28" rx="7"/></clipPath><g clip-path="url(#c)"><rect width="28" height="28" fill="{accent}"/><path d="M9 29 29 9M16 29 29 16M23 29 29 23" stroke="#fff" stroke-width="2.6" opacity=".3"/></g><text x="14" y="19" font-family="IBM Plex Sans,Segoe UI,Arial,sans-serif" font-size="14" font-weight="700" fill="#fff" text-anchor="middle">{letters}</text></svg>"##
    );
    ([(header::CONTENT_TYPE, "image/svg+xml")], svg).into_response()
}

async fn llms(St(state): St<State>) -> Response {
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], docs::llms_txt(&state)).into_response()
}

async fn openapi(St(state): St<State>) -> Json<serde_json::Value> {
    Json(docs::openapi(&state))
}
