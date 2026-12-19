#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
[[ "$(id -u)" == 0 && "$(getenforce)" == Enforcing ]]
[[ "$(dig +short A bf16.tech | sort -u)" == 209.74.72.143 ]]
[[ -z "$(dig +short AAAA bf16.tech)" ]]
[[ ! -f /etc/nginx/conf.d/flashapi-public.conf ]] ||
    cmp -s infrastructure/nginx/preview.conf /etc/nginx/conf.d/flashapi-public.conf
email_args=(--register-unsafely-without-email)
if [[ -n "${CERTBOT_EMAIL:-}" ]]; then
    email_args=(--email "$CERTBOT_EMAIL")
fi
certbot certonly --webroot -w /var/www/flashapi-acme -d bf16.tech \
    --agree-tos --non-interactive --keep-until-expiring "${email_args[@]}"
install -m 0644 infrastructure/nginx/preview.conf /etc/nginx/conf.d/flashapi-public.conf
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
install -m 0755 infrastructure/nginx/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/flashapi-reload-nginx
restorecon -RF /etc/letsencrypt /etc/nginx
nginx -t
systemctl reload nginx
systemctl enable --now certbot-renew.timer
curl --fail --silent --show-error --max-time 10 --resolve bf16.tech:443:127.0.0.1 https://bf16.tech/ >/dev/null
openssl x509 -in /etc/letsencrypt/live/bf16.tech/fullchain.pem -noout -subject -issuer -dates
certbot renew --dry-run --no-random-sleep-on-renew
