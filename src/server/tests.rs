//! End-to-end checks of the REST API and the MCP endpoint, run in process against
//! a throwaway database and in-memory storage (no network, no ports).

use super::*;
use axum::body::{to_bytes, Body};
use axum::http::Request;
use serde_json::{json, Value};
use tower::ServiceExt;

struct Server {
    app: axum::Router,
    state: State,
    dir: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Reply {
    status: StatusCode,
    location: String,
    body: bytes::Bytes,
}

impl Reply {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|_| panic!("not JSON ({}): {}", self.status, self.text()))
    }
    fn error(&self) -> String {
        self.json()["error"].as_str().unwrap_or_default().to_string()
    }
}

impl Server {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("hatch-test-{}", uuid::Uuid::new_v4()));
        // Defaults only: neither the developer's config.toml nor APP_* variables leak in.
        let mut boot = BootConfig {
            values: config::DEFS.iter().map(|d| (d.key.to_string(), d.default.to_string())).collect(),
            file: None,
        };
        boot.set("storage.backend", "memory");
        let state = Arc::new(AppState::new(boot, dir.clone()).expect("server state"));
        Self { app: router(state.clone()), state, dir }
    }

    async fn send(&self, method: &str, path: &str, auth: Option<&str>, headers: &[(&str, &str)], body: impl Into<Body>) -> Reply {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(a) = auth {
            req = req.header("authorization", format!("Bearer {a}"));
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let res = self.app.clone().oneshot(req.body(body.into()).unwrap()).await.unwrap();
        let status = res.status();
        let location = res.headers().get("location").and_then(|l| l.to_str().ok()).unwrap_or_default().to_string();
        let body = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        Reply { status, location, body }
    }

    async fn json(&self, method: &str, path: &str, auth: Option<&str>, body: Value) -> Reply {
        self.send(method, path, auth, &[("content-type", "application/json")], body.to_string()).await
    }

    async fn get(&self, path: &str, auth: Option<&str>) -> Reply {
        self.send("GET", path, auth, &[], Body::empty()).await
    }

    /// Creates the first account (the admin) and returns its session token.
    async fn admin(&self) -> String {
        let r = self
            .json("POST", "/api/v1/auth/setup", None, json!({ "username": "admin", "email": "admin@example.com", "password": "long-password-1" }))
            .await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        r.json()["token"].as_str().unwrap().to_string()
    }

    async fn key(&self, session: &str, scopes: &[&str]) -> String {
        let r = self.json("POST", "/api/v1/me/keys", Some(session), json!({ "name": "agent", "scopes": scopes })).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        r.json()["key"].as_str().unwrap().to_string()
    }

    /// Calls an MCP tool and returns the JSON-RPC `result` (with `isError`).
    async fn tool(&self, key: &str, name: &str, args: Value) -> Value {
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
        let r = self.json("POST", "/mcp", Some(key), call).await;
        assert_eq!(r.status, StatusCode::OK, "{}", r.text());
        r.json()["result"].clone()
    }
}

fn tool_error(result: &Value) -> String {
    assert_eq!(result["isError"], true, "expected a tool error, got {result}");
    result["content"][0]["text"].as_str().unwrap_or_default().to_string()
}

