# Hatch — file sharing for people and AI agents

A self-hosted file sharing platform (think WeTransfer you run yourself) built so that
**AI agents can use it as easily as people do**. One container serves, on one port:

- the **web app** — upload, share pages, upload links, your shares, API keys, and admin pages,
- the **REST API** (`/api/v1`) and an **MCP endpoint** (`/mcp`) for agents,
- agent docs at `/llms.txt`, `/docs` and `/api/v1/openapi.json`.

Files live on local disk, Amazon S3 or any S3-compatible service, Google Cloud Storage or Azure Blob.
"Hatch" is only the default name: everything people and agents see can be renamed (see *White-label*).

## Quick start

```sh
docker compose up -d
```

1. Open <http://localhost:3210>.
2. Create the first account — it becomes the administrator.
3. You land on **Admin → Settings & branding**: set the public address (your domain), the name,
   colour and limits. Changes are live as soon as you save.
4. Go to **Agents**, create a key and paste the MCP config it shows into your agent.

Files in S3-compatible storage instead (runs SeaweedFS, an open-source S3 server, next to the app):
`docker compose -f docker-compose.s3.yml up -d`. Change the example secret (it appears
twice in `docker-compose.s3.yml`) before using it for real.

Without Docker: `cargo build --release`, then `./target/release/hatch` (same as `hatch serve`).
Other commands: `hatch create-admin USER EMAIL PASSWORD`, `hatch config-example`, `hatch help`.

## What's in the web app

| Page | For | What it does |
|---|---|---|
| Home | visitors | open a share link you were given, sign in |
| Upload | everyone signed in (or anyone, if anonymous shares are on) | files upload as soon as you add them; title, message, expiry, password, view limit, email recipients, custom link; the link shows up front |
| Share page `/s/<id>` | recipients | who sent it, previews (images, PDF, video, audio, text), download one or all |
| Upload-link page `/u/<token>` | anyone with the link | send files to the link's owner, with your name and a note |
| Shares → Sent | users | search, filter, sort; edit details, add or remove files, copy link, delete |
| Shares → Received | users | files people sent through your upload links, with sender, note and a "new" marker |
| Shares → Upload links | users | links others use to send you files (uses, size, lifetime, simple page, email notice) |
| Agents | users | API keys (read & write / read only / admin, optional expiry; shown once with a ready-made MCP config), connection guide |
| Profile | users | name, email, password (account menu, top right) |
| For AI agents `/docs` | visitors | MCP and curl set-up, the full agent guide |
| Admin → Overview | admins | shares, files, storage used, users, storage backend, version |
| Admin → Users | admins | add (with a generated password), make/remove admin, set password, delete |
| Admin → All shares | admins | every share including expired/unfinished, open, copy, delete |
| Admin → Settings & branding | admins | every option, grouped; live brand preview; send a test email |

Everything works on phone-width screens (the menu folds into a ☰ button).

## Configuration

Every option has a default; set it in `config.toml` (see `config.example.toml`) or as an environment
variable: the key in capitals with `APP_` in front, dots as underscores. Options marked *(web)* can
also be changed by an admin in **Admin → Settings & branding**; those are stored in the database and
win over the file and environment. Storage and listen options are start-up only.

| Option | Environment | Default |
|---|---|---|
| `server.public_url` | `APP_SERVER_PUBLIC_URL` | `http://localhost:<port>` — set this to your real address |
| `server.bind` | `APP_SERVER_BIND` | `0.0.0.0:3210` |
| `server.data_dir` | `APP_SERVER_DATA_DIR` | `./data` (`/data` in the Docker image) |
| `shares.max_size` | `APP_SHARES_MAX_SIZE` | `1000000000` (1 GB; `5GB` style also works) |
| `shares.allow_registration` | `APP_SHARES_ALLOW_REGISTRATION` | `true` |
| `shares.allow_anonymous` | `APP_SHARES_ALLOW_ANONYMOUS` | `false` |
| `shares.max_expiration` | `APP_SHARES_MAX_EXPIRATION` | `0` (no limit) |

Behind a reverse proxy, allow large request bodies (nginx: `client_max_body_size 0;`) or keep
`shares.chunk_size` below the proxy's limit — the web app uploads in chunks. The server stops
cleanly on Ctrl+C or a container stop.

## White-label

Set these in **Admin → Settings & branding** (with a live preview), the config file or the
environment; every web page, email, the MCP server name and the agent docs follow:

```sh
APP_BRAND_NAME="Acme Files"
APP_BRAND_TAGLINE="Secure file drops for Acme and its agents"
APP_BRAND_LOGO_TEXT="AF"        # letters in the logo badge
APP_BRAND_ACCENT="#0EA5E9"      # buttons and highlights
APP_BRAND_FOOTER="© Acme Inc."
APP_BRAND_SUPPORT_URL="https://acme.example/legal"
```

