# FlashAPI production launch runbook

This runbook applies to the existing AlmaLinux 9 VPS at `bf16.tech` and the checkout at `/opt/flashapi`. The deployment serves an informational HTTPS product site. New API, the customer wallet, PostgreSQL, Redis, and the administrator console are private in testing mode. The open release gates are recorded in the [production audit](PRODUCTION_AUDIT.md).

## 1. Decide whether the release is ready

| Owner | Required evidence before a paid launch |
| --- | --- |
| Business operator | Approved terms, privacy and refund policies, a published support contact, commercial permission for the selected AI provider, and an explicit launch approval. |
| Application operator | Verification and reset email delivered, an approved model available, correct access and quota enforcement, verified streaming, and a decision on running the pinned New API release candidate. |
| Payments and finance | The completed wallet integration passes Stripe test-mode checkout, signed webhook verification, reconciliation, duplicate handling, and refund tests. An explicitly approved live test verifies collection, wallet credit, usage deduction, and the financial records. |
| VPS operator | Healthy and recoverable stack, a current backup restored into a scratch database, secure browser sessions at the production origin, and a rehearsal of the Nginx rollback. |

The wallet has simulated settlement and Stripe Checkout card payments with signed webhook capture and reconciliation. The local simulator has no cash value. A controlled Stripe test-mode checkout, the approved live card transaction, and actual refund and reconciliation still require verification before taking live payments. Metrics from the staging HTTP smoke test cover the website and status endpoint. Measure inference separately under approved load. [Stripe Checkout](https://docs.stripe.com/payments/checkout) · [New API releases](https://github.com/QuantumNous/new-api/releases).

## 2. Open the private console and establish a recovery point

Start a local SSH tunnel from your workstation. Use the operator's authorized SSH account. The current baseline uses `root`.

```bash
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:8008:127.0.0.1:8008 root@bf16.tech
```

Open `http://localhost:8008/login`. Sign in as `flashadmin` or the authorized replacement administrator. For first sign-in, retrieve the bootstrap credential from `/root/.flashapi-admin.json` in a private VPS shell, then rotate it in New API and verify a fresh login. Configure application MFA and store recovery codes securely. Remove the bootstrap file after the replacement works. Rotate the exposed SSH password through the provider console. If moving to key-only SSH, verify the key and administrator access in a second session, with the provider recovery console available, before adjusting SSH authentication. See [Deployment](DEPLOYMENT.md) and [Security](SECURITY.md).

Run these checks in a separate VPS shell before changes. The restore command uses a scratch database.

```bash
cd /opt/flashapi
git status --short
git rev-parse HEAD
getenforce
firewall-cmd --get-active-zones
docker compose ps
sudo nginx -t
sudo ./scripts/healthcheck.sh
backup_path=$(sudo ./scripts/backup.sh)
printf 'Release snapshot: %s\n' "$backup_path"
sudo ./scripts/restore.sh --verify "$backup_path"
sudo systemctl is-active flashapi-backup.timer
sudo certbot renew --dry-run --no-random-sleep-on-renew
```

Work from the approved clean commit. Save the backup pathname, checksum, and restore result with the release record. Confirm an encrypted off-host copy and a separate recovery copy of the Compose secrets. Preserve the existing certificate, ACME location on port 80, database volumes, and loopback gateway binding. [Backup and restore](BACKUP_RESTORE.md) · [Let's Encrypt HTTP-01](https://letsencrypt.org/docs/challenge-types/) · [Docker firewall guidance](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

## 3. Configure email, model access, and retail pricing

1. In New API, open **Admin → System Settings → Operations → Email and Notifications**. Enter the verified sender and SMTP or Resend settings. Test with an operator-controlled mailbox. Under **Authentication → Basic Authentication**, require email verification. Keep registration closed except during a controlled signup test. Test verification, password reset, and inability to register without verification. [Operations settings](https://docs.newapi.pro/en/docs/guide/feature-guide/system-settings/settings-operations) · [Authentication settings](https://docs.newapi.pro/en/docs/guide/feature-guide/system-settings/settings-auth).
2. In **Admin → Channels**, configure the approved AI provider and store its key in New API. For the direct DeepSeek API, the published OpenAI-compatible base URL is `https://api.deepseek.com` and the model ID is `deepseek-flash`. Confirm the upstream contract, account limits, and pricing. Limit the model to the pilot group and run a short channel test only after approval for any billable requests. Publish the model in the marketplace once permissions and pricing pass. [Channel management](https://docs.newapi.pro/en/docs/guide/feature-guide/admin/channel) · [DeepSeek models and pricing](https://api-docs.deepseek.com/quick_start/pricing/) · [DeepSeek Open Platform terms](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html).
3. In **Billing and Payments**, record the approved retail rules, quota conversion, USD pricing, effective date, and default user group. Preserve the price used per transaction. Keep default signup credit at zero unless approved. Compare input, cache-hit, cache-miss, and output token charges with the configured price. Set an upstream spend limit or alert and verify how to disable a channel quickly. [New API billing settings](https://docs.newapi.pro/en/docs/guide/feature-guide/system-settings/settings-billing).

## 4. Finish and test payments before enabling customer deposits

1. Complete the authenticated payment workflow and connect it to the wallet ledger. Verify each payment against the provider and the original order. Match the account, amount, and unique receipt before crediting. Make settlement and wallet issuance recoverable and idempotent. Include an audited refund workflow and report customer deposits separately from earned usage revenue.
2. Use Stripe test mode with its own test keys and webhook signing secret. Cover successful and asynchronous payment completion, abandoned or expired checkout, invalid signatures, duplicate webhook delivery, retry after a temporary failure, concurrent wallet settlement, and refunds. Confirm each accepted payment changes the intended wallet once. The [payment integration notes](PAYMENT_INTEGRATION.md) explain the checkout flow, webhook verification and receipt schema.
3. After the sandbox passes and the operator authorizes an actual transaction, run a controlled live payment and reconciliation. Verify the merchant statement, wallet credit, first model request, token deduction, receipts, and refund behavior. Check that a zero-balance account cannot send a paid request even when requests arrive concurrently. Archive the evidence without customer personal data or secrets.

## 5. Rehearse the production HTTPS origin with operator-only access

Provision the commercial stack as the separate Compose project `flashapi-live` with fresh named volumes and independently generated secrets. Set `COMPOSE_PROJECT_NAME=flashapi-live`, `FLASHAPI_MODE=commercial` and `OPS_COMMERCIAL_INSTANCE=true` in its protected environment file. Keep live payment activation off until approved. The testing and commercial stacks use the same loopback ports on this VPS, so plan a controlled stop of the testing services without deleting their volumes. Configure the new gateway administrator through the private proxy before enforcing production cookie settings. The provisioning script rejects a commercial database containing test wallets, fixtures or usage, and the operations console rejects activation on the testing database.

On the new host profile, verify SMTP delivery through an approved route. The native gateway has no direct internet egress in this deployment, so SMTP requires a separately configured relay. Verify the provider commercial authorization, separately authorize the limited spend window, and publish the model through the operations console.

Publish the approved business policies, pricing, support contact, and service status before the production switch. Install or update static assets using the existing deployment procedure. Keep registration and payments closed until the pilot calls for a supervised test.

1. Make root-only copies of `/opt/flashapi/.env` and the active preview vhost `/etc/nginx/conf.d/flashapi-public.conf` in a new directory under `/var/backups/flashapi-host`. Save the directory pathname. Keep `.env` out of Git and avoid printing it to shared logs.
2. Copy [public-app.conf](infrastructure/nginx/public-app.conf) to a candidate under that backup directory. In its `server_name bf16.tech` block, add `allow 127.0.0.1;`, one `allow` rule per approved pilot source IP, and `deny all;` in that order. Keep the setup endpoint blocked. Use IPs seen by the VPS and test a connection from outside the allowlist. Keep the port 80 ACME vhost in place. [Nginx address restrictions](https://nginx.org/en/docs/http/ngx_http_access_module.html).
3. Set `SESSION_COOKIE_SECURE=true` and `SESSION_COOKIE_TRUSTED_URL=https://bf16.tech` in the protected Compose `.env`. Set `TRUSTED_PROXIES` to the exact verified Nginx peer IP as seen by New API through the loopback Docker port mapping. Compare gateway client-IP behavior with requests from known source addresses in the pilot. Review it after network recreation. Avoid trusting the entire private address range. The current Nginx config replaces forwarding headers with values derived from its connection. [New API environment settings](https://docs.newapi.pro/en/docs/installation/config-maintenance/environment-variables) · [Pinned release cookie and proxy settings](https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.53/.env.example).
4. From `/opt/flashapi`, apply the environment change to the gateway only.

```bash
docker compose config --quiet
docker compose up -d --no-deps --wait --wait-timeout 180 gateway
```

Load the operator-only vhost using the command below as root on the VPS. The command saves the current configuration, checks the candidate, and restores the previous file if validation or reload fails. Replace the candidate pathname with the actual absolute file path. Keep the first known-good preview copy from step 1 for rollback.

```bash
apply_flashapi_vhost() (
    set -eu
    candidate=$1
    live_conf=/etc/nginx/conf.d/flashapi-public.conf
    install -d -m 0700 /var/backups/flashapi-host
    prior=$(mktemp /var/backups/flashapi-host/public-vhost.XXXXXX)
    cp -- "$live_conf" "$prior"
    install -m 0644 -- "$candidate" "$live_conf"
    restorecon "$live_conf"
    if nginx -t && systemctl reload nginx; then
        printf 'Previous vhost saved in %s\n' "$prior"
    else
        install -m 0644 -- "$prior" "$live_conf"
        restorecon "$live_conf"
        nginx -t && systemctl reload nginx
        exit 1
    fi
)
apply_flashapi_vhost /absolute/path/to/operator-only.conf
```

In a clean browser at `https://bf16.tech`, verify operator login, secure cookies, session refresh, logout, administrative permissions, and a supervised customer signup. Check that the pilot addresses work and that an unlisted address cannot open the login or API. Verify authenticated model discovery, a normal completion, a streamed completion, two independent users' data isolation, and rejection of revoked or unfunded keys. Confirm correct usage and billing for the controlled pilot account. After switching to secure cookies, use the HTTPS pilot for browser authentication.

## 6. Make the approved public cutover

After the release gates pass and the operator approves public launch, prepare the same verified vhost without the temporary pilot address rules. Use `apply_flashapi_vhost` with that reviewed candidate. Verify HTTPS, the login page, the unavailable setup endpoint, and the blocked anonymous relay from outside the VPS. Unauthenticated responses to `/v1/models` must reject the request. Check that the public surface is still limited to SSH and the web ports.

Open commercial access from the private operations console with the recorded release approval. Enable the production payment method only after its separate approved live-flow check and explicit administrator confirmation. The public Nginx vhost uses the operations gate to enforce customer access. Re-run the approved customer journey from an external connection and check payment and application logs. Watch resource use, upstream spend, relay failures, backup results, and provider settlement during the initial launch window.

```bash
curl -fsSI http://bf16.tech/
curl -fsS -o /dev/null -w '%{http_code}\n' https://bf16.tech/login
curl -sS -o /dev/null -w '%{http_code}\n' https://bf16.tech/api/setup
curl -sS -o /dev/null -w '%{http_code}\n' https://bf16.tech/v1/models
sudo /opt/flashapi/scripts/healthcheck.sh
sudo journalctl -u nginx -u flashapi-health.service -u flashapi-backup.service -n 40 --no-pager
```

Expected results are an HTTP-to-HTTPS redirect, a working login page, HTTP 404 at `/api/setup`, and an authentication error for the anonymous model request. Confirm the results through the externally served hostname before announcing availability.

## 7. Roll back if an acceptance check fails

Pause new orders and settlement, then disable signup if the console is available. Preserve payment-provider events and reconcile pending orders before resuming settlement. Reapply the saved preview vhost from step 5 with `apply_flashapi_vhost`, then verify the public product site loads and customer routes are closed.

If gateway configuration caused the issue, put back the protected pre-cutover `.env` with its original mode and recreate the gateway after restoring the preview. If the gateway image changed, use the checked rollback method in [Deployment](DEPLOYMENT.md) only after confirming database schema compatibility. Preserve the current database and taken payments. A database restore requires a separate recovery decision because it affects records written after the snapshot. [Backup and restore](BACKUP_RESTORE.md).
