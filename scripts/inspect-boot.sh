#!/usr/bin/env bash
set -Eeuo pipefail
findmnt / /boot || findmnt /
lsblk -f
grubby --info=ALL
grub2-editenv list
grep -E '^(GRUB_DEFAULT|GRUB_CMDLINE_LINUX|GRUB_TIMEOUT)' /etc/default/grub
cat /etc/fstab
ls -ld /boot/loader/entries /sys/fs/selinux
ls -lh /boot/vmlinuz-* /boot/initramfs-*
rpm -q gpg certbot || true
dnf repoquery --repo epel certbot
dig +short bf16.tech A
dig +short bf16.tech AAAA
dig +short bf16.tech CAA
systemctl is-enabled dnf-automatic-notifyonly.timer
