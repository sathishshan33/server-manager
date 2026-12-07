#!/usr/bin/env bash
#
# Install and start the privileged Server-manager UFW bridge service.
#
#   sudo ./install-ufw.sh
#
# Installs apps/ufw-bridge/ufw_bridge.py to /opt/server-manager-ufw/ufw_bridge.py
# (owned by root:root) and registers /etc/systemd/system/server-manager-ufw.service
# using system /usr/bin/python3 (no Node.js required for root).
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "error: run this script with sudo: sudo ./install-ufw.sh" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_ROOT"

TARGET_USER="${TARGET_USER:-${SUDO_USER:-}}"
if [[ -z "$TARGET_USER" || "$TARGET_USER" == "root" ]]; then
  echo "error: could not determine non-root operator user. Run via sudo from your user account or set TARGET_USER=<username>." >&2
  exit 1
fi

TARGET_GROUP="$(id -gn "$TARGET_USER")"

if [[ ! -x /usr/bin/python3 ]]; then
  echo "error: /usr/bin/python3 not found (required by ufw and the bridge)." >&2
  exit 1
fi

BRIDGE_SRC="$REPO_ROOT/apps/ufw-bridge/ufw_bridge.py"
if [[ ! -f "$BRIDGE_SRC" ]]; then
  echo "error: bridge script not found at $BRIDGE_SRC" >&2
  exit 1
fi

info() { printf '\n==> %s\n' "$*"; }

info "Installing bridge script to /opt/server-manager-ufw/ufw_bridge.py (root:root)"
install -d -m 0755 -o root -g root /opt/server-manager-ufw
install -m 0755 -o root -g root "$BRIDGE_SRC" /opt/server-manager-ufw/ufw_bridge.py

info "Installing /etc/systemd/system/server-manager-ufw.service (group: $TARGET_GROUP)"
UNIT_SRC="$REPO_ROOT/deploy/server-manager-ufw.service"
UNIT_DST="/etc/systemd/system/server-manager-ufw.service"

sed "s|__BRIDGE_GROUP__|${TARGET_GROUP}|g" "$UNIT_SRC" > "$UNIT_DST"
chmod 0644 "$UNIT_DST"
chown root:root "$UNIT_DST"

info "Reloading systemd and starting server-manager-ufw.service"
systemctl daemon-reload
systemctl enable server-manager-ufw.service
systemctl restart server-manager-ufw.service

info "Done."
echo "Bridge status: systemctl status server-manager-ufw.service"
echo "Socket path:   /run/server-manager-ufw/ufw.sock (group: $TARGET_GROUP)"
