#!/usr/bin/env bash
# Install only the generic runtime from a trusted, tagged public App checkout.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo "Run as root inside the application LXC"; exit 1; }
[[ $(systemd-detect-virt --container) == lxc ]] || { echo "Refusing deployment outside an LXC"; exit 1; }
base=$(cd "$(dirname "$0")/.." && pwd)
runtime="$base/app-runtime"
version=$(python3 - "$base/build-info.json" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))["version"])
PY
)
for f in "$base/index.html" "$base/css/dashboard.css" "$base/js/dashboard.js" \
         "$base/assets/Encryption-Recovery-BitLocker-vs-Android.svg" \
         "$runtime/server" "$runtime/blandingsnetwork.service" \
         "$runtime/blandingsnetwork-import.service" "$runtime/blandingsnetwork-import.timer"; do
    [[ -s "$f" ]] || { echo "Missing release input: $f"; exit 1; }
done
python3 - "$runtime/server" <<'PY'
import sys
compile(open(sys.argv[1],"rb").read(),sys.argv[1],"exec")
PY
getent passwd blandingsnetwork >/dev/null || useradd --system --user-group --no-create-home --home-dir /var/lib/blandingsnetwork --shell /usr/sbin/nologin blandingsnetwork
install -d -m 0755 /opt/blandingsnetwork /opt/blandingsnetwork-app /opt/blandingsnetwork-app/css /opt/blandingsnetwork-app/js /opt/blandingsnetwork-app/assets
install -d -o blandingsnetwork -g blandingsnetwork -m 0750 /var/lib/blandingsnetwork
install -d -o root -g blandingsnetwork -m 0750 /etc/blandingsnetwork /var/lib/blandingsnetwork-pve
# Actual address and network inventory are local configuration, never shipped.
config=/etc/blandingsnetwork/dashboard.env
if [[ ! -e "$config" ]]; then
    read -r bind port < <(python3 - <<'PY'
import ipaddress,os,sys
ip=ipaddress.IPv4Address(os.environ.get("BN_BIND","127.0.0.1"))
port=int(os.environ.get("BN_PORT","8184"))
if not 1 <= port <= 65535 or not (ip.is_loopback or any(ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16"))):
    sys.exit("Expected a loopback or RFC1918 IPv4 bind address and valid port")
print(ip,port)
PY
)
    tmp=$(mktemp /etc/blandingsnetwork/.dashboard.XXXXXX)
    trap 'rm -f "$tmp"' EXIT
    printf 'BN_BIND=%s\nBN_PORT=%s\n' "$bind" "$port" > "$tmp"
    chown root:blandingsnetwork "$tmp"
    chmod 0640 "$tmp"
    mv -f "$tmp" "$config"
fi
# Validate persisted configuration without sourcing shell code.
read -r bind port < <(python3 - "$config" <<'PY'
import ipaddress,sys
from pathlib import Path
v=dict(line.strip().split("=",1) for line in Path(sys.argv[1]).read_text().splitlines() if line.strip() and not line.lstrip().startswith("#"))
ip=ipaddress.IPv4Address(v["BN_BIND"])
port=int(v["BN_PORT"])
if not 1 <= port <= 65535 or not (ip.is_loopback or any(ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16"))):
    sys.exit("Invalid stored bind address or port")
print(ip,port)
PY
)
if systemctl cat blandingsnetwork-import.timer >/dev/null 2>&1; then
    systemctl stop blandingsnetwork-import.timer
    systemctl stop blandingsnetwork-import.service
fi
install -m 0644 "$runtime/server" /opt/blandingsnetwork/server.py
install -m 0644 "$base/index.html" "$base/build-info.json" /opt/blandingsnetwork-app/
install -m 0644 "$base/css/dashboard.css" /opt/blandingsnetwork-app/css/
install -m 0644 "$base/js/dashboard.js" /opt/blandingsnetwork-app/js/
install -m 0644 "$base/assets/Encryption-Recovery-BitLocker-vs-Android.svg" /opt/blandingsnetwork-app/assets/
# Do not create/replace private inventory or application endpoints.
runuser -u blandingsnetwork -- /usr/bin/python3 /opt/blandingsnetwork/server.py init
install -m 0644 "$runtime/blandingsnetwork.service" "$runtime/blandingsnetwork-import.service" "$runtime/blandingsnetwork-import.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable blandingsnetwork.service
systemctl restart blandingsnetwork.service
url="http://$bind:$port/api/status"
asset_url="http://$bind:$port/assets/Encryption-Recovery-BitLocker-vs-Android.svg"
for i in {1..15}; do
    if status=$(curl -fsS --max-time 2 "$url" 2>/dev/null) &&
       python3 -c 'import json,sys; assert json.load(sys.stdin)["version"]==sys.argv[1]' "$version" <<< "$status" &&
       curl -fsS --max-time 2 "$asset_url" 2>/dev/null | cmp -s "$base/assets/Encryption-Recovery-BitLocker-vs-Android.svg" -; then
        systemctl enable --now blandingsnetwork-import.timer
        systemctl start blandingsnetwork-import.service
        curl -fsS --max-time 2 "$url"
        echo
        exit 0
    fi
    sleep 1
done
journalctl -u blandingsnetwork.service -n 30 --no-pager
exit 1
