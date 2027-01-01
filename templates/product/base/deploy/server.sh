#!/usr/bin/env bash
# Prepares a new server with Ubuntu or Debian, as docs/DEPLOY.md says. From the folder "deploy":
#   sudo bash server.sh key=FILE.pub staging=DOMAIN production=DOMAIN
# One environment is enough, when the other one has its own server. Run it again after a change of
# a domain, or when env.example has a new value: it keeps the secrets and the data.
# With address=IP, it takes the ports 80 and 443 only of that address of the server. Give it each time.
set -euo pipefail

PROJECT=__NAME__
DEPLOY_HOME=/home/deploy
PROXY=/opt/proxy
say() { printf '\n== %s\n' "$*"; }
stop() { echo "Nothing was changed. $*" >&2; exit 1; }

main() {
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  declare -gA domains=()
  key=
  address=0.0.0.0
  for argument in "$@"; do
    case "$argument" in
      key=*) key="${argument#*=}" ;;
      address=*) address="${argument#*=}" ;;
      staging=* | production=*) domains[${argument%%=*}]="${argument#*=}" ;;
      *) stop "Unknown argument: $argument" ;;
    esac
  done
  check
  packages
  firewall
  logins
  deploy_user
  proxy
  for environment in "${!domains[@]}"; do environment "$environment" "${domains[$environment]}"; done
  as_deploy docker compose --file "$PROXY/compose.yaml" exec -T caddy caddy reload --config /etc/caddy/Caddyfile
  next_steps
}

