//! Documentation written for agents: `/llms.txt` and `/api/v1/openapi.json`.

use super::AppState;
use crate::util;
use serde_json::{json, Value};

pub fn llms_txt(state: &AppState) -> String {
    let name = state.app_name();
    let url = state.public_url();
    let max = util::human_size(state.number("shares.max_size"));
    let anon = if state.flag("shares.allow_anonymous") {
        "Anonymous uploads are allowed (no key needed); keep the returned owner_key to manage the share."
    } else {
        "An API key is required to upload."
    };
    format!(
        r##"# {name}

> {tagline}. A file sharing server built to be used by AI agents as well as people:
> upload files, get links, read files people send you, and hand out upload links.

Base URL: {url}
Auth: `Authorization: Bearer <API key>` (keys start with `hk_`; create one in the web app under "API keys" ({url}/account)).
{anon}
Limits: up to {max} per share. Expirations: `30m`, `12h`, `7d`, `2w`, `3mo`, `1y` or `never`.
Errors are JSON: {{"error": "<code>", "message": "..."}}.

## MCP (recommended for agents)

Endpoint: `{url}/mcp` (streamable HTTP, JSON-RPC). Send the API key as a Bearer token.
Tools: server_info, create_share, add_file, complete_share, list_shares, get_share, read_file,
update_share, delete_share, create_upload_link, list_upload_links.

Example client config:
```json
{{ "mcpServers": {{ "{slug}": {{ "type": "http", "url": "{url}/mcp", "headers": {{ "Authorization": "Bearer hk_..." }} }} }} }}
```

## Quick upload (one request, one link)

- Raw body: `curl -H "Authorization: Bearer $KEY" -T report.pdf "{url}/api/v1/upload/report.pdf?expiration=7d"`
- Multipart: `curl -H "Authorization: Bearer $KEY" -F file=@a.png -F file=@b.png {url}/api/v1/upload`
Query options: expiration, share_name, description, password, max_views, id.
The reply is the share as JSON; `url` is the link to give people.

## Create a share with inline files (JSON)

POST {url}/api/v1/shares
```json
{{"name": "Weekly report", "expiration": "7d", "metadata": {{"task": "T-42"}},
 "files": [{{"name": "report.md", "content": "# Hello"}}, {{"name": "chart.png", "content": "<base64>", "encoding": "base64"}}]}}
```
With `files`, the share is completed immediately. Without them it stays open for uploads.

## Big files (resumable)

1. POST /api/v1/shares {{"name": "Dataset"}} -> share id (and owner_key)
2. PUT /api/v1/shares/{{id}}/files?name=data.csv&offset=0&final=false (raw bytes) -> file_id, received_bytes
3. PUT /api/v1/shares/{{id}}/files?name=data.csv&file_id=<file_id>&offset=<received_bytes>&final=true
   (a 409 reply contains expected_offset to resume from)
4. POST /api/v1/shares/{{id}}/complete

## Reading

- GET /api/v1/shares -> your shares
- GET /api/v1/shares/{{id}} -> share details and files (download_url, text_url, sha256, mime, size)
- GET /api/v1/shares/{{id}}/files/{{file id or name}} -> raw bytes (Range supported)
- GET /api/v1/shares/{{id}}/files/{{file}}/text?offset=0&limit=50000 -> JSON slice: content, encoding, next_offset
- GET /api/v1/shares/{{id}}/zip -> every file as a zip (409 zip_not_ready while it's built; POST the same URL to build it again)
- Protected share: POST /api/v1/shares/{{id}}/token {{"password": "..."}} -> token; send it as `X-Share-Token`.

## Managing

- PATCH /api/v1/shares/{{id}} {{name, description, expiration, metadata, password, max_views, recipients and link (before completing), sender}}
  `link` gives the share a custom address (/s/<link>; "" for the random id). Both the link and the id work in every URL.
- Add files to a finished share with PUT/POST /api/v1/shares/{{id}}/files; DELETE /api/v1/shares/{{id}}/files/{{file}} removes one (a share keeps at least one).
- Files sent through an upload link belong to the link's owner: no custom link, password, view limit or recipients.
- DELETE /api/v1/shares/{{id}}
- POST /api/v1/reverse-shares {{"name": "Send me your logs", "expiration": "3d", "max_uses": 1}} -> link people upload to
- GET /api/v1/reverse-shares -> upload links with the shares received

## Your account

- GET /api/v1/me -> {{"user": {{id, username, display_name, email, is_admin, created_at}}, "scopes", "via_api_key"}}
- PATCH /api/v1/me {{username, display_name, email}}: `display_name` is the full name shown to people you share with
  (up to 100 characters; empty shows the username). Shares report it as `creator_name` next to `creator` (the username);
  shares sent through an upload link also carry `received_by` (the link owner's name) and `reverse_share_name`.

Full schema: {url}/api/v1/openapi.json
"##,
        tagline = state.setting("brand.tagline"),
        slug = util::slug(&name),
    )
}

fn op(summary: &str, tag: &str) -> Value {
    json!({ "summary": summary, "tags": [tag], "responses": { "200": { "description": "OK" } } })
}

fn with_body(mut v: Value, schema: Value) -> Value {
    v["requestBody"] = json!({ "content": { "application/json": { "schema": schema } } });
    v
}

fn with_params(mut v: Value, params: &[(&str, &str, &str)]) -> Value {
    v["parameters"] = Value::Array(
        params
            .iter()
            .map(|(name, loc, desc)| json!({ "name": name, "in": loc, "required": *loc == "path", "description": desc, "schema": { "type": "string" } }))
            .collect(),
    );
    v
}

pub fn openapi(state: &AppState) -> Value {
    let file = json!({ "type": "object", "properties": {
        "name": { "type": "string" }, "content": { "type": "string" }, "encoding": { "type": "string", "enum": ["text", "base64"] } } });
    let create_share = json!({ "type": "object", "properties": {
        "id": { "type": "string" }, "name": { "type": "string" }, "description": { "type": "string" },
        "expiration": { "type": "string", "example": "7d" }, "password": { "type": "string" },
        "max_views": { "type": "integer" }, "recipients": { "type": "array", "items": { "type": "string" } },
        "metadata": { "type": "object" }, "reverse_share_token": { "type": "string" },
        "files": { "type": "array", "items": file }, "complete": { "type": "boolean" } } });
    let account = json!({ "type": "object", "properties": {
        "username": { "type": "string" }, "email": { "type": "string" }, "password": { "type": "string" },
        "display_name": { "type": "string", "maxLength": 100, "description": "Full name shown to people you share with; empty shows the username" } } });
    let update_me = json!({ "type": "object", "properties": {
        "username": { "type": "string" }, "email": { "type": "string" },
        "display_name": { "type": "string", "maxLength": 100, "description": "Full name shown to people you share with; empty shows the username" } } });
    let id = ("id", "path", "Share id");
    let fid = ("file", "path", "File id or name");
    json!({
        "openapi": "3.1.0",
        "info": { "title": format!("{} API", state.app_name()), "version": super::VERSION,
                  "description": "File sharing for people and AI agents. See /llms.txt for a guide." },
        "servers": [{ "url": state.public_url() }],
        "components": { "securitySchemes": { "bearer": { "type": "http", "scheme": "bearer" } } },
        "security": [{ "bearer": [] }],
        "paths": {
            "/api/v1/info": { "get": op("Public server settings and limits", "server") },
            "/api/v1/auth/login": { "post": with_body(op("Sign in; returns a session token", "auth"), json!({ "type": "object", "properties": { "login": { "type": "string" }, "password": { "type": "string" } } })) },
            "/api/v1/auth/register": { "post": with_body(op("Create an account", "auth"), account) },
            "/api/v1/me": { "get": op("The signed-in account (id, username, display_name, email, is_admin, created_at)", "auth"), "patch": with_body(op("Change your username, display name or email", "auth"), update_me) },
            "/api/v1/me/keys": { "get": op("List API keys", "auth"), "post": with_body(op("Create an API key (shown once)", "auth"), json!({ "type": "object", "properties": { "name": { "type": "string" }, "scopes": { "type": "array", "items": { "type": "string", "enum": ["read", "write", "admin"] } }, "expires_days": { "type": "integer" } } })) },
            "/api/v1/upload": { "post": with_params(op("Quick upload: multipart files or raw body -> completed share", "shares"), &[("name", "query", "File name for a raw body"), ("expiration", "query", "e.g. 7d")]) },
            "/api/v1/shares": { "get": op("My shares", "shares"), "post": with_body(op("Create a share (optionally with inline files)", "shares"), create_share) },
            "/api/v1/shares/{id}": {
                "get": with_params(op("Share details and files", "shares"), &[id]),
                "patch": with_params(op("Update a share", "shares"), &[id]),
                "delete": with_params(op("Delete a share", "shares"), &[id]) },
            "/api/v1/shares/{id}/token": { "post": with_params(op("Get an access token for a protected share", "shares"), &[id]) },
            "/api/v1/shares/{id}/complete": { "post": with_params(op("Complete (lock) a share", "shares"), &[id]), "delete": with_params(op("Reopen a share for editing", "shares"), &[id]) },
            "/api/v1/shares/{id}/files": {
                "put": with_params(op("Upload raw bytes (resumable chunks)", "files"), &[id, ("name", "query", "File name"), ("file_id", "query", "From the first chunk"), ("offset", "query", "Bytes already sent"), ("final", "query", "true on the last chunk")]),
                "post": with_params(op("Upload files as multipart/form-data", "files"), &[id]) },
            "/api/v1/shares/{id}/files/{file}": { "get": with_params(op("Download a file (Range supported)", "files"), &[id, fid, ("download", "query", "false to show inline")]), "delete": with_params(op("Remove a file from an open share", "files"), &[id, fid]) },
            "/api/v1/shares/{id}/files/{file}/text": { "get": with_params(op("Read a slice of a file as text/base64 JSON", "files"), &[id, fid, ("offset", "query", "Start byte"), ("limit", "query", "Bytes"), ("encoding", "query", "base64 to force")]) },
            "/api/v1/shares/{id}/zip": { "get": with_params(op("All files as a zip", "files"), &[id]), "post": with_params(op("Build the zip again (after a failed build)", "files"), &[id]) },
            "/api/v1/reverse-shares": { "get": op("My upload links", "upload links"), "post": op("Create an upload link", "upload links") },
            "/api/v1/reverse-shares/{token}": { "get": op("What an upload link allows", "upload links"), "delete": op("Delete an upload link (by id)", "upload links") },
            "/mcp": { "post": op("Model Context Protocol endpoint (JSON-RPC)", "agents") }
        }
    })
}
