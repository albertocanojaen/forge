#!/usr/bin/env bash
# On the server, for one environment: deploy.sh RELEASE starts releases/RELEASE, or keeps the version that runs now.
# Gets a token for the images from its input, when they are private.
set -euo pipefail

release="$1"
[[ "$release" =~ ^[0-9A-Za-z._-]+$ && "$release" != .* ]] || { echo "Wrong release" >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
[[ -s .env ]] || { echo "There is no $root/.env. See docs/DEPLOY.md." >&2; exit 1; }
mkdir -p -m 700 backups

in_release() {
  local folder="$root/releases/$1"
  shift
  docker compose --project-directory "$folder" --file "$folder/compose.yaml" \
    --env-file "$root/.env" --env-file "$folder/release.env" "$@" </dev/null
}
start() { in_release "$1" up --detach --remove-orphans --wait --wait-timeout 120; }

read -r token || true
if [[ -n "${token:-}" ]]; then
  DOCKER_CONFIG="$(mktemp -d)"
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  docker login ghcr.io --username token --password-stdin <<<"$token" >/dev/null 2>&1
fi

previous="$(cat current 2>/dev/null || true)"
in_release "$release" --profile tools pull --quiet
in_release "$release" up --detach --wait postgres
in_release "$release" run --rm --no-deps backup now
# The old version still runs, so a migration must work with both. If it fails, nothing has changed.
in_release "$release" run --rm --no-deps migrate

if ! start "$release"; then
  in_release "$release" ps --all >&2 || true
  in_release "$release" logs --tail 40 >&2 || true
  if [[ -n "$previous" ]]; then
    echo "Release $release is not healthy. Starting $previous again." >&2
    start "$previous"
  fi
  exit 1
fi
echo "$release" >current.new && mv current.new current
echo "Release $release runs now."

# The newest five stay, for a look back.
ls -1t releases | tail -n +6 | while read -r old; do
  [[ "$old" == "$release" || "$old" == "$previous" ]] || rm -rf "releases/$old"
done
docker image prune --force >/dev/null
