#!/bin/sh
# In the container "backup": one backup with "now", or else one every day. Keeps the newest 14.
set -eu
umask 077

backup() {
  file="/backups/$(date -u +%Y%m%dT%H%M%SZ).dump"
  pg_dump --format=custom --file="$file.part"
  pg_restore --list "$file.part" >/dev/null
  mv "$file.part" "$file"
  ls -1 /backups/*.dump | sort -r | tail -n +15 | xargs -r rm --
  echo "Backup: $file"
}

if [ "${1:-}" = now ]; then
  backup
  exit
fi
while sleep 86400; do
  (backup) || echo "The backup failed." >&2
done
