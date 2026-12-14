//! Model Context Protocol endpoint (`POST /mcp`, streamable HTTP, JSON replies).
//! Agents connect with an API key (`Authorization: Bearer hk_...`) and get
//! tools to create shares, upload files, read files and manage upload links.

use super::api::{make_reverse_share, read_slice, NewReverseShare};
use super::shares::{self, CreateShareInput, InlineFile};
use super::{ApiError, ApiResult, Caller, State, VERSION};
use crate::util;
use axum::{
    extract::State as St,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};

pub fn routes() -> Router<State> {
    Router::new().route(
        "/mcp",
        post(handle).get(|| async { (StatusCode::METHOD_NOT_ALLOWED, "Use POST with JSON-RPC") }),
    )
}

async fn handle(St(state): St<State>, caller: Result<Caller, ApiError>, Json(body): Json<Value>) -> Response {
    let caller = match caller {
        Ok(c) => c,
        Err(e) => return e.into_response(),
    };
    match body {
        Value::Array(items) => {
            let mut out = vec![];
            for item in items {
                if let Some(r) = dispatch(&state, &caller, item).await {
                    out.push(r);
                }
            }
            if out.is_empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                Json(Value::Array(out)).into_response()
            }
        }
        item => match dispatch(&state, &caller, item).await {
            Some(r) => Json(r).into_response(),
            None => StatusCode::ACCEPTED.into_response(),
        },
    }
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

async fn dispatch(state: &State, caller: &Caller, msg: Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(json!({}));
    let id = id?; // notifications get no reply
    let result = match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
            let version = if ["2024-11-05", "2025-03-26", "2025-06-18"].contains(&asked) { asked } else { "2025-06-18" };
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": util::slug(&state.app_name()), "title": state.app_name(), "version": VERSION },
                "instructions": instructions(state),
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let result = match check_args(name, &args) {
                Ok(()) => call_tool(state, caller, name, args).await,
                Err(e) => Err(e),
            };
            match result {
                Ok(v) => json!({
                    "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }],
                    "structuredContent": v,
                    "isError": false,
                }),
                Err(e) => json!({
                    "content": [{ "type": "text", "text": format!("Error ({}): {}", e.code, e.message) }],
                    "isError": true,
                }),
            }
        }
        "resources/list" => json!({ "resources": [] }),
        "prompts/list" => json!({ "prompts": [] }),
        _ => return Some(rpc_error(id, -32601, &format!("Unknown method '{method}'"))),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn instructions(state: &State) -> String {
    format!(
        "{name} stores files and hands out share links. Use create_share to upload one or more files \
         (text inline, or base64 for binary) and get a link back. Use list_shares/get_share/read_file to \
         find and read files people shared. Use create_upload_link to let a person send files to you. \
         Expirations look like 1h, 7d, 3mo or never. Max share size: {size}.",
        name = state.app_name(),
        size = util::human_size(state.number("shares.max_size"))
    )
}

fn file_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": { "type": "string", "description": "File name, e.g. report.md" },
            "content": { "type": "string", "description": "File contents: plain text, or base64 when encoding is base64" },
            "encoding": { "type": "string", "enum": ["text", "base64"], "default": "text" }
        },
        "required": ["name", "content"]
    })
}

