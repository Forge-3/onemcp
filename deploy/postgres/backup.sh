#!/bin/sh
# Daily logical backup (OMCP-1105): custom-format pg_dump into /backups, keeping BACKUP_RETENTION_DAYS.
# Copy /backups off the server (restic/rclone/S3), see docs/deploy.md.
set -eu
retention="${BACKUP_RETENTION_DAYS:-14}"
interval="${BACKUP_INTERVAL_SECONDS:-86400}"
while true; do
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  tmp="/backups/.onemcp-$ts.dump.partial"
  if pg_dump --format=custom --no-owner --file="$tmp"; then
    mv "$tmp" "/backups/onemcp-$ts.dump"
    echo "backup ok: onemcp-$ts.dump ($(du -h "/backups/onemcp-$ts.dump" | cut -f1))"
  else
    rm -f "$tmp"
    echo "backup FAILED at $ts" >&2
  fi
  find /backups -name 'onemcp-*.dump' -mtime +"$retention" -delete
  sleep "$interval"
done
