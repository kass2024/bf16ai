# AlmaLinux 9 setup

Use the pinned SSH host fingerprint before authenticating. Run scripts/inspect-almalinux9.sh to record the operating system, cgroups, disk, swap, SELinux state, SSH settings and active network zone. Review the host findings before running scripts/setup-almalinux9.sh and scripts/install-host-packages.sh.

The provider image had SELinux disabled. The operator approved one reboot and confirmed console recovery was available. Existing boot configuration was backed up under /var/backups/flashapi-host. The boot repair removed the disabling parameter and a stale hibernation UUID, retained the serial console, and scheduled a full filesystem relabel. After the relabel, scripts/enable-selinux.sh activated and persisted enforcing mode.

Firewalld is enabled with SSH, HTTP and HTTPS in the public zone on eth0. The SSH port is 22. Existing root password access was retained at the operator's request. The automatic approval reviewer rejected creation of an SSH account with unrestricted administrator sudo. The operator chose to keep existing SSH access.

scripts/install-docker.sh installs Docker from its AlmaLinux-specific RPM repository and verifies the vendor signing key. Firewall changes and future reboots require the operator's approval.

References

- [Docker Engine on AlmaLinux](https://docs.docker.com/engine/install/almalinux/)
- [AlmaLinux Nginx and Let's Encrypt guide](https://wiki.almalinux.org/series/nginx/NginxSeriesA04P1.html)
- [Red Hat SELinux state changes](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/epub/using_selinux/enabling_and_disabling_selinux-disabling_selinux_changing-selinux-states-and-modes)
