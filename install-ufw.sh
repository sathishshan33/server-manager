#!/usr/bin/env bash
#
# Install and start the privileged Server-manager UFW bridge service.
#
#   sudo ./install-ufw.sh
#
# This builds @server-manager/ufw-bridge into a single standalone bundle,
# installs it to /opt/server-manager-ufw/index.mjs (owned by root:root),
# and registers /etc/systemd/system/server-manager-ufw.service.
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

# Never run a user-owned ~/.nvm binary as root. Require a system-installed Node.js.
NODE_BIN=""
for candidate in /usr/bin/node /usr/local/bin/node; do
  if [[ -x "$candidate" ]]; then
    NODE_BIN="$candidate"
    break
  fi
done

if [[ -z "$NODE_BIN" ]]; then
  echo "error: system Node.js not found at /usr/bin/node or /usr/local/bin/node." >&2
  echo "Install a system Node.js package (e.g. apt install nodejs) so root does not execute a user-owned ~/.nvm binary." >&2
  exit 1
fi

info() { printf '\n==> %s\n' "$*"; }

info "Building @server-manager/ufw-bridge as $TARGET_USER"
sudo -u "$TARGET_USER" env PATH="$(dirname "$NODE_BIN"):$PATH" npm run build -w @server-manager/ufw-bridge || {
  # Fallback if the user relies on nvm for npm/tsup during build
  sudo -u "$TARGET_USER" bash -lc 'export NVM_DIR="$HOME/.nvm"; [[ -s "$NVM_DIR/nvm.sh" ]] && . "$NVM_DIR/nvm.sh"; npm run build -w @server-manager/ufw-bridge'
}

BUNDLE_SRC="$REPO_ROOT/apps/ufw-bridge/dist/index.mjs"
if [[ ! -f "$BUNDLE_SRC" ]]; then
  echo "error: expected bundle at $BUNDLE_SRC was not produced" >&2
  exit 1
fi

info "Installing bridge bundle to /opt/server-manager-ufw/index.mjs (root:root)"
install -d -m 0755 -o root -g root /opt/server-manager-ufw
install -m 0644 -o root -g root "$BUNDLE_SRC" /opt/server-manager-ufw/index.mjs

info "Installing /etc/systemd/system/server-manager-ufw.service (group: $TARGET_GROUP)"
UNIT_SRC="$REPO_ROOT/deploy/server-manager-ufw.service"
UNIT_DST="/etc/systemd/system/server-manager-ufw.service"

sed \
  -e "s|__BRIDGE_GROUP__|${TARGET_GROUP}|g" \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  "$UNIT_SRC" > "$UNIT_DST"
chmod 0644 "$UNIT_DST"
chown root:root "$UNIT_DST"

info "Reloading systemd and starting server-manager-ufw.service"
systemctl daemon-reload
systemctl enable server-manager-ufw.service
systemctl restart server-manager-ufw.service

info "Done."
echo "Bridge status: systemctl status server-manager-ufw.service"
echo "Socket path:   /run/server-manager-ufw/ufw.sock (group: $TARGET_GROUP)"
