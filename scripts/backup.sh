#!/usr/bin/env bash
# Encrypted database backup. Usage: BACKUP_PASSPHRASE_FILE=/path/to/key DATABASE_URL=... scripts/backup.sh [folder]
# Set BACKUP_UPLOAD_CMD to copy it off-site, for example: BACKUP_UPLOAD_CMD='rclone copy {} remote:wealth-backups'
# Restore: gpg --batch --pinentry-mode loopback --passphrase-file KEY -d FILE | pg_restore --no-owner -d NEW_DATABASE_URL
set -euo pipefail
umask 077
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}"
dir="${1:-backups}"; mkdir -p "$dir"
file="$dir/wealth-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
trap 'rm -f "$file.part"' EXIT
pg_dump --format=custom "$DATABASE_URL" | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 -o "$file.part"
mv "$file.part" "$file"
echo "Wrote $file"
if [ -n "${BACKUP_UPLOAD_CMD:-}" ]; then bash -c "${BACKUP_UPLOAD_CMD//\{\}/\"$file\"}"; fi
# Keep 30 days locally.
find "$dir" -name 'wealth-*.dump.gpg' -mtime +30 -delete
