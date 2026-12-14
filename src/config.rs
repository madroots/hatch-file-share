//! Settings: one registry of every option, with a default, a label and a group.
//!
//! Where a value comes from, lowest to highest priority:
//!   1. the default below,
//!   2. `config.toml` (e.g. `[brand] name = "Acme Drop"`),
//!   3. environment variables (`APP_BRAND_NAME=...`, dots become underscores),
//!   4. for options marked `editable`, what an admin saved in the web app (Admin → Settings).
//!
//! White-labelling is therefore a matter of setting `brand.*` anywhere above.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    LongText,
    Bool,
    Number,
    Secret,
    Color,
}

pub struct Def {
    pub key: &'static str,
    pub default: &'static str,
    pub kind: Kind,
    pub group: &'static str,
    pub label: &'static str,
    pub help: &'static str,
    /// Can be changed at runtime from the web admin pages (stored in the database).
    pub editable: bool,
    /// Shown to visitors through `/api/v1/info`.
    pub public: bool,
}

const fn d(
    key: &'static str,
    default: &'static str,
    kind: Kind,
    group: &'static str,
    label: &'static str,
    help: &'static str,
    editable: bool,
    public: bool,
) -> Def {
    Def { key, default, kind, group, label, help, editable, public }
}

use Kind::*;

