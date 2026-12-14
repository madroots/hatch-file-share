<div align="center">

<img src="docs/logo.svg" width="72" height="72" alt="Hatch logo">

# Hatch

**Self-hosted file sharing for people and their AI agents.**<br>
Send files with a link, ask people for files, and let agents do both over MCP or REST.

[![License: MIT](https://img.shields.io/badge/license-MIT-1F5BD6)](LICENSE)
![Rust](https://img.shields.io/badge/built_with-Rust-0B1F3A?logo=rust)
![Docker](https://img.shields.io/badge/runs_on-Docker-0B1F3A?logo=docker&logoColor=white)
![MCP](https://img.shields.io/badge/agents-MCP_%2B_REST-0B1F3A)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/upload-dark.png">
  <img src="docs/screenshots/upload.png" alt="Sharing files in Hatch" width="860">
</picture>

</div>

## Why Hatch

- **Links that behave.** Expiry dates, passwords, view limits, and a link you can name yourself (even while files are still uploading).
- **Upload links.** Ask anyone for files; they don't need an account, and what they send lands in your Received list.
- **Built for agents.** API keys, an MCP endpoint and a plain REST API. Agents upload, share, read files and create upload links. `/llms.txt` and an OpenAPI spec explain the rest to them.
- **Yours, white-label.** One small Rust binary on one port. Your name, logo letters, colour and footer everywhere, including emails and the agent docs.
- **Store files anywhere.** Local disk, S3 and every S3-compatible service (R2, MinIO, B2…), Google Cloud Storage or Azure Blob.
- **Nice to use.** Resumable uploads with live progress, previews for images, PDFs, video and text, light and dark mode, and phone layouts.

## Quick start

```sh
docker compose up -d
```

Open <http://localhost:3210> and create the first account; it becomes the administrator.
Set your public address and branding under **Admin → Settings**, then create an API key under **Agents**.

<details>
<summary>Without Docker</summary>

```sh
cargo build --release
./target/release/hatch serve          # or: hatch create-admin USER EMAIL PASSWORD
```
</details>

Coming from Pingvin Share? `hatch import-pingvin` brings over users, shares and files, and old links keep working ([how](docs/reference.md#moving-from-pingvin-share)).

## Connect an agent

Create a key under **Agents** and give your MCP client (Claude, Cursor, VS Code…) this config:

```json
{
  "mcpServers": {
    "hatch": {
      "type": "http",
      "url": "https://files.example.com/mcp",
      "headers": { "Authorization": "Bearer hk_..." }
    }
  }
}
```

Or skip MCP and use curl:

```sh
curl -H "Authorization: Bearer $KEY" -T report.pdf \
  "https://files.example.com/api/v1/upload/report.pdf?expiration=7d"
```

## A look around

| | |
|---|---|
| <img src="docs/screenshots/share-page.png" alt="Share page"><br><sub>**Share page:** previews and one-click downloads</sub> | <img src="docs/screenshots/shares.png" alt="Shares"><br><sub>**Shares:** sent, received and upload links</sub> |
| <img src="docs/screenshots/agents.png" alt="Agents"><br><sub>**Agents:** API keys and ready-made MCP config</sub> | <img src="docs/screenshots/home.png" alt="Home page"><br><sub>**Home:** drop files and go</sub> |

## Configuration

Every option has a sensible default. Set it in `config.toml` (see [`config.example.toml`](config.example.toml)),
as an environment variable (`APP_` + the key, e.g. `APP_SERVER_PUBLIC_URL`), or in the admin pages.

```sh
APP_SERVER_PUBLIC_URL=https://files.example.com
APP_BRAND_NAME="Acme Files"
APP_STORAGE_BACKEND=s3   # local | s3 | gcs | azure
```

All pages, options, storage providers and API endpoints are in the **[reference](docs/reference.md)**.

## Development

```sh
cargo test            # end-to-end API and MCP tests, in-process
cargo run -- serve    # http://localhost:3210
```

The web app is plain HTML, CSS and JavaScript in [`web/`](web), compiled into the binary.

## License

[MIT](LICENSE). Fonts: IBM Plex, under the [SIL Open Font License](web/fonts/OFL.txt). Icons: [Lucide](https://lucide.dev) (ISC).
