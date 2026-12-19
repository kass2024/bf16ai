#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$(id -u)" == 0 ]]
[[ ! -e /.autorelabel ]]
[[ "$(getenforce)" != Disabled ]]
grep -Fx SELINUXTYPE=targeted /etc/selinux/config
setenforce 1
[[ "$(getenforce)" == Enforcing ]]
sed -i -E 's/^SELINUX=.*/SELINUX=enforcing/' /etc/selinux/config
sestatus
firewall-cmd --get-active-zones
firewall-cmd --zone=public --list-all
uname -r
uptime
systemctl --failed --no-pager
