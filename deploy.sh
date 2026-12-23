#!/usr/bin/env bash
# shellcheck disable=SC2029 # ssh commands expand on the laptop on purpose: they hold only fixed values.
# Deploys the working tree (tracked files, and untracked ones git does not ignore) to the relay's host and restarts the
# relay there. Run it from the laptop.
#
#   ./deploy.sh [--skip-checks]   typecheck and run the offline tests, then ship, install and restart
#   ./deploy.sh status            what is deployed, the service's state and the relay's /status summary
#   ./deploy.sh logs              follow the relay's log
#   ./deploy.sh rollback          go back to the version before the last deploy (once: it swaps the two)
#
# The host (DEPLOY_HOST, default umbradb: the one `ssh umbradb` reaches) runs the relay as the systemd unit
# midnight-relay, user midnight-relay, on 127.0.0.1 behind nginx (https://relay.umbradb.com). This script only replaces
# the code. It never touches the settings (/etc/midnight-relay/relay.env), the secrets (/etc/midnight-relay/secrets.env),
# the unit or nginx: change those on the host, then `sudo systemctl restart midnight-relay`. A rollback leaves them as they
# are too: when the version before needs other settings, put its settings file back first.
#
# A deploy builds the new tree next to the running one (app.next, with `npm ci --omit=dev` only when package-lock.json
# changed), waits up to a minute for the relay's pending transactions to settle, then stops the relay, swaps the trees
# (the old one becomes app.prev) and starts it. The relay saves nothing: every start syncs its wallet again from UmbraDB.
# Requests in flight at that moment fail, and DUST booked by a balanced but unsubmitted transaction is free again after
# the restart.
set -euo pipefail

HOST=${DEPLOY_HOST:-umbradb}
STAGE=/mnt/data/midnight-relay-stage   # the login's copy, kept between deploys so rsync sends only changes
BASE=/mnt/data/midnight-relay          # app, app.prev, app.next
UNIT=midnight-relay
SERVICE_USER=midnight-relay
ENV_FILE=/etc/midnight-relay/relay.env

log() { printf '\033[1m==> %s\033[0m\n' "$*" >&2; }
die() { printf 'deploy.sh: %s\n' "$*" >&2; exit 1; }

# ---- on the host (run as root through sudo, from the staged copy of this script) ---------------------------------

# The relay's /status, from its loopback port in the settings.
host_status_json() {
  local port; port=$(sed -n 's/^RELAY_PORT=//p' "$ENV_FILE" | tail -n1)
  curl -fsS --max-time 10 "http://127.0.0.1:$port/status"
}

# One line from /status: synced, network, DUST, coins and pending transactions.
host_status_line() {
  host_status_json 2> /dev/null | python3 -c '
import json, sys
d = json.load(sys.stdin)
print("synced=%s network=%s dust=%s coins=%s pendingTransactions=%s" % (
    d["synced"], d["networkId"], d["balances"]["dust"], d["coins"], d["pendingTransactions"]))' || echo "not answering"
}

# Waits until the relay answers /status synced (up to 10 minutes; a first sync takes seconds on Preprod).
host_wait_synced() {
  local i
  for ((i = 0; i < 120; i++)); do
    if host_status_json 2> /dev/null | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin)["synced"] else 1)' 2> /dev/null; then
      echo "relay synced: $(host_status_line)"; return 0
    fi
    systemctl is-active --quiet "$UNIT" || { journalctl -u "$UNIT" -n 30 --no-pager -o cat; die "$UNIT stopped"; }
    sleep 5
  done
  journalctl -u "$UNIT" -n 30 --no-pager -o cat
  die "the relay is running but not synced after 10 minutes: follow it with ./deploy.sh logs"
}

# Waits up to a minute for the relay to have no balanced, unsettled transaction, so a restart cuts none short.
host_wait_idle() {
  local i pending
  for ((i = 0; i < 12; i++)); do
    pending=$(host_status_json 2> /dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["pendingTransactions"])' 2> /dev/null) || return 0
    [[ $pending == 0 ]] && return 0
    echo "waiting for $pending pending transaction(s)"
    sleep 5
  done
  echo "still $pending pending transaction(s) after a minute: restarting anyway"
}