pub const DEFS: &[Def] = &[
    // --- Branding (white-label) ---
    d("brand.name", "Hatch", Text, "Branding", "Product name", "Shown in the title, web pages, emails and agent docs.", true, true),
    d("brand.tagline", "File sharing for people and AI agents", Text, "Branding", "Tagline", "One line under the name on the home page.", true, true),
    d("brand.logo_text", "", Text, "Branding", "Logo letters", "One or two letters drawn in the logo badge. Empty: the product name's initials.", true, true),
    d("brand.accent", "#7C5CFF", Color, "Branding", "Accent colour", "Hex colour used for buttons and highlights.", true, true),
    d("brand.footer", "", Text, "Branding", "Footer text", "Optional line at the bottom of web pages.", true, true),
    d("brand.support_url", "", Text, "Branding", "Support / legal link", "Optional link shown in the footer (imprint, privacy, help).", true, true),
    d("brand.show_home_page", "true", Bool, "Branding", "Show home page", "When off, visitors to / go straight to sign in.", true, true),
    // --- General ---
    d("server.public_url", "http://localhost:3210", Text, "General", "Public address", "The address people and agents use to reach this server; used in share links.", true, true),
    d("session.days", "30", Number, "General", "Sign-in lasts (days)", "How long a browser sign-in stays valid.", true, false),
    // --- Shares ---
    d("shares.allow_registration", "true", Bool, "Shares", "Allow sign-up", "Anyone can create an account.", true, true),
    d("shares.allow_anonymous", "false", Bool, "Shares", "Allow anonymous shares", "People without an account can create shares.", true, true),
    d("shares.default_expiration", "7d", Text, "Shares", "Default expiration", "Used when a share does not say (e.g. 1h, 7d, 3mo, never).", true, true),
    d("shares.max_expiration", "0", Text, "Shares", "Longest expiration", "Upper limit for expirations (e.g. 30d); 0 means no limit and allows 'never'.", true, true),
    d("shares.id_length", "8", Number, "Shares", "Share link length", "Characters in generated share ids.", true, true),
    d("shares.max_size", "1000000000", Number, "Shares", "Max share size (bytes)", "Total size allowed per share.", true, true),
    d("shares.chunk_size", "10000000", Number, "Shares", "Upload chunk size (bytes)", "Clients split big files into chunks of this size.", true, true),
    d("shares.zip_enabled", "true", Bool, "Shares", "Offer 'download all' zip", "Builds a zip of every share with more than one file.", true, true),
    d("shares.zip_level", "6", Number, "Shares", "Zip compression (0-9)", "Higher is smaller but slower.", true, false),
    d("shares.text_preview_limit", "200000", Number, "Shares", "Max text read per call (bytes)", "Largest slice agents can read from a file in one request.", true, true),
    // --- Email ---
    d("email.recipients_enabled", "false", Bool, "Email", "Email share recipients", "Lets uploaders add email addresses that receive the link.", true, true),
    d("email.recipients_subject", "Files shared with you", Text, "Email", "Recipient subject", "", true, false),
    d("email.recipients_message", "Hi!\n\n{creator} shared files with you: {shareUrl}\n\nThe share expires {expires}.\n\n{desc}\n\nSent with {appName}", LongText, "Email", "Recipient message", "Placeholders: {creator} {shareUrl} {expires} {desc} {appName}", true, false),
    d("email.reverse_subject", "Someone used your upload link", Text, "Email", "Upload link subject", "", true, false),
    d("email.reverse_message", "Hi!\n\nA share was just created with your upload link: {shareUrl}\n\nSent with {appName}", LongText, "Email", "Upload link message", "Placeholders: {shareUrl} {appName}", true, false),
    d("smtp.enabled", "false", Bool, "Email", "Send email", "Turn on outgoing email (SMTP).", true, false),
    d("smtp.host", "", Text, "Email", "SMTP host", "", true, false),
    d("smtp.port", "587", Number, "Email", "SMTP port", "", true, false),
    d("smtp.security", "starttls", Text, "Email", "SMTP security", "starttls, tls or none", true, false),
    d("smtp.username", "", Text, "Email", "SMTP user", "", true, false),
    d("smtp.password", "", Secret, "Email", "SMTP password", "", true, false),
    d("smtp.from", "", Text, "Email", "From address", "e.g. Files <files@example.com>", true, false),
    // --- Security scan ---
    d("scan.enabled", "false", Bool, "Security", "Virus scan with ClamAV", "Scans every completed share; infected shares are removed.", true, false),
    d("scan.clamd", "127.0.0.1:3310", Text, "Security", "ClamAV address", "host:port of a clamd daemon.", true, false),
    // --- Start-up only (config file or environment) ---
    d("server.bind", "0.0.0.0:3210", Text, "Server", "Listen address", "Where the server listens.", false, false),
    d("server.data_dir", "", Text, "Server", "Data folder", "Database and temporary uploads. Default: ./data next to where the server starts.", false, false),
    d("server.cors_origins", "*", Text, "Server", "Allowed web origins", "Comma separated, or * for any.", false, false),
    d("storage.backend", "local", Text, "Storage", "Storage backend", "local, s3, gcs, azure or memory.", false, false),
    d("storage.local_path", "", Text, "Storage", "Local folder", "For local storage. Default: <data folder>/files.", false, false),
    d("storage.bucket", "", Text, "Storage", "Bucket / container", "For s3, gcs and azure.", false, false),
    d("storage.prefix", "", Text, "Storage", "Path prefix", "Optional folder inside the bucket.", false, false),
    d("storage.region", "", Text, "Storage", "Region", "S3 region (e.g. us-east-1, auto for R2).", false, false),
    d("storage.endpoint", "", Text, "Storage", "Endpoint", "S3-compatible endpoint (MinIO, R2, B2, Wasabi, Spaces...). Empty for AWS.", false, false),
    d("storage.access_key", "", Text, "Storage", "Access key", "S3 access key id. Falls back to AWS_ACCESS_KEY_ID.", false, false),
    d("storage.secret_key", "", Secret, "Storage", "Secret key", "S3 secret. Falls back to AWS_SECRET_ACCESS_KEY.", false, false),
    d("storage.path_style", "false", Bool, "Storage", "Path-style URLs", "Needed by MinIO and some S3-compatible services.", false, false),
    d("storage.allow_http", "false", Bool, "Storage", "Allow plain HTTP", "For local MinIO without TLS.", false, false),
    d("storage.gcs_service_account", "", Text, "Storage", "GCS service account file", "Path to a JSON key. Falls back to GOOGLE_SERVICE_ACCOUNT.", false, false),
    d("storage.azure_account", "", Text, "Storage", "Azure storage account", "Falls back to AZURE_STORAGE_ACCOUNT_NAME.", false, false),
    d("storage.azure_key", "", Secret, "Storage", "Azure access key", "Falls back to AZURE_STORAGE_ACCOUNT_KEY.", false, false),
];

