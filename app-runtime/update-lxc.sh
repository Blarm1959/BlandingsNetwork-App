#!/usr/bin/env bash
# Manual public App release updater; no private GitHub checkout or credentials.
set -euo pipefail
umask 077
export PYTHONDONTWRITEBYTECODE=1
export GIT_TERMINAL_PROMPT=0
[[ $EUID == 0 ]] || { echo "Run as root inside the application LXC"; exit 1; }
[[ $(systemd-detect-virt --container) == lxc ]] || { echo "Refusing deployment outside an LXC"; exit 1; }
exec 9>/run/lock/blandingsnetwork-update.lock
flock -n 9 || { echo "Another application update is running"; exit 1; }
url=https://github.com/Blarm1959/BlandingsNetwork-App.git
checkout=/opt/blandingsnetwork-app/source
target=${1:-auto}
if [[ "$target" == auto ]]; then
    target=$(git ls-remote --tags --refs "$url" |
        awk '$2 ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/ {sub(/^refs\/tags\//,"",$2); print $2}' |
        sort -V | tail -n1)
fi
[[ $# -le 1 && "$target" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage: auto [auto|vX.Y.Z]"; exit 2; }
echo "Deploying public App release $target"
python3 - "$target" <<'PY'
import json,sys
from pathlib import Path
p=Path("/opt/blandingsnetwork-app/build-info.json")
if p.exists() and tuple(map(int,json.loads(p.read_text())["version"].split("."))) > tuple(map(int,sys.argv[1][1:].split("."))):
    sys.exit("Refusing to downgrade existing installation")
PY
if [[ ! -d "$checkout/.git" ]]; then
    install -d -m 0700 "$checkout"
    git clone --depth 1 --branch "$target" "$url" "$checkout"
else
    [[ $(git -C "$checkout" config --get remote.origin.url) == "$url" ]] || { echo "Unexpected public App origin"; exit 1; }
    [[ -z $(git -C "$checkout" status --porcelain) ]] || { echo "Public App checkout not clean"; exit 1; }
    git -C "$checkout" fetch --depth 1 --no-tags origin "refs/tags/$target:refs/tags/$target"
    git -C "$checkout" checkout --detach "$target^{commit}"
fi
[[ $(git -C "$checkout" rev-parse HEAD) == $(git -C "$checkout" rev-parse "$target^{commit}") ]]
python3 - "$checkout/build-info.json" "$target" <<'PY'
import json,sys
if "v"+json.load(open(sys.argv[1]))["version"] != sys.argv[2]:
    sys.exit("Public App release metadata does not match tag")
PY
bash "$checkout/app-runtime/deploy-lxc.sh"
install -m 0755 "$checkout/app-runtime/update-lxc.sh" /usr/local/sbin/blandingsnetwork-update
if [[ ! -e /usr/local/bin/auto && ! -L /usr/local/bin/auto ]] && ! command -v auto >/dev/null; then
    ln -s /usr/local/sbin/blandingsnetwork-update /usr/local/bin/auto
elif [[ $(readlink /usr/local/bin/auto 2>/dev/null || true) != /usr/local/sbin/blandingsnetwork-update ]]; then
    echo "Existing auto command not replaced; use blandingsnetwork-update."
fi
echo "BlandingsNetwork $target deployed. Routine updates: auto."