#[tokio::test]
async fn api_key_scopes_limit_what_agents_can_do() {
    let s = Server::new();
    let admin = s.admin().await;
    let read = s.key(&admin, &["read"]).await;
    let write = s.key(&admin, &["read", "write"]).await;
    let admin_key = s.key(&admin, &["admin"]).await;

    let r = s.send("PUT", "/api/v1/upload/a.txt", Some(&read), &[], "hello").await;
    assert_eq!((r.status, r.error().as_str()), (StatusCode::FORBIDDEN, "missing_scope"));

    let r = s.send("PUT", "/api/v1/upload/a.txt", Some(&write), &[], "hello").await;
    assert!(r.status.is_success(), "{}", r.text());

    assert_eq!(s.get("/api/v1/shares", Some(&read)).await.status, StatusCode::OK);

    // Only admin-scoped keys of admins reach admin endpoints, even when the owner is an admin.
    let r = s.get("/api/v1/admin/users", Some(&write)).await;
    assert_eq!((r.status, r.error().as_str()), (StatusCode::FORBIDDEN, "admin_only"));
    assert_eq!(s.get("/api/v1/admin/users", Some(&admin_key)).await.status, StatusCode::OK);

    // An agent with a write key cannot mint itself new keys.
    let r = s.json("POST", "/api/v1/me/keys", Some(&write), json!({ "name": "more", "scopes": ["admin"] })).await;
    assert!(r.status.is_client_error(), "{}", r.text());

    // A regular user cannot create an admin key.
    let r = s.json("POST", "/api/v1/auth/register", None, json!({ "username": "bob", "email": "bob@example.com", "password": "long-password-2" })).await;
    let bob = r.json()["token"].as_str().unwrap().to_string();
    let r = s.json("POST", "/api/v1/me/keys", Some(&bob), json!({ "name": "x", "scopes": ["admin"] })).await;
    assert!(r.status.is_client_error(), "{}", r.text());
}

#[tokio::test]
async fn unknown_fields_are_rejected_not_ignored() {
    let s = Server::new();
    let admin = s.admin().await;

    // "scope" instead of "scopes" used to silently create a read+write key.
    let r = s.json("POST", "/api/v1/me/keys", Some(&admin), json!({ "name": "typo", "scope": "read" })).await;
    assert_eq!((r.status, r.error().as_str()), (StatusCode::UNPROCESSABLE_ENTITY, "invalid_body"));
    assert!(r.json()["message"].as_str().unwrap().contains("scope"), "{}", r.text());
    assert_eq!(s.get("/api/v1/me/keys", Some(&admin)).await.json()["keys"].as_array().unwrap().len(), 0);

    let r = s
        .json("POST", "/api/v1/shares", Some(&admin), json!({ "files": [{ "name": "a.txt", "contents": "x" }] }))
        .await;
    assert_eq!(r.error(), "invalid_body", "{}", r.text());

    // Broken JSON answers in the API's error shape too.
    let r = s.send("POST", "/api/v1/auth/login", None, &[("content-type", "application/json")], "{").await;
    assert_eq!((r.status, r.error().as_str()), (StatusCode::BAD_REQUEST, "invalid_body"));

    let key = s.key(&admin, &["read", "write"]).await;
    let res = s.tool(&key, "create_share", json!({ "files": [{ "name": "a.txt", "content": "x" }], "expires": "1d" })).await;
    let err = tool_error(&res);
    assert!(err.contains("unknown_argument") && err.contains("expiration"), "{err}");
}

