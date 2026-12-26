# Deploying Bf16Tech Chat (chatai.bf16.tech)

The app runs as the `chatai` Docker Compose project on the same AlmaLinux 9 VPS as Bf16Tech. Code and SQLite data live under `/opt/chatai`, and the Node process listens only on the loopback port `127.0.0.1:3100`. Nginx terminates TLS for `chatai.bf16.tech` and proxies to that private port.

## Server layout

- `/opt/chatai/app` — reviewed application source (read-only inside the container)
- `/opt/chatai/data` — SQLite database and WAL files, mounted at `/data`, owned by uid/gid `1000:1000`
- `/opt/chatai/.env` — root-owned runtime configuration
- `/opt/chatai/compose.yaml` — Compose definition (`parrot AI/deploy/compose.yaml`)
- `/etc/nginx/conf.d/flashapi-chatai.conf` — public HTTPS vhost (`parrot AI/deploy/nginx-chatai.conf`)
- `/var/backups/flashapi-host/chatai-*` — configuration backups taken before changes

## Runtime environment

```dotenv
CONFIG_ENCRYPTION_KEY=<64 hex characters generated with openssl rand -hex 32>
PORT=3000
HOST=0.0.0.0
PUBLIC_URL=https://chatai.bf16.tech
TRUST_PROXY=1
# Optional legacy/fallback settings; the admin Providers view stores keys encrypted in SQLite and takes precedence.
DEEPSEEK_API_KEY=
DEEPSEEK_BASE_URL=https://api.deepseek.com
BF16_API_KEY=
BF16_BASE_URL=https://api.bf16.ai/v1
DB_FILE=/data/platform.db
```

Provider keys are managed from the admin **Providers** view and stored encrypted at rest in the SQLite settings table (AES-256-GCM with `CONFIG_ENCRYPTION_KEY`). Saved database keys take precedence over the optional `DEEPSEEK_API_KEY` / `BF16_API_KEY` environment fallback. The same upstream keys were also copied from the main Bf16Tech operations database into the root-only host file `/root/.chatai-provider-keys` (mode `0600`) for recovery. Never commit `.env`, the key file or database backups.

## Deploy steps

1. Back up `/opt/chatai` (if present), Nginx configuration and the SQLite database.
2. Copy the reviewed source into `/opt/chatai/app` (including `Dockerfile`), copy `deploy/compose.yaml` to `/opt/chatai/compose.yaml`, create `/opt/chatai/data` owned by `1000:1000`, and write `/opt/chatai/.env` as root with mode `0600`.
3. Install the port-80 ACME block for `chatai.bf16.tech`, run `nginx -t && systemctl reload nginx`, then obtain the certificate with Certbot webroot `/var/www/flashapi-acme`.
4. Install the full HTTPS vhost, run `nginx -t && systemctl reload nginx`.
5. Start the stack with `cd /opt/chatai && docker compose up -d --build --wait`.
6. Create the first account through `http://127.0.0.1:3100/api/signup` (the first account becomes administrator), then configure the brand, settings and upstream DeepSeek / bf16.ai keys in the admin console **Providers** view. The view shows the saved keys behind eye toggles, checks account balances and lists the configured routes and resale costs.
7. Verify `https://chatai.bf16.tech/`, `/api/config`, `/admin`, static fonts, certificate validity, container health, SELinux enforcing, Firewalld active and the existing `bf16.tech` services.

## Backups

`deploy/backup.sh` uses SQLite's online backup API to copy `/opt/chatai/data/platform.db` to `/var/backups/chatai/chatai-<UTC>.db`, verifies `PRAGMA integrity_check`, keeps 14 days of copies and stores them mode `0600`. Install it as `/opt/chatai/backup.sh` with `deploy/chatai-backup.service` and `deploy/chatai-backup.timer` in `/etc/systemd/system/`, then run:

```shell
systemctl daemon-reload
systemctl enable --now chatai-backup.timer
systemctl start chatai-backup.service
```

The database holds accounts, chats, API keys, encrypted provider credentials and payment records and must stay out of Git and the web root. Back up `CONFIG_ENCRYPTION_KEY` from the root-only `.env` separately: database backups cannot decrypt saved provider keys without it.
