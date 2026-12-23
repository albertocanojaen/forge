#!/usr/bin/env bash
# Deploys a project of scripts/try-template.mjs to this computer, as its workflows do it on a server:
# scripts/try-deploy.sh FOLDER_OF_PROJECT FOLDER_OF_SERVER. Needs Docker, and removes what it started.
set -euo pipefail
project="$(cd "$1" && pwd)"
mkdir -p "$2"
server="$(cd "$2" && pwd)"
port="${TRY_PORT:-18080}"
registry="localhost:${TRY_REGISTRY_PORT:-15000}"
say() { printf '\n== %ss %s\n' "$SECONDS" "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
docker_run() { docker compose --project-name try-it-staging "$@"; }
cleanup() {
  docker rm --force --volumes try-it-registry try-it-proxy >/dev/null 2>&1 || true
  docker_run down --volumes --remove-orphans --timeout 1 >/dev/null 2>&1 || true
  [[ -z "${made:-}" ]] || docker network rm front-proxy >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker run --detach --name try-it-registry --publish "127.0.0.1:${registry#*:}:5000" registry:3 >/dev/null
cd "$project"
say "Building the images"
node scripts/images.mjs "$registry/try"
cat release.env
say "Nothing is built again without a change"
node scripts/images.mjs "$registry/try" | tee /dev/stderr | grep building >/dev/null && fail "an image was built again"

release() {
  mkdir -p "$server/releases/$1"
  cp deploy/* release.env "$server/releases/$1/"
}
get() { curl --fail --silent --max-time 20 "http://localhost:$port$1"; }
printf 'ENVIRONMENT=staging\nDOMAIN=localhost\nPOSTGRES_PASSWORD=abc123\nAPP_URL=http://localhost:%s\nAUTH_SECRET=%064d\n' "$port" 7 >"$server/.env"
# In the place of the proxy that server.sh starts.
docker network create front-proxy >/dev/null 2>&1 && made=yes || true
docker run --detach --name try-it-proxy --network front-proxy --publish "127.0.0.1:$port:80" caddy:2-alpine \
  caddy reverse-proxy --from :80 --to try-it-staging:80 >/dev/null

say "First release"
release 1
bash "$server/releases/1/deploy.sh" 1 </dev/null
get /api/health
curl --fail --silent --json '{"text":"Keep me"}' "http://localhost:$port/api/notes" >/dev/null
[[ ! -e deploy/web.Dockerfile ]] || get / | grep "Keep me" >/dev/null || fail "the page does not show the note"

if [[ -e deploy/worker.Dockerfile ]]; then
  for _ in $(seq 20); do
    words="$(docker exec try-it-staging-postgres-1 psql --username app --tuples-only --no-align --command 'SELECT words FROM note_lengths')"
    [[ "$words" == 2 ]] && break
    sleep 1
  done
  [[ "$words" == 2 ]] || fail "the worker did not run its job"
fi
if grep -q AUTH_SECRET deploy/compose.yaml; then
  curl --fail --silent --header "Origin: http://localhost:$port" "http://localhost:$port/api/auth/sign-up/email" \
    --cookie-jar "$server/cookies" --json '{"name":"Ann","email":"ann@example.com","password":"a long password"}' >/dev/null
  curl --fail --silent --cookie "$server/cookies" "http://localhost:$port/api/me" | grep ann@example.com || fail "nobody is signed in"
fi
if grep -q FILES_FOLDER deploy/compose.yaml; then
  curl --fail --silent --header 'content-type: image/png' --data-binary 'x' "http://localhost:$port/api/files?name=a.png" | grep a.png || fail "no file was kept"
fi

say "A broken release: the last one must run again"
release 2
sed -i "s|^API_IMAGE=.*|API_IMAGE=$(grep MIGRATE_IMAGE release.env | cut -d= -f2)|" "$server/releases/2/release.env"
sed -i 's/--wait-timeout 120/--wait-timeout 15/' "$server/releases/2/deploy.sh"
if bash "$server/releases/2/deploy.sh" 2 </dev/null >/dev/null 2>"$server/2.log"; then fail "a broken release was accepted"; fi
grep "Starting 1 again" "$server/2.log"
[[ "$(cat "$server/current")" == 1 ]] || fail "the wrong release is the current one"
get /api/notes | grep "Keep me" || fail "the last release does not answer"

say "A backup can be put back"
backup="$(docker exec try-it-staging-backup-1 sh -c 'ls /backups/*.dump | tail -1')"
docker exec try-it-staging-postgres-1 psql --quiet --username app --command 'DELETE FROM notes'
docker exec try-it-staging-backup-1 cat "$backup" | docker exec -i try-it-staging-postgres-1 \
  pg_restore --username app --dbname app --clean --if-exists --single-transaction
get /api/notes | grep "Keep me" || fail "the backup does not have the note"
say "Done"