#[tokio::test]
async fn password_and_view_limit_protect_shares() {
    let s = Server::new();
    let admin = s.admin().await;
    let r = s
        .json(
            "POST",
            "/api/v1/shares",
            Some(&admin),
            json!({ "password": "secret12", "max_views": 1, "files": [{ "name": "s.txt", "content": "top secret" }] }),
        )
        .await;
    assert!(r.status.is_success(), "{}", r.text());
    let id = r.json()["id"].as_str().unwrap().to_string();
    let file = format!("/api/v1/shares/{id}/files/s.txt");
    let token_url = format!("/api/v1/shares/{id}/token");

    let r = s.get(&file, None).await;
    assert_eq!((r.status, r.error().as_str()), (StatusCode::FORBIDDEN, "share_token_required"));

    let r = s.send("POST", &token_url, None, &[], Body::empty()).await;
    assert_eq!(r.error(), "share_password_required");
    let r = s.json("POST", &token_url, None, json!({ "password": "wrong-one" })).await;
    assert_eq!(r.error(), "wrong_password");

    let r = s.json("POST", &token_url, None, json!({ "password": "secret12" })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let token = r.json()["token"].as_str().unwrap().to_string();
    let r = s.send("GET", &file, None, &[("x-share-token", &token)], Body::empty()).await;
    assert_eq!((r.status, r.text().as_str()), (StatusCode::OK, "top secret"));

    // The single allowed view is used up; the owner still gets in.
    let r = s.json("POST", &token_url, None, json!({ "password": "secret12" })).await;
    assert_eq!(r.error(), "share_max_views_exceeded");
    assert_eq!(s.get(&file, Some(&admin)).await.status, StatusCode::OK);
}

/// The web upload page uploads into a draft first and applies the options when publishing.
#[tokio::test]
async fn draft_shares_take_options_until_completed() {
    let s = Server::new();
    let admin = s.admin().await;
    s.json("PATCH", "/api/v1/admin/settings", Some(&admin), json!({ "email.recipients_enabled": "true" })).await;
    let r = s.json("POST", "/api/v1/shares", Some(&admin), json!({})).await;
    let id = r.json()["id"].as_str().unwrap().to_string();
    let url = format!("/api/v1/shares/{id}");
    s.send("PUT", &format!("{url}/files?name=a.txt&offset=0&final=true"), Some(&admin), &[], "abc").await;

    let r = s.json("PATCH", &url, Some(&admin), json!({ "name": "Q3", "max_views": 3, "recipients": ["not-an-email"] })).await;
    assert_eq!(r.error(), "bad_email", "{}", r.text());
    let r = s.json("PATCH", &url, Some(&admin), json!({ "name": "Q3", "max_views": 3, "recipients": ["ana@example.com"] })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!(r.json()["recipients"], json!(["ana@example.com"]));

    let r = s.send("POST", &format!("{url}/complete"), Some(&admin), &[], Body::empty()).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert_eq!((r.json()["name"].as_str(), r.json()["max_views"].as_i64()), (Some("Q3"), Some(3)));

    // Recipients were emailed on completion; changing them afterwards would do nothing.
    let r = s.json("PATCH", &url, Some(&admin), json!({ "recipients": ["bo@example.com"] })).await;
    assert_eq!(r.error(), "share_completed", "{}", r.text());
}

/// Files sent through an upload link belong to the link's owner; the sender can't lock them.
#[tokio::test]
async fn upload_link_files_belong_to_the_link_owner() {
    let s = Server::new();
    s.admin().await;
    let r = s.json("POST", "/api/v1/auth/register", None, json!({ "username": "carol", "email": "carol@example.com", "password": "long-password-3" })).await;
    let carol = r.json()["token"].as_str().unwrap().to_string();
    let r = s.json("POST", "/api/v1/reverse-shares", Some(&carol), json!({ "name": "Send me the contract", "max_uses": 2 })).await;
    let link = r.json()["token"].as_str().unwrap().to_string();

    let file = json!([{ "name": "contract.pdf", "content": "signed" }]);
    for locked in [json!({ "password": "x1234567" }), json!({ "max_views": 1 }), json!({ "id": "my-pick" })] {
        let mut body = json!({ "reverse_share_token": link, "files": file });
        body.as_object_mut().unwrap().extend(locked.as_object().unwrap().clone());
        let r = s.json("POST", "/api/v1/shares", None, body).await;
        assert_eq!(r.error(), "not_allowed", "{}", r.text());
    }

    let r = s.json("POST", "/api/v1/shares", None, json!({ "reverse_share_token": link, "sender": "ana@client.com", "files": file })).await;
    assert!(r.status.is_success(), "{}", r.text());
    let id = r.json()["id"].as_str().unwrap().to_string();
    let owner_key = r.json()["owner_key"].as_str().unwrap().to_string();
    let url = format!("/api/v1/shares/{id}");

    // The sender can neither lock it afterwards nor slip files into it.
    let r = s.send("PATCH", &url, None, &[("content-type", "application/json"), ("x-owner-key", &owner_key)], r#"{"password":"x1234567"}"#).await;
    assert_eq!(r.error(), "not_allowed", "{}", r.text());
    let r = s.send("PUT", &format!("{url}/files?name=extra.txt&offset=0&final=true"), None, &[("x-owner-key", &owner_key)], "x").await;
    assert_eq!(r.error(), "share_completed", "{}", r.text());

    // carol is a regular user, not an admin, and still opens and deletes what she received.
    let r = s.get(&url, Some(&carol)).await;
    assert_eq!((r.status, r.json()["sender"].as_str()), (StatusCode::OK, Some("ana@client.com")), "{}", r.text());
    assert_eq!(s.send("DELETE", &url, Some(&carol), &[], Body::empty()).await.status, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn finished_shares_gain_and_lose_files_but_keep_one() {
    let s = Server::new();
    let admin = s.admin().await;
    let r = s
        .json("POST", "/api/v1/shares", Some(&admin), json!({ "files": [{ "name": "a.txt", "content": "a" }, { "name": "b.txt", "content": "b" }] }))
        .await;
    let id = r.json()["id"].as_str().unwrap().to_string();
    let url = format!("/api/v1/shares/{id}");

    let r = s.send("PUT", &format!("{url}/files?name=c.txt&offset=0&final=true"), Some(&admin), &[], "c").await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    let names = |v: Value| -> Vec<String> { v["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect() };
    let share = s.get(&url, None).await.json();
    assert_eq!((share["completed"].as_bool(), names(share.clone())), (Some(true), vec!["a.txt".into(), "b.txt".into(), "c.txt".into()]));

    let ids: Vec<String> = share["files"].as_array().unwrap().iter().map(|f| f["id"].as_str().unwrap().to_string()).collect();
    for f in &ids[..2] {
        assert_eq!(s.send("DELETE", &format!("{url}/files/{f}"), Some(&admin), &[], Body::empty()).await.status, StatusCode::NO_CONTENT);
    }
    let r = s.send("DELETE", &format!("{url}/files/{}", ids[2]), Some(&admin), &[], Body::empty()).await;
    assert_eq!(r.error(), "share_empty", "{}", r.text());
    assert_eq!(names(s.get(&url, None).await.json()), vec!["c.txt".to_string()]);
}

#[tokio::test]
async fn zip_can_be_requested_again_by_anyone_who_can_open_the_share() {
    let s = Server::new();
    let admin = s.admin().await;
    let two = json!({ "password": "pw-1234", "files": [{ "name": "a.txt", "content": "a" }, { "name": "b.txt", "content": "b" }] });
    let id = s.json("POST", "/api/v1/shares", Some(&admin), two).await.json()["id"].as_str().unwrap().to_string();
    let zip = format!("/api/v1/shares/{id}/zip");

    // Without the password the share can't be opened, so its zip can't be rebuilt either.
    assert_eq!(s.send("POST", &zip, None, &[], Body::empty()).await.error(), "share_token_required");
    let tok = s.json("POST", &format!("/api/v1/shares/{id}/token"), None, json!({ "password": "pw-1234" })).await.json()["token"].as_str().unwrap().to_string();
    let r = s.send("POST", &zip, None, &[("x-share-token", &tok)], Body::empty()).await;
    assert!(matches!(r.status, StatusCode::OK | StatusCode::ACCEPTED), "{}", r.text());
    let mut ready = false;
    for _ in 0..50 {
        if s.get(&format!("/api/v1/shares/{id}"), Some(&admin)).await.json()["zip_url"].is_string() {
            ready = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
    }
    assert!(ready, "the zip was never built");

    let one = s.json("POST", "/api/v1/shares", Some(&admin), json!({ "files": [{ "name": "a.txt", "content": "a" }] })).await.json()["id"].as_str().unwrap().to_string();
    let r = s.send("POST", &format!("/api/v1/shares/{one}/zip"), Some(&admin), &[], Body::empty()).await;
    assert_eq!(r.error(), "zip_not_needed", "{}", r.text());
}

#[tokio::test]
async fn drafts_take_a_custom_link_that_opens_the_share() {
    let s = Server::new();
    let admin = s.admin().await;
    let taken = s.json("POST", "/api/v1/shares", Some(&admin), json!({ "files": [{ "name": "a.txt", "content": "a" }] })).await.json()["id"].as_str().unwrap().to_string();
    let draft = s.json("POST", "/api/v1/shares", Some(&admin), json!({})).await.json()["id"].as_str().unwrap().to_string();
    let url = format!("/api/v1/shares/{draft}");
    // Files go up under the random id first; the link can be chosen afterwards.
    assert_eq!(s.send("PUT", &format!("{url}/files?name=q3.pdf&offset=0&final=true"), Some(&admin), &[], "pdf").await.status, StatusCode::OK);

    assert_eq!(s.json("PATCH", &url, Some(&admin), json!({ "link": taken })).await.error(), "link_taken");
    let r = s.json("PATCH", &url, Some(&admin), json!({ "link": "q3-report" })).await;
    assert_eq!((r.status, r.json()["url"].as_str().map(|u| u.ends_with("/s/q3-report"))), (StatusCode::OK, Some(true)), "{}", r.text());
    assert_eq!(s.get("/api/v1/shares/available/q3-report", None).await.json()["available"], false);
    assert_eq!(s.send("POST", "/api/v1/shares/q3-report/complete", Some(&admin), &[], Body::empty()).await.status, StatusCode::OK);

    // The link and the id open the same share, files included.
    let by_link = s.get("/api/v1/shares/q3-report", None).await.json();
    assert_eq!((by_link["id"].as_str(), by_link["files"][0]["name"].as_str()), (Some(draft.as_str()), Some("q3.pdf")));
    let file = by_link["files"][0]["id"].as_str().unwrap();
    assert_eq!(s.get(&format!("/api/v1/shares/q3-report/files/{file}"), None).await.text(), "pdf");
    // Published links stay as people received them.
    assert_eq!(s.json("PATCH", "/api/v1/shares/q3-report", Some(&admin), json!({ "link": "other" })).await.error(), "share_completed");
}

#[tokio::test]
async fn shares_made_by_agents_name_the_key() {
    let s = Server::new();
    let admin = s.admin().await;
    let r = s.json("POST", "/api/v1/me/keys", Some(&admin), json!({ "name": "Research agent", "scopes": ["read", "write"] })).await;
    let key = r.json()["key"].as_str().unwrap().to_string();
    let r = s.send("PUT", "/api/v1/upload/notes.md", Some(&key), &[], "# hi").await;
    let id = r.json()["id"].as_str().unwrap().to_string();
    assert_eq!(s.get(&format!("/api/v1/shares/{id}"), Some(&admin)).await.json()["created_via"], "Research agent");
    let r = s.json("POST", "/api/v1/shares", Some(&admin), json!({ "files": [{ "name": "a.txt", "content": "a" }] })).await;
    assert_eq!(r.json()["created_via"], "");
}

#[tokio::test]
async fn agent_uploads_with_one_request_and_reads_text_in_slices() {
    let s = Server::new();
    let admin = s.admin().await;
    let key = s.key(&admin, &["read", "write"]).await;

    let r = s.send("PUT", "/api/v1/upload/notes.md?expiration=1h", Some(&key), &[], "0123456789").await;
    assert!(r.status.is_success(), "{}", r.text());
    let id = r.json()["id"].as_str().unwrap().to_string();

    let r = s.get(&format!("/api/v1/shares/{id}/files/notes.md/text?offset=2&limit=3"), Some(&key)).await;
    let v = r.json();
    assert_eq!((v["content"].as_str(), v["next_offset"].as_u64()), (Some("234"), Some(5)), "{v}");

    let r = s.get(&format!("/api/v1/shares/{id}/files/notes.md"), None).await;
    assert_eq!((r.status, r.text().as_str()), (StatusCode::OK, "0123456789"));
}

#[tokio::test]
async fn mcp_tools_create_and_read_shares() {
    let s = Server::new();
    let admin = s.admin().await;
    let key = s.key(&admin, &["read", "write"]).await;
    let read = s.key(&admin, &["read"]).await;

    let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } });
    let r = s.json("POST", "/mcp", Some(&key), init).await;
    assert_eq!(r.json()["result"]["serverInfo"]["title"], "Hatch");

    let res = s
        .tool(&key, "create_share", json!({ "name": "Notes", "metadata": { "task": "T-42" }, "files": [{ "name": "a.md", "content": "# hi" }] }))
        .await;
    assert_eq!(res["isError"], false, "{res}");
    let id = res["structuredContent"]["id"].as_str().unwrap().to_string();
    assert_eq!(res["structuredContent"]["metadata"]["task"], "T-42");

    let res = s.tool(&read, "read_file", json!({ "share_id": format!("http://localhost:3210/s/{id}"), "file": "a.md" })).await;
    assert_eq!(res["structuredContent"]["content"], "# hi", "{res}");

    let res = s.tool(&read, "create_share", json!({ "files": [{ "name": "b.md", "content": "x" }] })).await;
    assert!(tool_error(&res).contains("missing_scope"));
}

/// People see the full name; the username stays the account handle.
#[tokio::test]
async fn full_names_are_shown_to_people_you_share_with() {
    let s = Server::new();
    let r = s
        .json("POST", "/api/v1/auth/setup", None, json!({ "username": "alex", "display_name": "  Alex Lee ", "email": "alex@example.com", "password": "long-password-1" }))
        .await;
    assert_eq!((r.status, r.json()["user"]["display_name"].as_str()), (StatusCode::OK, Some("Alex Lee")), "{}", r.text());
    let alex = r.json()["token"].as_str().unwrap().to_string();
    let me = s.get("/api/v1/me", Some(&alex)).await.json();
    assert_eq!((me["user"]["username"].as_str(), me["user"]["display_name"].as_str()), (Some("alex"), Some("Alex Lee")));

    let r = s.json("POST", "/api/v1/auth/register", None, json!({ "username": "bob", "email": "bob@example.com", "password": "long-password-2" })).await;
    assert_eq!(r.json()["user"]["display_name"], "", "{}", r.text());
    let bob = r.json()["token"].as_str().unwrap().to_string();

    let r = s.json("PATCH", "/api/v1/me", Some(&alex), json!({ "display_name": "x".repeat(101) })).await;
    assert_eq!(r.error(), "bad_display_name", "{}", r.text());
    let r = s.json("PATCH", "/api/v1/me", Some(&alex), json!({ "display_name": "Alex Q. Lee" })).await;
    assert_eq!(r.json()["display_name"], "Alex Q. Lee", "{}", r.text());
    assert_eq!(s.get("/api/v1/me", Some(&alex)).await.json()["user"]["display_name"], "Alex Q. Lee");
    let r = s.json("PATCH", "/api/v1/me", Some(&alex), json!({ "display_nam": "typo" })).await;
    assert_eq!(r.error(), "invalid_body", "{}", r.text());

    // Shares name their creator by full name, falling back to the username.
    let files = json!([{ "name": "a.txt", "content": "a" }]);
    for (who, username, name) in [(&alex, "alex", "Alex Q. Lee"), (&bob, "bob", "bob")] {
        let r = s.json("POST", "/api/v1/shares", Some(who), json!({ "files": files })).await;
        let id = r.json()["id"].as_str().unwrap().to_string();
        let share = s.get(&format!("/api/v1/shares/{id}"), None).await.json();
        assert_eq!((share["creator"].as_str(), share["creator_name"].as_str()), (Some(username), Some(name)), "{share}");
    }

    // The upload page says who is asking by full name.
    let r = s.json("POST", "/api/v1/reverse-shares", Some(&alex), json!({ "name": "Send me the contract" })).await;
    let link = r.json()["token"].as_str().unwrap().to_string();
    assert_eq!(s.get(&format!("/api/v1/reverse-shares/{link}"), None).await.json()["owner"], "Alex Q. Lee");

    // What came in through the link names the link and who received it; other shares don't.
    let r = s.json("POST", "/api/v1/shares", None, json!({ "reverse_share_token": link, "sender": "ana@client.com", "files": files })).await;
    assert!(r.status.is_success(), "{}", r.text());
    let id = r.json()["id"].as_str().unwrap().to_string();
    let share = s.get(&format!("/api/v1/shares/{id}"), Some(&alex)).await.json();
    assert_eq!((share["received_by"].as_str(), share["reverse_share_name"].as_str()), (Some("Alex Q. Lee"), Some("Send me the contract")), "{share}");
    let r = s.json("POST", "/api/v1/shares", Some(&bob), json!({ "files": files })).await;
    assert_eq!((r.json()["received_by"].clone(), r.json()["reverse_share_name"].clone()), (Value::Null, Value::Null), "{}", r.text());

    // Admins set it too, and see it in the user list.
    let r = s.json("POST", "/api/v1/admin/users", Some(&alex), json!({ "username": "cara", "display_name": "Cara Diaz", "email": "cara@example.com" })).await;
    assert_eq!(r.json()["user"]["display_name"], "Cara Diaz", "{}", r.text());
    let cara = r.json()["user"]["id"].as_str().unwrap().to_string();
    let r = s.json("PATCH", &format!("/api/v1/admin/users/{cara}"), Some(&alex), json!({ "display_name": "" })).await;
    assert_eq!(r.json()["display_name"], "", "{}", r.text());
    let users = s.get("/api/v1/admin/users", Some(&alex)).await.json();
    let names: Vec<&str> = users["users"].as_array().unwrap().iter().map(|u| u["display_name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Alex Q. Lee", "", ""]);
}

/// Databases from before full names existed gain the column when opened.
#[test]
fn older_databases_gain_display_names() {
    let dir = std::env::temp_dir().join(format!("hatch-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("old.db");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             INSERT INTO users VALUES ('u1', 'old', 'old@example.com', 'x', 1, 0);",
        )
        .unwrap();
    let db = Db::open(&path).unwrap();
    let mut u = db.user("u1").unwrap().unwrap();
    assert_eq!((u.username.as_str(), u.display_name.as_str(), u.shown_name()), ("old", "", "old"));
    u.display_name = "Old Timer".into();
    db.update_user(&u).unwrap();
    assert_eq!(db.user("u1").unwrap().unwrap().shown_name(), "Old Timer");
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn pingvin_import_keeps_logins_links_and_share_passwords() {
    let s = Server::new();
    let src = s.dir.join("pingvin");
    std::fs::create_dir_all(src.join("uploads/shares/team_docs")).unwrap();
    std::fs::write(src.join("uploads/shares/team_docs/f1"), "first").unwrap();
    std::fs::write(src.join("uploads/shares/team_docs/f2"), "second").unwrap();
    // Pingvin hashes with node-argon2's defaults, which differ from ours: argon2id m=65536 t=3 p=4.
    let pingvin_hash = |pw: &str| {
        use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
        let params = argon2::Params::new(65536, 3, 4, None).unwrap();
        argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
            .hash_password(pw.as_bytes(), &SaltString::generate(&mut OsRng))
            .unwrap()
            .to_string()
    };
    let db = rusqlite::Connection::open(src.join("pingvin-share.db")).unwrap();
    db.execute_batch(import::pingvin_schema()).unwrap();
    db.execute(
        "INSERT INTO User(id, createdAt, updatedAt, username, email, password, isAdmin) VALUES
           ('u1', 1700000000000, 0, 'olduser', 'old@example.com', ?1, 0), ('u2', 1766000000000, 0, 'spam', 'spam@example.in', ?1, 0)",
        [pingvin_hash("pingvin-pass-1")],
    )
    .unwrap();
    db.execute(
        "INSERT INTO Share(id, createdAt, name, uploadLocked, views, expiration, creatorId) VALUES
           ('team_docs', 1700000000000, 'Team docs', 1, 7, 0, 'u1'), ('gone_share', 1700000000000, NULL, 1, 0, 0, NULL),
           ('spam_share', 1766000000000, NULL, 1, 0, 0, 'u2')",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO ShareSecurity(id, createdAt, password, shareId) VALUES ('x1', 0, ?1, 'team_docs')", [pingvin_hash("share-pass")]).unwrap();
    db.execute_batch(
        "INSERT INTO File(id, createdAt, name, size, shareId) VALUES
           ('f1', 1700000000000, 'a.txt', '5', 'team_docs'), ('f2', 1700000000001, 'b.txt', '6', 'team_docs'),
           ('f3', 1700000000000, 'lost.bin', '9', 'gone_share'), ('f4', 1766000000000, 'spam.exe', '9', 'spam_share');",
    )
    .unwrap();
    drop(db);

    let skip = ["Spam@example.in".to_string()];
    let report = import::import_pingvin(&s.state, &src, &skip).await.unwrap();
    assert_eq!((report.users, report.shares, report.files), (1, 1, 2), "{report:?}");
    assert!(report.notes.iter().any(|n| n.contains("gone_share")), "{report:?}");
    // A second run only fills gaps.
    let again = import::import_pingvin(&s.state, &src, &skip).await.unwrap();
    assert_eq!((again.users, again.shares, again.files), (0, 0, 0), "{again:?}");

    let login = |who: &'static str, pw: &'static str| s.json("POST", "/api/v1/auth/login", None, json!({ "login": who, "password": pw }));
    assert_eq!(login("olduser", "pingvin-pass-1").await.status, StatusCode::OK);
    assert!(login("olduser", "wrong-password").await.status.is_client_error());
    assert!(login("spam", "pingvin-pass-1").await.status.is_client_error());

    // Old share and file links lead to the same share; its password still guards it.
    let r = s.get("/share/team_docs", None).await;
    assert_eq!((r.status, r.location.as_str()), (StatusCode::PERMANENT_REDIRECT, "/s/team_docs"));
    let r = s.get("/api/shares/team_docs/files/f1?download=true", None).await;
    assert_eq!((r.status, r.location.as_str()), (StatusCode::PERMANENT_REDIRECT, "/api/v1/shares/team_docs/files/f1"));
    assert!(s.get("/api/v1/shares/team_docs/files/f1", None).await.status.is_client_error());
    assert!(s.json("POST", "/api/v1/shares/team_docs/token", None, json!({ "password": "nope" })).await.status.is_client_error());
    let r = s.json("POST", "/api/v1/shares/team_docs/token", None, json!({ "password": "share-pass" })).await;
    let token = r.json()["token"].as_str().unwrap().to_string();
    let r = s.send("GET", "/api/v1/shares/team_docs/files/f1", None, &[("x-share-token", &token)], Body::empty()).await;
    assert_eq!((r.status, r.text().as_str()), (StatusCode::OK, "first"));
    let r = s.send("GET", "/api/v1/shares/team_docs", None, &[("x-share-token", &token)], Body::empty()).await;
    assert!(r.json()["views"].as_i64().is_some_and(|v| v >= 7), "{}", r.text());

    assert_eq!(s.get("/api/v1/shares/gone_share", None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(s.get("/api/v1/shares/spam_share", None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(s.get("/share/..%2Fadmin", None).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn logo_letters_follow_the_brand_name() {
    let s = Server::new();
    let admin = s.admin().await;
    let favicon = |r: Reply| r.text();

    let r = s.json("PATCH", "/api/v1/admin/settings", Some(&admin), json!({ "brand.name": "Acme Files" })).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    assert!(favicon(s.get("/favicon.svg", None).await).contains(">AF</text>"));

    s.json("PATCH", "/api/v1/admin/settings", Some(&admin), json!({ "brand.logo_text": "Z" })).await;
    assert!(favicon(s.get("/favicon.svg", None).await).contains(">Z</text>"));
}
