#!/usr/bin/env bash
# Makes THIS computer the server of a project of scripts/try-template.mjs, and deploys to it with SSH,
# as its workflow does: scripts/try-server.sh FOLDER_OF_PROJECT. It changes the firewall, the users and
# the logins, so it runs only on a computer that is thrown away, such as a runner of GitHub.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] ||
  { echo "This changes the whole computer. It runs only on a runner of GitHub." >&2; exit 1; }
project="$(cd "$1" && pwd)"
work="$(mktemp -d)"
say() { printf '\n== %ss %s\n' "$SECONDS" "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
cd "$project"
ssh-keygen -q -t ed25519 -N "" -f "$work/deploy_key"
logins() { sudo sshd -T | grep '^passwordauthentication'; }
address="$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
prepare() { sudo bash deploy/server.sh "$@" address="$address" staging=staging.localhost production=production.localhost; }

say "Without a key for the login, SSH stays as it is"
sudo apt-get install -qy openssh-server >/dev/null
sudo install -d /run/sshd
sudo systemctl start ssh
# A runner has web servers that a new server does not have. One of GitHub can listen on a local
# address, and stays, so the proxy takes only the main address of the runner.
sudo systemctl stop nginx apache2 2>/dev/null || true
[[ ! -s ~/.ssh/authorized_keys ]] || fail "this runner has a key already"
before="$(logins)"
prepare key="$work/deploy_key.pub" | tee "$work/first"
[[ "$(logins)" == "$before" ]] || fail "SSH was changed, and that locks people out"
grep "NOT CHANGED" "$work/first"

say "With a key, passwords are off, and nothing else changes"
secrets() { sudo sha256sum /home/deploy/try-it/{staging,production}/.env; }
kept="$(secrets)"
install -d -m 700 ~/.ssh
ssh-keygen -q -t ed25519 -N "" -f "$work/own_key"
cp "$work/own_key.pub" ~/.ssh/authorized_keys
prepare
[[ "$(logins)" == "passwordauthentication no" ]] || fail "people can still use a password"
[[ "$(secrets)" == "$kept" ]] || fail "a secret has changed"
[[ "$(sudo cut -d= -f2 /home/deploy/try-it/{staging,production}/.env | grep -cE '^[0-9a-f]{64}$')" == 4 ]] || fail "a secret is missing"
[[ -z "$(sudo cut -d= -f2 /home/deploy/try-it/{staging,production}/.env | grep -E '^[0-9a-f]{64}$' | sort | uniq -d)" ]] || fail "both use the same secret"
[[ "$(sudo stat --format %a /home/deploy/try-it/staging/.env)" == 600 ]] || fail "others can read the secrets"
sudo ufw status | tee /dev/stderr | grep "Status: active" >/dev/null || fail "the firewall is off"

say "Both environments get the release"
docker run --detach --name registry --publish 127.0.0.1:15000:5000 registry:3 >/dev/null
node scripts/images.mjs localhost:15000/try
hosts="$(ssh-keyscan -t ed25519 localhost 2>/dev/null)"
echo "$hosts" >"$work/hosts"
server() { ssh -i "$work/deploy_key" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$work/hosts" deploy@localhost "$@"; }
mkdir "$work/release" && cp deploy/* release.env "$work/release/"
for environment in staging production; do
  folder="try-it/$environment/releases/1"
  tar -C "$work/release" -c . | server "mkdir -p $folder && tar -x -C $folder"
  server "bash $folder/deploy.sh 1" </dev/null
done

# Names that end in .localhost get a certificate that only this server knows.
get() { curl --resolve "staging.localhost:443:$address" --resolve "production.localhost:443:$address" --insecure --fail --silent --max-time 20 --retry 5 --retry-all-errors "$@"; }
get https://staging.localhost/api/health
get --json '{"text":"Only here"}' https://staging.localhost/api/notes >/dev/null
get https://staging.localhost/api/notes | grep "Only here" >/dev/null || fail "staging lost a note"
get https://production.localhost/api/notes | grep "Only here" && fail "production has the data of staging"
get --header "Origin: https://staging.localhost" https://staging.localhost/api/auth/sign-up/email --cookie-jar "$work/cookies" \
  --json '{"name":"Ann","email":"ann@example.com","password":"a long password"}' >/dev/null
get --cookie "$work/cookies" https://staging.localhost/api/me | grep ann@example.com >/dev/null || fail "nobody is signed in"

say "Only the proxy has open ports"
docker ps --format '{{.Names}} {{.Ports}}' | tee /dev/stderr | grep -- '->' | grep -vE '^(proxy-caddy-1|registry) |127\.0\.0\.1' | grep try-it && fail "a service has an open port"
say "Done"