pub fn def(key: &str) -> Option<&'static Def> {
    DEFS.iter().find(|d| d.key == key)
}

pub fn env_name(key: &str) -> String {
    format!("APP_{}", key.replace('.', "_").to_uppercase())
}

/// Start-up configuration: defaults + config file + environment. Admin overrides
/// stored in the database are layered on top by the server's settings store.
#[derive(Clone, Debug, Default)]
pub struct BootConfig {
    pub values: BTreeMap<String, String>,
    pub file: Option<PathBuf>,
}

impl BootConfig {
    pub fn load(config_path: Option<&Path>) -> anyhow::Result<Self> {
        let mut values: BTreeMap<String, String> =
            DEFS.iter().map(|d| (d.key.to_string(), d.default.to_string())).collect();
        let mut used_file = None;
        let candidate = config_path
            .map(PathBuf::from)
            .or_else(|| std::env::var("APP_CONFIG").ok().map(PathBuf::from))
            .or_else(|| Some(PathBuf::from("config.toml")).filter(|p| p.exists()));
        if let Some(path) = candidate {
            if path.exists() {
                let text = std::fs::read_to_string(&path)?;
                let table: toml::Table = toml::from_str(&text)
                    .map_err(|e| anyhow::anyhow!("{}: {e}", path.display()))?;
                flatten("", &toml::Value::Table(table), &mut values);
                used_file = Some(path);
            } else if config_path.is_some() {
                anyhow::bail!("Config file {} not found", path.display());
            }
        }
        for d in DEFS {
            if let Ok(v) = std::env::var(env_name(d.key)) {
                values.insert(d.key.to_string(), v);
            }
        }
        Ok(Self { values, file: used_file })
    }

    pub fn get(&self, key: &str) -> String {
        self.values.get(key).cloned().unwrap_or_default()
    }

    /// When nobody set a public address, point it at the port we listen on.
    pub fn default_public_url_for(&mut self, addr: std::net::SocketAddr) {
        let explicit = std::env::var(env_name("server.public_url")).is_ok()
            || self.get("server.public_url") != def("server.public_url").map(|d| d.default).unwrap_or_default();
        if !explicit {
            let host = if addr.ip().is_unspecified() { "localhost".to_string() } else { addr.ip().to_string() };
            self.set("server.public_url", format!("http://{host}:{}", addr.port()));
        }
    }

    pub fn set(&mut self, key: &str, value: impl Into<String>) {
        self.values.insert(key.to_string(), value.into());
    }
}

fn flatten(prefix: &str, value: &toml::Value, out: &mut BTreeMap<String, String>) {
    match value {
        toml::Value::Table(t) => {
            for (k, v) in t {
                let key = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
                flatten(&key, v, out);
            }
        }
        toml::Value::String(s) => {
            out.insert(prefix.to_string(), s.clone());
        }
        other => {
            out.insert(prefix.to_string(), other.to_string());
        }
    }
}

/// A commented example config with every option, for `hatch config-example`.
pub fn example_toml() -> String {
    let mut out = String::from(
        "# Configuration file. Every option can also be set with an environment variable:\n\
         # the key in capitals with dots as underscores and APP_ in front,\n\
         # e.g. brand.name -> APP_BRAND_NAME, storage.backend -> APP_STORAGE_BACKEND.\n\
         # Options marked (web) can later be changed by an admin in the web app (Admin -> Settings).\n",
    );
    let mut section = "";
    for d in DEFS {
        let (sec, name) = d.key.split_once('.').unwrap();
        if sec != section {
            out.push_str(&format!("\n[{sec}]\n"));
            section = sec;
        }
        let mark = if d.editable { " (web)" } else { "" };
        out.push_str(&format!("# {}{mark}. {}\n", d.label, d.help));
        let value = match d.kind {
            Kind::Bool | Kind::Number => d.default.to_string(),
            _ => format!("{:?}", d.default),
        };
        out.push_str(&format!("# {name} = {value}\n"));
    }
    out
}