fn tools() -> Value {
    json!([
        {
            "name": "server_info",
            "title": "Server info",
            "description": "Who you are signed in as, the server's limits (max size, expirations) and its public address.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "create_share",
            "title": "Create share",
            "description": "Upload files and get a share link. By default the share is completed (visible) right away; pass complete=false to add more files with add_file first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "files": { "type": "array", "items": file_schema() },
                    "name": { "type": "string", "description": "Title of the share" },
                    "description": { "type": "string" },
                    "expiration": { "type": "string", "description": "e.g. 1h, 7d, 3mo, never. Server default if omitted." },
                    "password": { "type": "string", "description": "Visitors must enter this password" },
                    "max_views": { "type": "integer", "description": "Share stops working after this many visits" },
                    "metadata": { "type": "object", "description": "Any JSON you want to keep with the share (task id, source, tags...)" },
                    "id": { "type": "string", "description": "Custom link id (optional)" },
                    "complete": { "type": "boolean", "default": true }
                },
                "required": ["files"]
            }
        },
        {
            "name": "add_file",
            "title": "Add file",
            "description": "Add a file to one of your shares. A finished share gets it right away; one made with create_share complete=false needs complete_share afterwards.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "share_id": { "type": "string" },
                    "name": { "type": "string" },
                    "content": { "type": "string" },
                    "encoding": { "type": "string", "enum": ["text", "base64"], "default": "text" },
                    "owner_key": { "type": "string", "description": "Only needed for shares created without an account" }
                },
                "required": ["share_id", "name", "content"]
            }
        },
        {
            "name": "complete_share",
            "title": "Complete share",
            "description": "Lock a share so its link works for visitors.",
            "inputSchema": { "type": "object", "properties": { "share_id": { "type": "string" }, "owner_key": { "type": "string" } }, "required": ["share_id"] }
        },
        {
            "name": "list_shares",
            "title": "List my shares",
            "description": "Your active shares with their files, links, sizes and metadata.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "get_share",
            "title": "Get share",
            "description": "Details and file list of a share by id or link. Pass the password for protected shares.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "share_id": { "type": "string", "description": "Share id or full share link" },
                    "password": { "type": "string" },
                    "share_token": { "type": "string", "description": "Token from an earlier get_share of a protected share (saves a view)" },
                    "owner_key": { "type": "string", "description": "Only needed for shares created without an account" }
                },
                "required": ["share_id"]
            },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "read_file",
            "title": "Read file",
            "description": "Read a file's contents (text, or base64 for binary). Large files are read in slices: pass offset=next_offset to continue.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "share_id": { "type": "string" },
                    "file": { "type": "string", "description": "File id or exact file name" },
                    "offset": { "type": "integer", "default": 0 },
                    "limit": { "type": "integer", "description": "Bytes to read (server maximum applies)" },
                    "encoding": { "type": "string", "enum": ["auto", "base64"], "default": "auto" },
                    "password": { "type": "string" },
                    "share_token": { "type": "string", "description": "Token from get_share of a protected share (saves a view)" },
                    "owner_key": { "type": "string", "description": "Only needed for shares created without an account" }
                },
                "required": ["share_id", "file"]
            },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "update_share",
            "title": "Update share",
            "description": "Change a share's name, description, expiration or metadata.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "share_id": { "type": "string" }, "name": { "type": "string" }, "description": { "type": "string" },
                    "expiration": { "type": "string" }, "metadata": { "type": "object" }, "owner_key": { "type": "string" }
                },
                "required": ["share_id"]
            }
        },
        {
            "name": "delete_share",
            "title": "Delete share",
            "description": "Delete a share and its files for good.",
            "inputSchema": { "type": "object", "properties": { "share_id": { "type": "string" }, "owner_key": { "type": "string" } }, "required": ["share_id"] },
            "annotations": { "destructiveHint": true }
        },
        {
            "name": "create_upload_link",
            "title": "Create upload link",
            "description": "Make a link a person can use to send files to you (a reverse share). Their uploads show up in list_upload_links.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "What you're asking for, shown on the upload page" },
                    "expiration": { "type": "string", "default": "7d" },
                    "max_uses": { "type": "integer", "default": 1 },
                    "max_share_size": { "type": "string", "description": "e.g. 100MB" }
                }
            }
        },
        {
            "name": "list_upload_links",
            "title": "List upload links",
            "description": "Your upload links and the shares people sent through them.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": { "readOnlyHint": true }
        }
    ])
}

