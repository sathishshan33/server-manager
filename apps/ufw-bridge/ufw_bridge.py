#!/usr/bin/env python3
"""Privileged UFW bridge listening on a local Unix domain socket.

Runs as root under systemd (server-manager-ufw.service) and accepts
strictly validated newline-delimited JSON commands from server-manager.
Uses only the Python 3 standard library.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

SOCKET_PATH = os.environ.get("SERVER_MANAGER_UFW_SOCKET", "/run/server-manager-ufw/ufw.sock").strip()
MAX_LINE_BYTES = 32 * 1024
COMMAND_TIMEOUT_S = 15

UFW_CANDIDATES = ("/usr/sbin/ufw", "/usr/bin/ufw", "/sbin/ufw", "ufw")
VALID_POLICIES = {"allow", "deny", "reject"}
VALID_ACTIONS = {"allow", "deny", "reject", "limit"}
VALID_DIRECTIONS = {"in", "out", "route"}
VALID_PROTOCOLS = {"any", "tcp", "udp"}
VALID_LOGGING = {"off", "low", "medium", "high", "full"}

IFACE_RE = re.compile(r"^[a-zA-Z0-9_.:-]{1,32}$")
APP_PROFILE_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9 _.:+-]{0,63}$")
PORT_RE = re.compile(r"^(\d{1,5})(?::(\d{1,5}))?$")
RULE_LINE_RE = re.compile(
    r"^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)$",
    re.IGNORECASE,
)

_ufw_lock = threading.Lock()


class BridgeError(Exception):
    def __init__(self, message: str, code: str = "ufw_command_failed", status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


def resolve_ufw_binary() -> str:
    for candidate in UFW_CANDIDATES:
        if candidate == "ufw" or os.path.isfile(candidate):
            return candidate
    return "ufw"


def run_ufw(args: list[str]) -> str:
    binary = resolve_ufw_binary()
    env = {
        "PATH": "/usr/sbin:/sbin:/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }
    try:
        proc = subprocess.run(
            [binary, *args],
            shell=False,
            capture_output=True,
            text=True,
            timeout=COMMAND_TIMEOUT_S,
            env=env,
        )
    except FileNotFoundError as exc:
        raise BridgeError("ufw binary not found on this system", "ufw_not_installed", 501) from exc
    except subprocess.TimeoutExpired as exc:
        raise BridgeError(f"ufw {args[0] if args else ''} timed out", "ufw_timeout", 504) from exc

    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout or f"ufw exited with code {proc.returncode}").strip()
        raise BridgeError(msg, "ufw_command_failed", 400)
    return proc.stdout


def is_valid_address_or_cidr(value: str) -> bool:
    trimmed = value.strip()
    if trimmed == "" or trimmed.lower() == "any":
        return True
    try:
        ipaddress.ip_network(trimmed, strict=False)
        return True
    except ValueError:
        return False


def is_valid_port_or_range(value: str) -> bool:
    match = PORT_RE.match(value.strip())
    if not match:
        return False
    start = int(match.group(1))
    if start < 1 or start > 65535:
        return False
    if match.group(2) is not None:
        end = int(match.group(2))
        if end < 1 or end > 65535 or start >= end:
            return False
    return True


def normalize_policy(raw: str | None) -> str | None:
    if not raw:
        return None
    lower = raw.lower()
    return lower if lower in VALID_POLICIES else None


def normalize_logging(raw: str | None) -> str | None:
    if not raw:
        return None
    lower = raw.lower().strip()
    if lower == "off":
        return "off"
    match = re.match(r"^on\s*\((low|medium|high|full)\)$", lower)
    if match:
        return match.group(1)
    return lower if lower in VALID_LOGGING else None


def parse_ufw_app_list(output: str) -> list[str]:
    profiles: list[str] = []
    for line in output.splitlines():
        trimmed = line.strip()
        if not trimmed or trimmed.startswith("Available applications:"):
            continue
        profiles.append(trimmed)
    return profiles


def parse_ufw_numbered_rules(output: str) -> list[dict[str, Any]]:
    rules: list[dict[str, Any]] = []
    for raw_line in output.splitlines():
        line = raw_line.strip()
        match = RULE_LINE_RE.match(line)
        if not match:
            continue

        num = int(match.group(1))
        to_part = (match.group(2) or "").strip()
        action_word = (match.group(3) or "").upper()
        dir_word = (match.group(4) or "IN").upper()
        from_part = (match.group(5) or "").strip()

        comment: str | None = None
        comment_idx = from_part.find(" # ")
        if comment_idx != -1:
            comment = from_part[comment_idx + 3 :].strip() or None
            from_part = from_part[:comment_idx].strip()
        else:
            trailing = re.search(r"\s+#\s*(.+)$", from_part)
            if trailing:
                comment = trailing.group(1).strip() or None
                from_part = from_part[: trailing.start()].strip()

        from_part = re.sub(r"\s+\(out\)$", "", from_part, flags=re.IGNORECASE).strip()
        ipv6 = bool(re.search(r"\(v6\)", to_part, re.IGNORECASE) or re.search(r"\(v6\)", from_part, re.IGNORECASE))

        interface_in: str | None = None
        interface_out: str | None = None

        to_iface = re.search(r"\bon\s+([a-zA-Z0-9_.:-]+)$", to_part, re.IGNORECASE)
        if to_iface:
            if dir_word == "OUT":
                interface_out = to_iface.group(1)
            else:
                interface_in = to_iface.group(1)
            to_part = to_part[: to_iface.start()].strip()

        from_iface = re.search(r"\bon\s+([a-zA-Z0-9_.:-]+)$", from_part, re.IGNORECASE)
        if from_iface:
            if dir_word == "OUT":
                interface_out = from_iface.group(1)
            else:
                interface_in = from_iface.group(1)
            from_part = from_part[: from_iface.start()].strip()

        rules.append(
            {
                "number": num,
                "to": to_part,
                "action": action_word,
                "direction": "out" if dir_word == "OUT" else ("route" if dir_word == "FWD" else "in"),
                "from": from_part,
                "ipv6": ipv6,
                "interfaceIn": interface_in,
                "interfaceOut": interface_out,
                "comment": comment,
                "raw": line,
            }
        )
    return rules


def read_process_rss_bytes() -> int | None:
    try:
        status_text = Path("/proc/self/status").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    match = re.search(r"^VmRSS:\s*(\d+)\s+kB", status_text, re.IGNORECASE | re.MULTILINE)
    if not match:
        return None
    return int(match.group(1)) * 1024


def read_service_status() -> dict[str, Any]:
    ufw_installed = True
    ufw_active = False
    try:
        out = run_ufw(["status"])
        status_match = re.search(r"^Status:\s*(active|inactive)", out, re.IGNORECASE | re.MULTILINE)
        ufw_active = (status_match.group(1).lower() if status_match else "inactive") == "active"
    except BridgeError as exc:
        if exc.code == "ufw_not_installed":
            ufw_installed = False
        else:
            raise
    return {
        "pid": os.getpid(),
        "memoryBytes": read_process_rss_bytes(),
        "ufwInstalled": ufw_installed,
        "ufwActive": ufw_active,
    }


def read_status() -> dict[str, Any]:
    try:
        verbose = run_ufw(["status", "verbose"])
        numbered = run_ufw(["status", "numbered"])
        try:
            app_list = run_ufw(["app", "list"])
        except BridgeError:
            app_list = ""
    except BridgeError as exc:
        if exc.code == "ufw_not_installed":
            return {
                "installed": False,
                "active": False,
                "defaultIncoming": None,
                "defaultOutgoing": None,
                "defaultRouted": None,
                "logging": None,
                "rules": [],
                "appProfiles": [],
                "rawStatus": "",
            }
        raise

    status_match = re.search(r"^Status:\s*(active|inactive)", verbose, re.IGNORECASE | re.MULTILINE)
    active = (status_match.group(1).lower() if status_match else "inactive") == "active"

    logging_match = re.search(r"^Logging:\s*(.+)$", verbose, re.IGNORECASE | re.MULTILINE)
    logging_level = normalize_logging(logging_match.group(1).strip() if logging_match else None)

    default_incoming: str | None = None
    default_outgoing: str | None = None
    default_routed: str | None = None

    default_match = re.search(r"^Default:\s*(.+)$", verbose, re.IGNORECASE | re.MULTILINE)
    if default_match:
        for part in default_match.group(1).split(","):
            m = re.search(r"(allow|deny|reject|disabled)\s*\((incoming|outgoing|routed)\)", part, re.IGNORECASE)
            if not m:
                continue
            pol = normalize_policy(m.group(1))
            direction = m.group(2).lower()
            if direction == "incoming":
                default_incoming = pol
            elif direction == "outgoing":
                default_outgoing = pol
            elif direction == "routed":
                default_routed = pol

    return {
        "installed": True,
        "active": active,
        "defaultIncoming": default_incoming,
        "defaultOutgoing": default_outgoing,
        "defaultRouted": default_routed,
        "logging": logging_level,
        "rules": parse_ufw_numbered_rules(numbered) if active else [],
        "appProfiles": parse_ufw_app_list(app_list),
        "rawStatus": verbose.strip(),
    }


def validate_and_build_add_rule_args(payload: dict[str, Any]) -> list[str]:
    if not isinstance(payload, dict):
        raise BridgeError("Invalid rule payload", "validation_error", 400)

    action = payload.get("action")
    direction = payload.get("direction", "in")
    protocol = payload.get("protocol", "any")
    port = (payload.get("port") or "").strip() if isinstance(payload.get("port"), str) else ""
    from_ip = (payload.get("from") or "").strip() if isinstance(payload.get("from"), str) else ""
    to_ip = (payload.get("to") or "").strip() if isinstance(payload.get("to"), str) else ""
    iface = (payload.get("interfaceName") or "").strip() if isinstance(payload.get("interfaceName"), str) else ""
    app_profile = (payload.get("appProfile") or "").strip() if isinstance(payload.get("appProfile"), str) else ""
    comment = (payload.get("comment") or "").strip() if isinstance(payload.get("comment"), str) else ""
    insert_at = payload.get("insertAt")

    if action not in VALID_ACTIONS:
        raise BridgeError("Invalid rule action", "validation_error", 400)
    if direction not in VALID_DIRECTIONS:
        raise BridgeError("Invalid rule direction", "validation_error", 400)
    if protocol not in VALID_PROTOCOLS:
        raise BridgeError("Invalid protocol", "validation_error", 400)
    if port and not is_valid_port_or_range(port):
        raise BridgeError("Port must be 1-65535 or start:end range", "validation_error", 400)
    if from_ip and not is_valid_address_or_cidr(from_ip):
        raise BridgeError("Invalid source IP or CIDR", "validation_error", 400)
    if to_ip and not is_valid_address_or_cidr(to_ip):
        raise BridgeError("Invalid destination IP or CIDR", "validation_error", 400)
    if iface and not IFACE_RE.match(iface):
        raise BridgeError("Invalid network interface name", "validation_error", 400)
    if app_profile and not APP_PROFILE_RE.match(app_profile):
        raise BridgeError("Invalid application profile name", "validation_error", 400)
    if comment and (len(comment) > 128 or any(c in comment for c in ("\r", "\n", "\0"))):
        raise BridgeError("Invalid comment", "validation_error", 400)
    if insert_at is not None and (not isinstance(insert_at, int) or isinstance(insert_at, bool) or insert_at < 1 or insert_at > 10000):
        raise BridgeError("insertAt must be an integer between 1 and 10000", "validation_error", 400)
    if app_profile and port:
        raise BridgeError("Cannot specify both a port and an application profile", "validation_error", 400)
    if app_profile and protocol != "any":
        raise BridgeError('Protocol must be "any" when using an application profile', "validation_error", 400)
    if not (app_profile or port or from_ip or to_ip or iface):
        raise BridgeError("Specify at least a port, IP/CIDR, interface, or application profile", "validation_error", 400)

    args: list[str] = []
    if direction == "route":
        args.append("route")
    if insert_at is not None:
        args.extend(["insert", str(insert_at)])
    args.append(action)
    if direction != "route":
        args.append(direction)
    if iface:
        if direction == "route":
            args.extend(["in", "on", iface])
        else:
            args.extend(["on", iface])

    from_val = from_ip or "any"
    to_val = to_ip or "any"
    has_extended = bool(port or app_profile or from_val != "any" or to_val != "any" or protocol != "any")

    if has_extended:
        if from_val != "any" or to_val != "any" or port or app_profile:
            args.extend(["from", from_val])
            if to_val != "any":
                args.extend(["to", to_val])
            elif port or app_profile:
                args.extend(["to", "any"])
        if app_profile:
            args.extend(["app", app_profile])
        else:
            if port:
                args.extend(["port", port])
            if protocol != "any":
                args.extend(["proto", protocol])

    if comment:
        args.extend(["comment", comment])
    return args


def handle_request(req: dict[str, Any]) -> dict[str, Any]:
    action = req.get("action")
    with _ufw_lock:
        if action == "status":
            return read_status()
        if action == "service_status":
            return read_service_status()
        if action == "enable":
            run_ufw(["--force", "enable"])
            return read_status()
        if action == "reload":
            run_ufw(["reload"])
            return read_status()
        if action == "set_defaults":
            payload = req.get("payload")
            if not isinstance(payload, dict):
                raise BridgeError("Invalid defaults payload", "validation_error", 400)
            cmds: list[list[str]] = []
            for direction in ("incoming", "outgoing", "routed"):
                val = payload.get(direction)
                if val is not None:
                    if val not in VALID_POLICIES:
                        raise BridgeError(f"Invalid {direction} policy", "validation_error", 400)
                    cmds.append(["default", val, direction])
            logging_val = payload.get("logging")
            if logging_val is not None:
                if logging_val not in VALID_LOGGING:
                    raise BridgeError("Invalid logging level", "validation_error", 400)
                cmds.append(["logging", logging_val])
            if not cmds:
                raise BridgeError("At least one default policy or logging level must be provided", "validation_error", 400)
            for args in cmds:
                run_ufw(args)
            return read_status()
        if action == "add_rule":
            args = validate_and_build_add_rule_args(req.get("payload", {}))
            run_ufw(args)
            return read_status()
        if action == "delete_rule":
            payload = req.get("payload")
            num = payload.get("number") if isinstance(payload, dict) else None
            if not isinstance(num, int) or isinstance(num, bool) or num < 1 or num > 10000:
                raise BridgeError("Rule number must be a positive integer", "validation_error", 400)
            run_ufw(["--force", "delete", str(num)])
            return read_status()
        raise BridgeError("Unsupported action", "validation_error", 400)


def handle_connection(conn: socket.socket) -> None:
    with conn:
        buf = b""
        while True:
            chunk = conn.recv(4096)
            if not chunk:
                break
            buf += chunk
            if len(buf) > MAX_LINE_BYTES:
                resp = {
                    "id": "unknown",
                    "ok": False,
                    "error": {"code": "payload_too_large", "message": "Request exceeds maximum size", "statusCode": 413},
                }
                conn.sendall((json.dumps(resp) + "\n").encode("utf-8"))
                return
            while b"\n" in buf:
                line_bytes, buf = buf.split(b"\n", 1)
                line = line_bytes.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                req_id = "unknown"
                try:
                    req = json.loads(line)
                    if not isinstance(req, dict) or not isinstance(req.get("id"), str) or not req["id"]:
                        raise BridgeError("Missing request id", "validation_error", 400)
                    req_id = req["id"]
                    data = handle_request(req)
                    resp: dict[str, Any] = {"id": req_id, "ok": True, "data": data}
                except json.JSONDecodeError:
                    resp = {
                        "id": req_id,
                        "ok": False,
                        "error": {"code": "validation_error", "message": "Invalid JSON request", "statusCode": 400},
                    }
                except BridgeError as exc:
                    resp = {
                        "id": req_id,
                        "ok": False,
                        "error": {"code": exc.code, "message": exc.message if hasattr(exc, "message") else str(exc), "statusCode": exc.status_code},
                    }
                except Exception as exc:  # pragma: no cover
                    resp = {
                        "id": req_id,
                        "ok": False,
                        "error": {"code": "internal_error", "message": str(exc), "statusCode": 500},
                    }
                conn.sendall((json.dumps(resp) + "\n").encode("utf-8"))


def main() -> None:
    socket_path = Path(SOCKET_PATH)
    socket_path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(socket_path.parent, 0o750)
    if socket_path.exists():
        socket_path.unlink()

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(socket_path))
    os.chmod(socket_path, 0o660)
    srv.listen(32)
    print(f"[ufw-bridge] listening on {socket_path}", flush=True)

    stopping = False

    def shutdown(signum: int, _frame: Any) -> None:
        nonlocal stopping
        stopping = True
        print(f"[ufw-bridge] received signal {signum}, shutting down", flush=True)
        try:
            srv.close()
        except OSError:
            pass
        if socket_path.exists():
            try:
                socket_path.unlink()
            except OSError:
                pass
        sys.exit(0)

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    while not stopping:
        try:
            conn, _ = srv.accept()
        except OSError:
            break
        threading.Thread(target=handle_connection, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
