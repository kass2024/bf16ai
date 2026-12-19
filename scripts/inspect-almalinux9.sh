#!/usr/bin/env bash
set -u
probe() {
    printf '\n## %s\n' "$*"
    "$@" 2>&1 || printf '[exit %s]\n' "$?"
}
probe cat /etc/os-release
probe uname -r
probe uname -m
probe hostnamectl
probe lscpu
probe free -h
probe df -h
probe lsblk
probe swapon --show
probe ip -brief addr
probe ip route
probe ss -tulpn
probe getenforce
probe sestatus
probe systemctl --failed
probe systemctl is-active firewalld
probe firewall-cmd --get-active-zones
probe firewall-cmd --list-all
probe command -v docker
probe systemd-detect-virt
probe stat -fc %T /sys/fs/cgroup
probe cat /sys/fs/cgroup/cgroup.controllers
probe findmnt -no SOURCE,FSTYPE,OPTIONS /
probe timedatectl
probe rpm -q nginx docker-ce podman podman-docker containerd containerd.io runc chrony firewalld certbot
probe sshd -T
probe ls -ld /opt/flashapi /swapfile /etc/docker/daemon.json
