#!/usr/bin/env bash
set -Eeuo pipefail
dnf -q repoquery --repo epel certbot
dnf install -y gnupg2 certbot
rpm -q nginx certbot gnupg2
certbot --version
sed -i -E 's/^upgrade_type[[:space:]]*=.*/upgrade_type = security/' /etc/dnf/automatic.conf
grep -Eq '^upgrade_type[[:space:]]*=[[:space:]]*security$' /etc/dnf/automatic.conf
systemctl enable --now dnf-automatic-download.timer
systemctl list-timers dnf-automatic-download.timer --no-pager