host_deploy() {
  [[ -f $STAGE/package-lock.json && -f $STAGE/.commit ]] || die "nothing staged in $STAGE"
  local commit; commit=$(< "$STAGE/.commit")
  local lock; lock=$(sha256sum "$STAGE/package-lock.json" | cut -d' ' -f1)

  # The new tree: the running one's copy (with its node_modules), then the staged files over it.
  rm -rf "$BASE/app.next"
  cp -a "$BASE/app" "$BASE/app.next"
  rsync -a --delete --exclude=/node_modules/ --exclude=/.lock-sha256 --exclude=/DEPLOYED \
    --chown="$SERVICE_USER:$SERVICE_USER" "$STAGE/" "$BASE/app.next/"
  if [[ $(cat "$BASE/app.next/.lock-sha256" 2> /dev/null) != "$lock" ]]; then
    echo "package-lock.json changed: npm ci"
    sudo -u "$SERVICE_USER" bash -c "cd '$BASE/app.next' && HOME='$BASE' PATH=/opt/node/bin:/usr/bin:/bin \
      npm ci --omit=dev --no-audit --no-fund --loglevel=error"
    echo "$lock" > "$BASE/app.next/.lock-sha256"
  else
    echo "package-lock.json unchanged: keeping node_modules"
  fi
  printf 'commit %s\ndeployed %s by %s\n' "$commit" "$(date -u +%FT%TZ)" "${SUDO_USER:-root}" > "$BASE/app.next/DEPLOYED"
  chown -R "$SERVICE_USER:$SERVICE_USER" "$BASE/app.next"

  host_wait_idle
  systemctl stop "$UNIT"
  rm -rf "$BASE/app.prev"
  mv "$BASE/app" "$BASE/app.prev"
  mv "$BASE/app.next" "$BASE/app"
  systemctl start "$UNIT"
  echo "deployed $commit (the previous version is in app.prev: ./deploy.sh rollback)"
  host_wait_synced
}

host_rollback() {
  [[ -d $BASE/app.prev ]] || die "no previous version in $BASE/app.prev"
  echo "from: $(head -n1 "$BASE/app/DEPLOYED" 2> /dev/null || echo unknown)"
  echo "to:   $(head -n1 "$BASE/app.prev/DEPLOYED" 2> /dev/null || echo unknown)"
  host_wait_idle
  systemctl stop "$UNIT"
  mv "$BASE/app" "$BASE/app.swap"
  mv "$BASE/app.prev" "$BASE/app"
  mv "$BASE/app.swap" "$BASE/app.prev"
  systemctl start "$UNIT"
  host_wait_synced
}

host_show_status() {
  local deployed; deployed=$({ tr '\n' ' ' < "$BASE/app/DEPLOYED"; } 2> /dev/null) || true
  echo "deployed: ${deployed:-unknown (before deploy.sh)}"
  local previous=none
  [[ ! -d $BASE/app.prev ]] || previous=$(head -n1 "$BASE/app.prev/DEPLOYED" 2> /dev/null || echo 'unknown (before deploy.sh)')
  echo "previous: $previous"
  echo "service:  $(systemctl is-active "$UNIT"), since $(systemctl show "$UNIT" -p ActiveEnterTimestamp --value)"
  echo "relay:    $(host_status_line)"
}

if [[ ${1:-} == --on-host ]]; then
  [[ $EUID == 0 ]] || die "--on-host runs as root"
  exec 9> /run/midnight-relay-deploy.lock
  flock -n 9 || die "another deploy is running on this host"
  case ${2:-} in
    deploy) host_deploy ;;
    rollback) host_rollback ;;
    status) host_show_status ;;
    *) die "unknown host command: ${2:-}" ;;
  esac
  exit 0
fi

# ---- on the laptop ------------------------------------------------------------------------------------------------

cd "$(dirname "${BASH_SOURCE[0]}")"

# Runs this script's host part as root, from the staged copy (the one just synced, or the last one).
on_host() { ssh "$HOST" "sudo bash $STAGE/deploy.sh --on-host $1"; }

# Copies exactly git's files (tracked, and untracked ones not ignored) to the stage, everything else excluded and
# deleted there; records the commit, marked -dirty when the tree has changes.
sync() {
  local commit; commit=$(git rev-parse --short HEAD)
  [[ -z $(git status --porcelain) ]] || commit+="-dirty"
  log "syncing $commit to $HOST:$STAGE"
  git ls-files -co --exclude-standard | sed 's/[][*?\\]/\\&/g; s|^|/|' \
    | rsync -az --delete --delete-excluded --prune-empty-dirs --exclude='.git/' --exclude='node_modules/' \
      --include='*/' --include-from=- --exclude='*' ./ "$HOST:$STAGE/"
  ssh "$HOST" "echo $commit > $STAGE/.commit"
}

checks() {
  log "typecheck"
  npm run -s typecheck
  log "offline tests"
  node --disable-warning=ExperimentalWarning --test test/offline.test.ts > /dev/null \
    || die "the offline tests fail: run node --test test/offline.test.ts"
}

case ${1:-} in
  "" | --skip-checks)
    [[ ${1:-} == --skip-checks ]] || checks
    sync
    log "installing and restarting on $HOST"
    on_host deploy
    ;;
  status) on_host status ;;
  logs) ssh -t "$HOST" "sudo journalctl -u $UNIT -n 100 -f -o cat" ;;
  rollback)
    log "rolling back on $HOST"
    on_host rollback
    ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
