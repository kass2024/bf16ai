#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
[[ "$(id -u)" == 0 && "$(getenforce)" == Enforcing ]]
systemctl is-active --quiet firewalld
firewall-cmd --zone=public --query-service=http
firewall-cmd --zone=public --query-service=https

backup=/var/backups/flashapi-host
install -d -m 0700 "$backup"
cp -an /etc/nginx/nginx.conf "$backup/nginx.conf.vendor"
install -d -m 0755 /var/www/flashapi/flash-assets /var/www/flashapi-acme/.well-known/acme-challenge /etc/nginx/flashapi
install -m 0644 frontend/*.html /var/www/flashapi/
install -m 0644 frontend/favicon.svg /var/www/flashapi/
find frontend/flash-assets -maxdepth 1 -type f -exec install -m 0644 {} /var/www/flashapi/flash-assets/ \;
for asset_dir in frontend/flash-assets/*/; do
    [[ -d "$asset_dir" ]] || continue
    name=$(basename "$asset_dir")
    install -d -m 0755 "/var/www/flashapi/flash-assets/$name"
    install -m 0644 "$asset_dir"* "/var/www/flashapi/flash-assets/$name/"
done
install -m 0644 infrastructure/nginx/nginx.conf /etc/nginx/nginx.conf
find /etc/nginx/flashapi -maxdepth 1 -type f -name '*-callback.conf' -delete
install -m 0644 infrastructure/nginx/{security,application,operations-private}.conf /etc/nginx/flashapi/
install -m 0644 infrastructure/nginx/acme.conf /etc/nginx/conf.d/flashapi-acme.conf
install -m 0644 infrastructure/nginx/private.conf /etc/nginx/conf.d/flashapi-private.conf
restorecon -RF /etc/nginx /var/www/flashapi /var/www/flashapi-acme

# Host Nginx must relay to the container gateway published only on 127.0.0.1:3000.
# This documented SELinux boolean authorizes outbound TCP from the httpd_t domain.
setsebool -P httpd_can_network_connect 1
nginx -t
systemctl enable --now nginx
systemctl reload nginx
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:8008/ >/dev/null
