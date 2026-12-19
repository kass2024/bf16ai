# FlashAPI deployment

The dedicated code checkout lives at /opt/flashapi. Run scripts/deploy.sh there to validate Compose, pull pinned images, start the core gateway, apply migrations, provision the operations database role, and start the operations container and loopback ingress. The script creates the root-owned .env on a fresh host. Existing secrets and named volumes persist on repeat deployments.

Use scripts/configure-nginx.sh to install the static site, ACME webroot and private application proxy. DNS for bf16.tech already resolves to the VPS. scripts/enable-preview-https.sh uses Certbot with HTTP-01 and installs the public setup page. The Nginx configuration in infrastructure/nginx/public-app.conf requires a reviewed commercial-launch change. Before enabling it, set secure session cookies, the exact HTTPS origin, verified proxy trust and registration requirements, and follow the [production launch runbook](PRODUCTION_RUNBOOK.md).

The Nginx configuration mounts the unified sign-in page at `/login` and `/register` by proxying to the operations service `/flashapi/login`. The public preview vhost also proxies the customer and operations console under `/flashapi/`, the gateway account endpoints under `/api/user/`, and the email verification and password reset endpoints `/api/verification` and `/api/reset_password`, so the full sign-up flow works over HTTPS. The reviewed commercial `public-app.conf` still keeps the operations console and restricted provider, finance, commercial and settlement routes private behind the tunnel.

Visit the private console through an SSH tunnel. If SSH prompts for the server identity, compare the ED25519 fingerprint with SHA256:oMQyweE/Lk/BPzV2usjyNtmI2XVO+YAe4xiAgGY9Lcs, which the operator confirmed.

```shell
ssh -L 8008:127.0.0.1:8008 root@bf16.tech
```

Open http://localhost:8008/admin for provider and payment operations, http://localhost:8008/login for native gateway access, or http://localhost:8008/flashapi/wallet for the private customer wallet. Use the application administrator account from the root-only bootstrap file for administrator tasks. The SSH tunnel encrypts transit. The public service will require HTTPS cookies and a separate launch review.

Run scripts/healthcheck.sh after routine changes. Gateway updates must use a tested registry digest and a database backup. scripts/update.sh records the previous image and snapshot. scripts/rollback.sh requires confirmation of schema compatibility before switching to the previous image.
