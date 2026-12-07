#!/usr/bin/env bash
#
# Uninstall the privileged Server-manager UFW bridge service from root.
#
#   sudo ./uninstall-ufw.sh
#
# Stops and disables server-manager-ufw.service, removes the systemd unit,
# removes /opt/server-manager-ufw, and cleans up /run/server-manager-ufw.
# Your system ufw package and firewall rules are left untouched.
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "error: run this script with sudo: sudo ./uninstall-ufw.sh" >&2
  exit 1
fi

SERVICE="server-manager-ufw.service"
UNIT_DST="/etc/systemd/system/$SERVICE"
INSTALL_DIR="/opt/server-manager-ufw"
RUNTIME_DIR="/run/server-manager-ufw"

info() { printf '\n==> %s\n' "$*"; }

if systemctl list-unit-files "$SERVICE" --no-legend 2>/dev/null | grep -q "^$SERVICE"; then
  info "Stopping and disabling $SERVICE"
  systemctl stop "$SERVICE" || true
  systemctl disable "$SERVICE" || true
fi

if [[ -f "$UNIT_DST" ]]; then
  info "Removing $UNIT_DST"
  rm -f "$UNIT_DST"
fi

info "Reloading systemd"
systemctl daemon-reload
systemctl reset-failed "$SERVICE" 2>/dev/null || true

if [[ -d "$INSTALL_DIR" ]]; then
  info "Removing $INSTALL_DIR"
  rm -rf "$INSTALL_DIR"
fi

if [[ -d "$RUNTIME_DIR" ]]; then
  info "Removing $RUNTIME_DIR"
  rm -rf "$RUNTIME_DIR"
fi

info "Done."
echo "Removed $SERVICE and $INSTALL_DIR. Your system ufw rules were not modified."