check() {
  ((EUID == 0)) || stop "Run it as root, or with sudo."
  # Not all of its names, because some are the same as here.
  system="$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"')"
  codename="$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release | tr -d '"')"
  [[ "$system" == ubuntu || "$system" == debian ]] || stop "This is for Ubuntu and Debian, not for $system."
  [[ -f "$here/env.example" ]] || stop "Copy the whole folder deploy to the server, not only this file."
  ((${#domains[@]})) || stop "Give at least one domain, such as staging=staging.example.com."
  for domain in "${domains[@]}"; do
    [[ "$domain" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
      stop "\"$domain\" is not a domain. Write it without https:// and in small letters."
  done
  [[ "${domains[staging]:-}" != "${domains[production]:-}" ]] || stop "Each environment needs its own domain."
  [[ "$address" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || stop "\"$address\" is not an IPv4 address."
  if [[ -n "$key" ]]; then
    [[ "$(wc -l <"$key")" -le 1 ]] && grep -qE '^(ssh|ecdsa|sk)-[a-z0-9@.-]+ ' "$key" && ssh-keygen -lf "$key" >/dev/null ||
      stop "$key is not one public key. It is the file that ends in .pub."
  elif [[ ! -s "$DEPLOY_HOME/.ssh/authorized_keys" ]]; then
    stop "Give the public key of the deployment, such as key=deploy_key.pub."
  fi
  local others
  others="$(ss -Hltnp 'sport = :80 or sport = :443' | awk -v own="$address" '
    { ip = $4; sub(/:[0-9]+$/, "", ip) }
    own == "0.0.0.0" || ip == own || ip == "0.0.0.0" || ip == "*" || ip == "[::]"')"
  if [[ ! -e "$PROXY/compose.yaml" && -n "$others" ]]; then
    stop "Another program uses port 80 or 443 already. Take a new server, or stop that program:"$'\n'"$others"
  fi
}

packages() {
  say "Updates and packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -qy ca-certificates curl openssl ufw unattended-upgrades
  if ! command -v docker >/dev/null; then
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/$system/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$system $codename stable" \
      >/etc/apt/sources.list.d/docker.list
    if [[ ! -e /etc/docker/daemon.json ]]; then
      install -d /etc/docker
      # This way of keeping logs also removes old ones, so that they do not fill the disk.
      echo '{ "log-driver": "local" }' >/etc/docker/daemon.json
    fi
    apt-get update -q
    apt-get install -qy docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  cat >/etc/apt/apt.conf.d/52forge-upgrades <<'EOF'
// Security updates every day. When one needs a restart, it is at 04:00.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
EOF
}

firewall() {
  say "Firewall: only SSH and the ports 80 and 443"
  # Before the firewall starts, so that this connection stays.
  install -d -m 0755 /run/sshd
  local ports port
  ports="$(sshd -T | awk '$1 == "port" { print $2 }') $(awk '{ print $4 }' <<<"${SSH_CONNECTION:-}")"
  [[ "$ports" =~ [0-9] ]] || { echo "Nobody knows the port of SSH, so the firewall stays off." >&2; exit 1; }
  for port in $ports; do ufw allow "$port/tcp" >/dev/null; done
  ufw allow 80/tcp >/dev/null
  ufw allow 443 >/dev/null
  ufw default deny incoming >/dev/null
  ufw --force enable
}

logins() {
  say "Logins with SSH"
  local person="${SUDO_USER:-root}" file=/etc/ssh/sshd_config.d/00-forge.conf
  local keys
  keys="$(getent passwd "$person" | cut -d: -f6)/.ssh/authorized_keys"
  if ! grep -qsE '^[^#]*(ssh|ecdsa|sk)-[a-z0-9@.-]+ ' "$keys"; then
    echo "NOT CHANGED: $person has no key for the login, so a server without passwords would lock you out."
    echo "Run ssh-copy-id on your computer, and then this again."
    return
  fi
  if [[ ! -d /etc/ssh/sshd_config.d ]]; then
    echo "NOT CHANGED: this server has no folder /etc/ssh/sshd_config.d."
    return
  fi
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' >"$file"
  if ! sshd -t || [[ $'\n'"$(sshd -T)" != *$'\npasswordauthentication no'* ]]; then
    rm "$file"
    echo "NOT CHANGED: SSH does not take the new settings. Look at /etc/ssh/sshd_config."
    return
  fi
  systemctl try-reload-or-restart ssh
  echo "Only with a key. Test it in a second window before you close this one."
}

deploy_user() {
  say "The user of the deployment"
  id deploy >/dev/null 2>&1 || useradd --create-home --home-dir "$DEPLOY_HOME" --shell /bin/bash deploy
  usermod --append --groups docker deploy
  install -d -m 700 -o deploy -g deploy "$DEPLOY_HOME/.ssh"
  local file="$DEPLOY_HOME/.ssh/authorized_keys"
  if [[ -n "$key" ]] && ! grep -qsF "$(awk '{ print $2 }' "$key")" "$file"; then
    # No tunnels and no terminal. It can still use Docker, and with that the whole server.
    echo "restrict $(cat "$key")" >>"$file"
  fi
  chmod 600 "$file"
  chown deploy:deploy "$file"
}
# It cannot read the folder where this script is.
as_deploy() { (cd / && runuser --user deploy -- "$@"); }

proxy() {
  say "The proxy, which gets the certificates"
  install -d "$PROXY/config/sites"
  local all="$address:"
  # Without an address, also those of IPv6.
  [[ "$address" != 0.0.0.0 ]] || all=
  cat >"$PROXY/compose.yaml" <<EOF
# The only container that opens ports. All projects and environments of this server are behind it.
name: proxy
services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["${all}80:80", "${all}443:443", "${all}443:443/udp"]
    volumes: [./config:/etc/caddy:ro, data:/data]
    networks: [front]
networks:
  front: { name: front-proxy }
volumes:
  data: {}
EOF
  echo 'import sites/*.caddy' >"$PROXY/config/Caddyfile"
  as_deploy docker compose --file "$PROXY/compose.yaml" up --detach --wait
}

environment() {
  local environment="$1" domain="$2"
  local folder="$DEPLOY_HOME/$PROJECT/$environment"
  say "$environment: https://$domain"
  install -d -m 700 -o deploy -g deploy "$DEPLOY_HOME/$PROJECT" "$folder" "$folder/backups"
  (umask 077 && touch "$folder/.env")
  # Adds what is missing, and changes no value that is there.
  local line name before=
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" =~ ^([A-Z][A-Z0-9_]*)= ]]; then
      name="${BASH_REMATCH[1]}"
      if ! grep -q "^$name=" "$folder/.env"; then
        [[ "$line" != "$name=" || "$before" != "# openssl rand -hex 32" ]] || line="$name=$(openssl rand -hex 32)"
        echo "$line" >>"$folder/.env"
      fi
    fi
    before="$line"
  done <"$here/env.example"
  sed -i "s/^DOMAIN=.*/DOMAIN=$domain/; s/^ENVIRONMENT=.*/ENVIRONMENT=$environment/" "$folder/.env"
  chmod 600 "$folder/.env"
  chown deploy:deploy "$folder/.env"
  printf '%s {\n\treverse_proxy %s-%s:80\n}\n' "$domain" "$PROJECT" "$environment" \
    >"$PROXY/config/sites/$PROJECT-$environment.caddy"
}

next_steps() {
  local host environment
  host="$(awk '{ print $3 }' <<<"${SSH_CONNECTION:-}")"
  host="${host:-ADDRESS_OF_THIS_SERVER}"
  say "Ready. On GitHub, in Settings > Environments, for: ${!domains[*]}"
  for environment in "${!domains[@]}"; do
    echo "APP_URL (variable, only for $environment): https://${domains[$environment]}"
  done
  echo "DEPLOY_TARGET (variable): deploy@$host"
  echo "DEPLOY_KNOWN_HOSTS (variable): $host $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
  echo "DEPLOY_KEY (secret): the text of the private key, which is only on your computer"
}

# The input can be a terminal or a connection, and no program here may read from it.
main "$@" </dev/null
