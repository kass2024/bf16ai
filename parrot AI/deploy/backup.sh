#!/usr/bin/env bash
set -Eeuo pipefail
src=/opt/chatai/data/platform.db
dest_dir=/var/backups/chatai
[[ -f "$src" ]]
install -d -m 0700 "$dest_dir"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dest="$dest_dir/chatai-$stamp.db"
umask 077
python3 - "$src" "$dest" <<'PY'
import sqlite3, sys
src, dest = sys.argv[1], sys.argv[2]
with sqlite3.connect(src) as source, sqlite3.connect(dest) as target:
    source.backup(target)
    result = target.execute('PRAGMA integrity_check').fetchone()[0]
    if result != 'ok':
        raise SystemExit('integrity_check failed: ' + str(result))
PY
chmod 0600 "$dest"
find "$dest_dir" -type f -name 'chatai-*.db' -mtime +14 -delete
printf 'Backup written: %s\n' "$dest"
