# FlashAPI workspace instructions

- Treat bf16.tech and /opt/flashapi as the FlashAPI deployment. Verify source, services and behavior there after changes.
- Maintain the AlmaLinux 9 stack using DNF, systemd, Firewalld, enforcing SELinux and Docker Compose. Verify the proxy, listeners and container health after modifying infrastructure.
- Follow [REQUIREMENTS.md](REQUIREMENTS.md). Commercial clarification is independent of private development and technical connectivity. Obtain approval before any billable upstream request or real payment.
- Reuse New API for authentication, model channels and user keys. Check behavior against the pinned release before using management endpoints or making billing assumptions.
- Keep gateway, PostgreSQL and Redis ports private. Keep credentials, SSH keys, customer data, payment records, database dumps and logs out of Git and the web root.
- Version schema changes under infrastructure/database. Preserve paired source and rollback evidence. Validate backup restoration in a scratch database before any live recovery.
- Obtain the operator's approval before reboot, destructive work, potentially disruptive firewall edits, DNS changes, real financial transactions and commercial launch.
- Update PROGRESS.md with verified outcomes and remaining blockers after a completed phase.
