#!/usr/bin/env bash
set -Eeuo pipefail
. /etc/os-release
[[ "$ID" == almalinux && "$VERSION_ID" == 9.* ]]
[[ "$(id -u)" == 0 ]]
dnf upgrade --refresh -y
dnf install -y curl wget git nano vim unzip tar gzip openssl ca-certificates dnf-plugins-core firewalld policycoreutils-python-utils selinux-policy-targeted chrony nginx bind-utils dnf-automatic grubby
timedatectl set-timezone Africa/Nairobi
systemctl enable --now chronyd
if ! swapon --noheadings --show=NAME | grep -q .; then
    if [[ ! -e /swapfile ]]; then
        [[ "$(df -Pm / | awk 'NR == 2 {print $4}')" -ge 4096 ]]
        umask 077
        if [[ "$(findmnt -n -o FSTYPE /)" == ext4 ]]; then
            fallocate -l 2G /swapfile
        else
            dd if=/dev/zero of=/swapfile bs=1M count=2048 conv=fsync status=progress
        fi
        chmod 0600 /swapfile
        mkswap /swapfile
    fi
    [[ -f /swapfile && ! -L /swapfile ]]
    [[ "$(stat -c '%u:%a' /swapfile)" == 0:600 ]]
    [[ "$(blkid -p -o value -s TYPE /swapfile)" == swap ]]
    swapon /swapfile
fi
if swapon --noheadings --show=NAME | grep -Fxq /swapfile &&
   ! findmnt --fstab --types swap --source /swapfile >/dev/null; then
    printf '/swapfile none swap defaults 0 0\n' >> /etc/fstab
fi
printf 'vm.swappiness = 10\n' > /etc/sysctl.d/90-flashapi-swappiness.conf
sysctl -p /etc/sysctl.d/90-flashapi-swappiness.conf
timedatectl
chronyc tracking
free -h
swapon --show
printf '\nSELinux boot parameters and persisted policy\n'
cat /proc/cmdline
grubby --default-kernel
grubby --info=DEFAULT | sed -n '/^kernel=/p; /^args=/p'
grep -E '^(SELINUX|SELINUXTYPE)=' /etc/selinux/config
getenforce
printf '\nFirewall zones and connection policy\n'
firewall-offline-cmd --check-config
firewall-offline-cmd --get-default-zone
firewall-offline-cmd --list-all-zones
nmcli -t -f NAME,DEVICE connection show --active
nmcli -g connection.zone connection show "$(nmcli -g GENERAL.CONNECTION device show eth0)"
printf '\nDNF reboot advisory\n'
dnf needs-restarting -r || test "$?" = 1
