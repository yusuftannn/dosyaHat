#!/usr/bin/env bash
# Run in the release directory as the deployment user.
set -euo pipefail
umask 077
: "${BACKUP_ROOT:?Absolute backup directory required}"
[[ "$BACKUP_ROOT" = /* ]]
mkdir -p "$BACKUP_ROOT"
exec 9>"$BACKUP_ROOT/maintenance.lock"
flock -n 9
dc() { docker compose -p "${PROJECT:-dhpilot}" --env-file "${ENV_FILE:-.env.production}" -f compose.prod.yaml "$@"; }
setdir="$BACKUP_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$setdir"
dc stop -t 240 web
dc stop -t 240 api worker
# No other writers or scheduled CLI jobs during this window.
dc exec -T db pg_dump -U dosyahat -Fc dosyahat > "$setdir/db.dump"
dc run --no-deps --rm -T --user "$(id -u):$(id -g)" -v "$setdir:/set" api node backend/dist/objects.js backup
dc images > "$setdir/images.txt"
(cd "$setdir" && sha256sum -- * > SHA256SUMS)
echo "Verified set: $setdir"
if [[ "${HOLD:-0}" != 1 ]]; then
  dc start api worker web
fi