To rename the program itself, change `name` under `[package]` and `[[bin]]` in `Cargo.toml` and the
image name in the compose files.

## Storage

| Where | Settings |
|---|---|
| Local disk (default) | `APP_STORAGE_BACKEND=local`, optional `APP_STORAGE_LOCAL_PATH=/srv/files` |
| Amazon S3 | `APP_STORAGE_BACKEND=s3`, `APP_STORAGE_BUCKET`, `APP_STORAGE_REGION`, `APP_STORAGE_ACCESS_KEY`, `APP_STORAGE_SECRET_KEY` (or the usual `AWS_*` variables / instance roles) |
| MinIO, SeaweedFS, Garage, RustFS, Ceph | as S3 plus `APP_STORAGE_ENDPOINT=http://minio:9000`, `APP_STORAGE_PATH_STYLE=true`, `APP_STORAGE_ALLOW_HTTP=true` for plain HTTP |
| Cloudflare R2 | as S3 with `APP_STORAGE_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `APP_STORAGE_REGION=auto` |
| Backblaze B2 | as S3 with `APP_STORAGE_ENDPOINT=https://s3.<region>.backblazeb2.com` |
| Wasabi / DigitalOcean Spaces | as S3 with the provider's endpoint and region |
| Google Cloud Storage | `APP_STORAGE_BACKEND=gcs`, `APP_STORAGE_BUCKET`, `APP_STORAGE_GCS_SERVICE_ACCOUNT=/path/key.json` |
| Azure Blob Storage | `APP_STORAGE_BACKEND=azure`, `APP_STORAGE_BUCKET=<container>`, `APP_STORAGE_AZURE_ACCOUNT`, `APP_STORAGE_AZURE_KEY` |

`APP_STORAGE_PREFIX=some/folder` keeps files under a folder inside the bucket. The server checks
the storage at start-up and logs a clear error if it can't write.

## For AI agents

1. Sign in, open **API keys**, create a key (copy it — it's shown once).
2. Give the agent the MCP config shown there:

```json
{ "mcpServers": { "hatch": { "type": "http", "url": "https://files.example.com/mcp",
  "headers": { "Authorization": "Bearer hk_..." } } } }
```

MCP tools: `server_info`, `create_share`, `add_file`, `complete_share`, `list_shares`, `get_share`,
`read_file`, `update_share`, `delete_share`, `create_upload_link`, `list_upload_links`.

Plain HTTP works too:

```sh
# upload a file, get a link
curl -H "Authorization: Bearer $KEY" -T report.pdf "https://files.example.com/api/v1/upload/report.pdf?expiration=7d"
# several files
curl -H "Authorization: Bearer $KEY" -F file=@a.png -F file=@b.png https://files.example.com/api/v1/upload
# a share with inline text files and metadata
curl -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"name":"Notes","metadata":{"task":"T-42"},"files":[{"name":"notes.md","content":"# Hi"}]}' \
  https://files.example.com/api/v1/shares
# read a file as text, in slices
curl -H "Authorization: Bearer $KEY" "https://files.example.com/api/v1/shares/<id>/files/notes.md/text?offset=0&limit=50000"
```

Agents can discover everything at `/llms.txt` and `/api/v1/openapi.json`.

## API at a glance

All under `/api/v1`, JSON in and out, errors as `{"error": "<code>", "message": "..."}`.
Auth: `Authorization: Bearer <session token or API key>`. Anonymous shares return an
`owner_key`; send it as `X-Owner-Key` to add files, complete or delete them.

`GET /info` · `POST /auth/setup|register|login|logout` · `GET|PATCH|DELETE /me` · `POST /me/password` ·
`GET|POST /me/keys` · `DELETE /me/keys/{id}` · `GET|POST /shares` · `GET /shares/all` ·
`GET|PATCH|DELETE /shares/{id}` · `POST /shares/{id}/token` · `POST|DELETE /shares/{id}/complete` ·
`PUT|POST /shares/{id}/files` · `GET|DELETE /shares/{id}/files/{file}` · `GET /shares/{id}/files/{file}/text` ·
`GET /shares/{id}/zip` · `POST|PUT /upload[/{name}]` · `GET|POST /reverse-shares` ·
`GET|DELETE /reverse-shares/{token-or-id}` · `GET|POST /admin/users` · `PATCH|DELETE /admin/users/{id}` ·
`GET|PATCH /admin/settings` · `GET /admin/stats` · `POST /admin/test-email`

## Not in this version

Single sign-on (OIDC/LDAP), two-factor codes and interface translations.
