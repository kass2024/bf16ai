# FlashAPI VPS inventory

Read-only SSH inspection on 2026-12-19 after confirmation of the ED25519 host fingerprint.

| Item | Initial observation |
| --- | --- |
| Host | server1.bf16.tech, 209.74.72.143 on eth0 |
| Operating system | AlmaLinux 9.9, booted kernel 5.14.0-611.47.1.el9_7.x86_64 |
| Virtualization | KVM full VM, cgroup v2 with CPU, memory, I/O and PID controllers |
| CPU and RAM | 2 x86_64 vCPUs, 1.9 GiB visible, 1.6 GiB initially available |
| Storage | 40 GiB disk, ext4 root, approximately 36 GiB free at inspection |
| Initial swap | None |
| Network | IPv4 default route on eth0, link-local IPv6 only, no published AAAA at inspection |
| Initial listeners | SSH on TCP 22 and loopback Chrony on UDP 323 |
| Initial firewall | Firewalld installed and inactive. Offline default zone public with the ssh service allowed. |
| Initial SELinux | Disabled in /etc/selinux/config. Installed default kernel entry also contained selinux=0. |
| Initial packages | Chrony and Firewalld installed. Docker, Nginx, Podman and Certbot absent. |
| Systemd | Zero failed units at inspection |
| SSH | Public-key and root password authentication initially enabled on port 22 |

The setup script installed the required utilities, set Africa/Nairobi, verified Chrony synchronization and activated a persisted 2 GiB swap file with swappiness 10. DNF reported a reboot advisory for libraries and the kernel already updated since the previous boot.
