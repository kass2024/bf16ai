# FlashAPI security

SSH on port 22 and web ports 80/443 are the public entry points. The setup website serves a single static page, and admin, API, and payment routes remain private. Public customer sessions must use secure cookies and an explicit trusted HTTPS origin before launch.

The operating system uses enforcing SELinux and active Firewalld. Docker uses SELinux policy, private service networks and capped local logs. The gateway uses a read-only root filesystem and named write volumes. Nginx access logs omit query strings and authorization headers.

The operator asked to retain current SSH access. Rotate the disclosed root password through the provider console. For a future key-only migration, verify an operator-controlled key and administrator access in a second session before changing sshd policy. Keep the recovery console available.

Store the Compose environment file with mode 0600 and keep TLS private keys in the Certbot directory. The application root credential lives in /root/.flashapi-admin.json with mode 0600. Retrieve it only in a private SSH session, change it from the console, and remove the bootstrap file after verifying the new login. Enable application MFA before exposing administrator access.
