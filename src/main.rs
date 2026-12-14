//! Hatch: a self-hosted, white-label file sharing server for people and AI agents.
//! One port serves the web app, the REST API (`/api/v1`) and the MCP endpoint (`/mcp`).
//!
//!   hatch                 start the server (same as `hatch serve`)
//!   hatch serve           start the server
//!   hatch create-admin    add an admin account from the command line
//!   hatch config-example  print a config file with every option

mod config;
mod server;
mod util;

use std::sync::Arc;

fn usage() -> &'static str {
    "Usage:
  hatch [serve] [--config FILE] [--bind ADDR] [--data DIR]
                                Run the server: web app, REST API and MCP for agents
  hatch create-admin USER EMAIL PASSWORD [--config FILE] [--data DIR]
                                Add an admin account from the command line
  hatch import-pingvin DIR [--skip-user EMAIL]... [--config FILE] [--data DIR]
                                Copy users, upload links, shares and files from a Pingvin
                                Share data folder (the one holding pingvin-share.db)
  hatch config-example          Print a config file with every option
  hatch version | help

Every option can also be set with environment variables, e.g.
  APP_BRAND_NAME=\"Acme Files\" APP_STORAGE_BACKEND=s3 APP_STORAGE_BUCKET=files hatch serve"
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_env("LOG").unwrap_or_else(|_| "info,object_store=warn,hyper=warn".into());
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(e) = run(&args) {
        eprintln!("Error: {e:#}");
        std::process::exit(1);
    }
}

fn load_config(args: &[String]) -> anyhow::Result<config::BootConfig> {
    let mut boot = config::BootConfig::load(flag_value(args, "--config").as_deref().map(std::path::Path::new))?;
    if let Some(b) = flag_value(args, "--bind") {
        boot.set("server.bind", b);
    }
    if let Some(d) = flag_value(args, "--data") {
        boot.set("server.data_dir", d);
    }
    Ok(boot)
}

fn run(args: &[String]) -> anyhow::Result<()> {
    let cmd = args.first().map(String::as_str).unwrap_or("");
    match cmd {
        "" | "serve" | "server" => serve(args),
        "--config" | "--bind" | "--data" => serve(args),
        "create-admin" => {
            let (Some(user), Some(email), Some(pw)) = (args.get(1), args.get(2), args.get(3)) else {
                anyhow::bail!("create-admin needs USER EMAIL PASSWORD");
            };
            let boot = load_config(args)?;
            let data_dir = server::default_data_dir(&boot);
            let state = server::AppState::new(boot, data_dir)?;
            let u = server::db::User {
                id: uuid::Uuid::new_v4().to_string(),
                username: user.clone(),
                email: email.clone(),
                password_hash: server::shares::hash_password(pw).map_err(|e| anyhow::anyhow!(e.message))?,
                is_admin: true,
                created_at: util::now(),
                display_name: String::new(),
            };
            state.db.insert_user(&u)?;
            println!("Admin '{user}' created.");
            Ok(())
        }
        "import-pingvin" => {
            let Some(dir) = args.get(1).filter(|a| !a.starts_with("--")) else {
                anyhow::bail!("import-pingvin needs the Pingvin data folder (the one holding pingvin-share.db)");
            };
            let skip: Vec<String> = args.windows(2).filter(|w| w[0] == "--skip-user").map(|w| w[1].clone()).collect();
            init_logging();
            let boot = load_config(args)?;
            let data_dir = server::default_data_dir(&boot);
            let state = Arc::new(server::AppState::new(boot, data_dir)?);
            let rt = tokio::runtime::Runtime::new()?;
            let report = rt.block_on(async {
                state.storage.self_test().await?;
                server::import::import_pingvin(&state, std::path::Path::new(dir), &skip).await
            })?;
            for n in &report.notes {
                println!("note: {n}");
            }
            println!(
                "Imported {} user(s), {} upload link(s), {} share(s), {} file(s) ({}).",
                report.users, report.upload_links, report.shares, report.files, util::human_size(report.bytes)
            );
            Ok(())
        }
        "config-example" => {
            print!("{}", config::example_toml());
            Ok(())
        }
        "version" | "--version" | "-V" => {
            println!("{}", server::VERSION);
            Ok(())
        }
        "help" | "--help" | "-h" => {
            println!("{}", usage());
            Ok(())
        }
        other => anyhow::bail!("Unknown command '{other}'\n\n{}", usage()),
    }
}

fn serve(args: &[String]) -> anyhow::Result<()> {
    let known = ["serve", "server", "--config", "--bind", "--data"];
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if !known.contains(&a) {
            anyhow::bail!("Unknown option '{a}'. This is a web server; there is no desktop window.\n\n{}", usage());
        }
        i += if a.starts_with("--") { 2 } else { 1 };
    }
    init_logging();
    let mut boot = load_config(args)?;
    let data_dir = server::default_data_dir(&boot);
    let bind = boot.get("server.bind");
    if let Ok(addr) = bind.parse() {
        boot.default_public_url_for(addr);
    }
    let state = Arc::new(server::AppState::new(boot, data_dir)?);
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(server::run(state, &bind, stop_requested()))
}

/// Ctrl+C, or the terminate request a container runtime sends on stop.
async fn stop_requested() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut term) => {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {}
                    _ = term.recv() => {}
                }
            }
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
