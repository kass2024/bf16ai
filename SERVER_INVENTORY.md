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

## Verified after deployment

- Kernel 5.14.0-741.37.2.el9_9.x86_64, enforcing SELinux, active Firewalld and no failed units.
- Docker CE 29.10.2, Compose v5.8.1, Nginx 1.20.1 and Certbot 3.1.0.
- Public TCP 22, 80 and 443 responded. Probes to 2375, 2376, 3000, 5432, 6379, 8008 and 9090 could not connect.
- Certificate expires 2027-03-19. The Certbot renewal dry run succeeded.
- After restarting Docker, the gateway, PostgreSQL and Redis recovered. Approximately 1.38 GiB RAM was available and the root filesystem was 16% used.
- The private proxy served 40 lightweight HTTP requests at four-way concurrency with a 2 ms median and 4 ms p95. The sample covered the homepage and the gateway status endpoint.