/// Misspelled argument names fail loudly instead of being ignored (e.g. "expires" for "expiration").
fn check_args(name: &str, args: &Value) -> ApiResult<()> {
    let tools = tools();
    let Some(props) = tools
        .as_array()
        .and_then(|t| t.iter().find(|t| t["name"] == name))
        .and_then(|t| t["inputSchema"]["properties"].as_object())
    else {
        return Ok(()); // unknown tool: call_tool reports it
    };
    let Some(given) = args.as_object() else {
        return Err(ApiError::bad("bad_arguments", "arguments must be a JSON object"));
    };
    if let Some(k) = given.keys().find(|k| !props.contains_key(*k)) {
        let allowed: Vec<&str> = props.keys().map(String::as_str).collect();
        return Err(ApiError::bad(
            "unknown_argument",
            format!("{name} has no argument '{k}'. Allowed: {}", if allowed.is_empty() { "none".into() } else { allowed.join(", ") }),
        ));
    }
    Ok(())
}

fn s(args: &Value, k: &str) -> Option<String> {
    args.get(k).and_then(|v| v.as_str()).map(|v| v.to_string())
}

/// Accept "abc123" or "https://host/s/abc123".
fn share_id_arg(args: &Value) -> ApiResult<String> {
    let raw = s(args, "share_id").ok_or_else(|| ApiError::bad("missing_argument", "share_id is required"))?;
    let raw = raw.trim().trim_end_matches('/');
    Ok(raw.rsplit("/s/").next().unwrap_or(raw).split(['?', '#']).next().unwrap_or(raw).to_string())
}

/// Share token for a protected share, from a password or a given token.
fn token_for(state: &State, caller: &Caller, share: &super::db::Share, args: &Value) -> ApiResult<Option<String>> {
    if let Some(t) = s(args, "share_token") {
        return Ok(Some(t));
    }
    if shares::is_owner(caller, share) || (share.password_hash.is_none() && share.max_views.is_none()) {
        return Ok(None);
    }
    shares::issue_share_token(state, caller, share, s(args, "password").as_deref()).map(Some)
}

