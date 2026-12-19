# Backup and restore

scripts/backup.sh writes compressed PostgreSQL dumps with checksums under /var/backups/flashapi/postgres. Mode 0700 protects the directory. The daily timer runs the backup and verifies it using scripts/restore.sh --verify. This checks the checksum, restores into a scratch database, queries restored tables and users, and drops the scratch database. Local retention is 14 days. The scheduled job leaves evidence in the system journal.

The database archive does not contain the Compose secrets, TLS files, or administrator bootstrap file. Use the operator's approved encrypted storage for off-host recovery copies. A production data restore requires explicit approval, a maintenance window, a fresh backup of the existing data, and verification before switching traffic to restored data.

Preserve the operations encryption key with the protected environment backup. It is required to decrypt provider credentials after restoring PostgreSQL. Reapply the operations database role and grants through the deployment script after provisioning a replacement host.