async fn call_tool(state: &State, caller: &Caller, name: &str, args: Value) -> ApiResult<Value> {
    match name {
        "server_info" => {
            let mut v = super::api::info_json(state);
            v["signed_in_as"] = json!(caller.user.as_ref().map(|u| &u.username));
            v["signed_in_display_name"] = json!(caller.user.as_ref().map(|u| &u.display_name));
            v["scopes"] = json!(caller.scopes);
            Ok(v)
        }
        "create_share" => {
            let files: Vec<InlineFile> = serde_json::from_value(args.get("files").cloned().unwrap_or(json!([])))
                .map_err(|e| ApiError::bad("bad_files", e.to_string()))?;
            if files.is_empty() {
                return Err(ApiError::bad("missing_argument", "Give at least one file"));
            }
            let input = CreateShareInput {
                id: s(&args, "id"),
                name: s(&args, "name"),
                description: s(&args, "description"),
                expiration: s(&args, "expiration"),
                password: s(&args, "password"),
                max_views: args.get("max_views").and_then(|v| v.as_i64()),
                metadata: args.get("metadata").cloned(),
                complete: Some(args.get("complete").and_then(|v| v.as_bool()).unwrap_or(true)),
                files,
                ..Default::default()
            };
            let (share, owner_key) = shares::create_share(state, caller, input).await?;
            let files = state.db.files(&share.id)?;
            let mut v = shares::share_json(state, &share, &files, true);
            v["owner_key"] = json!(owner_key);
            Ok(v)
        }
        "add_file" => {
            let id = share_id_arg(&args)?;
            let share = shares::load_share(state, &id)?;
            shares::can_manage(caller, &share, s(&args, "owner_key").as_deref())?;
            let f = InlineFile {
                name: s(&args, "name").unwrap_or_default(),
                content: s(&args, "content").unwrap_or_default(),
                encoding: s(&args, "encoding"),
            };
            if f.name.trim().is_empty() {
                return Err(ApiError::bad("missing_argument", "name is required"));
            }
            let data = shares::decode_inline(&f)?;
            let row = shares::add_file_bytes(state, &share, &f.name, data).await?;
            Ok(shares::file_json(state, &share, &row))
        }
        "complete_share" => {
            let id = share_id_arg(&args)?;
            let share = shares::load_share(state, &id)?;
            let id = share.id.clone();
            shares::can_manage(caller, &share, s(&args, "owner_key").as_deref())?;
            let share = shares::complete_share(state, &id).await?;
            Ok(shares::share_json(state, &share, &state.db.files(&id)?, true))
        }
        "list_shares" => {
            let u = caller.require("read")?;
            let list: Vec<Value> = state
                .db
                .shares_by_user(&u.id, util::now())?
                .iter()
                .map(|sh| shares::share_json(state, sh, &state.db.files(&sh.id).unwrap_or_default(), true))
                .collect();
            Ok(json!({ "shares": list }))
        }
        "get_share" => {
            let id = share_id_arg(&args)?;
            let share = shares::load_share(state, &id)?;
            let id = share.id.clone();
            let token = token_for(state, caller, &share, &args)?;
            let owner = shares::check_access(state, caller, &share, token.as_deref(), s(&args, "owner_key").as_deref())?;
            let mut v = shares::share_json(state, &share, &state.db.files(&id)?, owner);
            if let Some(t) = token {
                v["share_token"] = json!(t);
            }
            Ok(v)
        }
        "read_file" => {
            let id = share_id_arg(&args)?;
            let share = shares::load_share(state, &id)?;
            let id = share.id.clone();
            let token = token_for(state, caller, &share, &args)?;
            shares::check_access(state, caller, &share, token.as_deref(), s(&args, "owner_key").as_deref())?;
            let file = s(&args, "file").ok_or_else(|| ApiError::bad("missing_argument", "file is required"))?;
            let f = state.db.file(&id, &file)?.ok_or_else(|| ApiError::not_found(format!("No file '{file}' in this share")))?;
            let max = state.number("shares.text_preview_limit").max(1024);
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(max).min(max);
            let offset = args.get("offset").and_then(|v| v.as_u64()).unwrap_or(0);
            let b64 = s(&args, "encoding").is_some_and(|e| e == "base64");
            read_slice(state, &f, offset, limit, b64).await
        }
        "update_share" => {
            let id = share_id_arg(&args)?;
            let mut share = shares::load_share(state, &id)?;
            let id = share.id.clone();
            shares::can_manage(caller, &share, s(&args, "owner_key").as_deref())?;
            if let Some(n) = s(&args, "name") {
                share.name = n;
            }
            if let Some(d) = s(&args, "description") {
                share.description = d;
            }
            if let Some(e) = s(&args, "expiration") {
                share.expires_at = util::parse_expiration(&e).map_err(|e| ApiError::bad("bad_expiration", e))?;
            }
            if let Some(m) = args.get("metadata").filter(|m| m.is_object()) {
                share.metadata = m.clone();
            }
            state.db.update_share(&share)?;
            Ok(shares::share_json(state, &share, &state.db.files(&id)?, true))
        }
        "delete_share" => {
            let id = share_id_arg(&args)?;
            let share = shares::load_share(state, &id)?;
            let id = share.id.clone();
            shares::can_manage(caller, &share, s(&args, "owner_key").as_deref())?;
            shares::remove_share(state, &id).await;
            Ok(json!({ "deleted": id }))
        }
        "create_upload_link" => {
            let b = NewReverseShare {
                name: s(&args, "name").unwrap_or_default(),
                expiration: s(&args, "expiration"),
                max_share_size: s(&args, "max_share_size"),
                max_uses: args.get("max_uses").and_then(|v| v.as_i64()),
                ..Default::default()
            };
            let rs = make_reverse_share(state, caller, b)?;
            Ok(shares::reverse_share_json(state, &rs, false))
        }
        "list_upload_links" => {
            let u = caller.require("read")?;
            let list: Vec<Value> = state
                .db
                .reverse_shares_by_user(&u.id)?
                .iter()
                .map(|r| shares::reverse_share_json(state, r, true))
                .collect();
            Ok(json!({ "upload_links": list }))
        }
        other => Err(ApiError::bad("unknown_tool", format!("No tool named '{other}'"))),
    }
}
