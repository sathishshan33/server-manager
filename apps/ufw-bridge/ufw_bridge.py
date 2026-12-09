#!/usr/bin/env python3
"""Privileged Linux Firewall Bridge listening on a local Unix domain socket.

Runs as root under systemd (server-manager-ufw.service) and provides:
- Unified read-only discovery across UFW, iptables, ip6tables, nftables, and Docker chains
- Plain-English rule explanations distinguishing verified facts from inferred impacts
- Dynamic network packet-flow modeling from active kernel rules and host interfaces
- Safe, validated, serialized mutations with pre-change snapshots for rollback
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
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SOCKET_PATH = os.environ.get("SERVER_MANAGER_UFW_SOCKET", "/run/server-manager-ufw/ufw.sock").strip()
MAX_LINE_BYTES = 256 * 1024
COMMAND_TIMEOUT_S = 15

UFW_CANDIDATES = ("/usr/sbin/ufw", "/usr/bin/ufw", "/sbin/ufw", "ufw")
IPTABLES_TABLES = ("filter", "nat", "mangle", "raw", "security")
VALID_POLICIES = {"allow", "deny", "reject"}
VALID_ACTIONS = {"allow", "deny", "reject", "limit"}
VALID_DIRECTIONS = {"in", "out", "route"}
VALID_PROTOCOLS = {"any", "tcp", "udp"}
VALID_LOGGING = {"off", "low", "medium", "high", "full"}

VALID_IPT_ACTIONS = {"ACCEPT", "DROP", "REJECT", "RETURN", "LOG"}
VALID_IPT_PROTOCOLS = {"all", "tcp", "udp", "icmp", "icmpv6"}
VALID_IPT_POLICY_CHAINS = {"INPUT", "FORWARD", "OUTPUT", "PREROUTING", "POSTROUTING"}
VALID_IPT_POLICIES = {"ACCEPT", "DROP"}
VALID_CTSTATES = {"NEW", "ESTABLISHED", "RELATED", "INVALID", "UNTRACKED"}

VALID_NFT_FAMILIES = {"ip", "ip6", "inet"}
VALID_NFT_ACTIONS = {"accept", "drop", "reject", "return"}
VALID_NFT_PROTOCOLS = {"tcp", "udp", "icmp", "icmpv6"}

IFACE_RE = re.compile(r"^[a-zA-Z0-9_.:-]{1,32}$")
CHAIN_RE = re.compile(r"^[a-zA-Z0-9_.:-]{1,64}$")
APP_PROFILE_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9 _.:+-]{0,63}$")
PORT_RE = re.compile(r"^(\d{1,5})(?::(\d{1,5}))?$")
RULE_LINE_RE = re.compile(
    r"^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)$",
    re.IGNORECASE,
)

_fw_lock = threading.Lock()
_SAFE_ENV = {
    "PATH": "/usr/sbin:/sbin:/usr/bin:/bin",
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8",
}


class BridgeError(Exception):
    def __init__(self, message: str, code: str = "firewall_command_failed", status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


def resolve_binary(candidates: tuple[str, ...], fallback: str) -> str:
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return fallback


def run_cmd(binary: str, args: list[str], stdin_text: str | None = None) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            [binary, *args],
            shell=False,
            input=stdin_text,
            capture_output=True,
            text=True,
            timeout=COMMAND_TIMEOUT_S,
            env=_SAFE_ENV,
        )
        return proc.returncode, proc.stdout, proc.stderr
    except FileNotFoundError as exc:
        raise BridgeError(f"{binary} binary not found on this system", "binary_not_installed", 501) from exc
    except subprocess.TimeoutExpired as exc:
        raise BridgeError(f"{binary} {' '.join(args[:2])} timed out", "command_timeout", 504) from exc


def run_ufw(args: list[str]) -> str:
    binary = resolve_binary(UFW_CANDIDATES, "ufw")
    code, stdout, stderr = run_cmd(binary, args)
    if code != 0:
        msg = (stderr or stdout or f"ufw exited with code {code}").strip()
        raise BridgeError(msg, "ufw_command_failed", 400)
    return stdout


def is_valid_address_or_cidr(value: str) -> bool:
    trimmed = value.strip()
    if trimmed == "" or trimmed.lower() in ("any", "0.0.0.0/0", "::/0"):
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
        ipv6 = bool(
            re.search(r"\(v6\)", to_part, re.IGNORECASE)
            or re.search(r"\(v6\)", from_part, re.IGNORECASE)
        )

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
        if exc.code == "binary_not_installed":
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
        if exc.code == "binary_not_installed":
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


def classify_origin(chain: str, action: str, comment: str | None, backend: str) -> tuple[str, str]:
    c_lower = (comment or "").lower()
    if "server-manager" in c_lower:
        return "server-manager", "Server Manager"

    if chain.startswith("DOCKER") or action.startswith("DOCKER"):
        if chain == "DOCKER-USER":
            return "docker", "Docker (DOCKER-USER)"
        return "docker", f"Docker ({chain})"

    if backend == "ufw" or chain.startswith("ufw-") or chain.startswith("ufw6-") or action.startswith("ufw-") or action.startswith("ufw6-"):
        return "ufw", f"UFW ({chain})" if backend != "ufw" else "UFW"

    for prefix, label in (
        ("LIBVIRT", "System (libvirt)"),
        ("f2b-", "System (fail2ban)"),
        ("ts-", "System (Tailscale)"),
        ("wg-", "System (WireGuard)"),
        ("KUBE-", "System (Kubernetes)"),
        ("CNI-", "System (CNI)"),
        ("cali-", "System (Calico)"),
    ):
        if chain.startswith(prefix) or action.startswith(prefix):
            return "system", label

    return "unknown", "Unknown"


def explain_rule(rule: dict[str, Any], chain_rules: list[dict[str, Any]]) -> dict[str, Any]:
    action = str(rule.get("action", "")).upper()
    chain = str(rule.get("chain", ""))
    table = str(rule.get("table", "filter"))
    proto = str(rule.get("protocol", "all"))
    src = str(rule.get("source", "0.0.0.0/0"))
    dst = str(rule.get("destination", "0.0.0.0/0"))
    dport = rule.get("destinationPort")
    sport = rule.get("sourcePort")
    in_iface = rule.get("inInterface")
    out_iface = rule.get("outInterface")
    ctstate = rule.get("ctstate")
    pos = rule.get("position")

    verified: list[str] = [
        f"Backend {rule['backend']} ({rule['family']}), table '{table}', chain '{chain}' at position #{pos}.",
        f"Matches protocol '{proto}' from source '{src}' to destination '{dst}'.",
    ]
    if dport:
        verified.append(f"Restricted to destination port(s): {dport}.")
    if sport:
        verified.append(f"Restricted to source port(s): {sport}.")
    if in_iface:
        verified.append(f"Applies to packets arriving on interface '{in_iface}'.")
    if out_iface:
        verified.append(f"Applies to packets leaving through interface '{out_iface}'.")
    if ctstate:
        verified.append(f"Connection tracking state filter: {ctstate}.")
    if rule.get("comment"):
        verified.append(f"Rule comment: \"{rule['comment']}\".")

    is_any_src = src in ("0.0.0.0/0", "::/0", "Anywhere", "Anywhere (v6)", "any")
    is_any_dst = dst in ("0.0.0.0/0", "::/0", "Anywhere", "Anywhere (v6)", "any")

    if action in ("DROP", "REJECT", "DENY"):
        verb = "drops (silently discards)" if action in ("DROP", "DENY") else "rejects (refuses with ICMP/RST)"
    elif action in ("ACCEPT", "ALLOW"):
        verb = "allows"
    elif action == "RETURN":
        verb = "returns control to the calling chain for"
    elif action == "LIMIT":
        verb = "rate-limits"
    elif action == "DNAT":
        verb = "rewrites destination IP/port (DNAT) for"
    elif action == "MASQUERADE":
        verb = "masquerades (NATs) source IP for"
    else:
        verb = f"jumps to '{action}' for"

    state_phrase = f"{ctstate.lower()} " if ctstate else ""
    proto_phrase = "all" if proto == "all" else proto.upper()
    iface_phrase = f" arriving via {in_iface}" if in_iface else (f" leaving via {out_iface}" if out_iface else "")
    port_phrase = f" on port {dport}" if dport else ""
    src_phrase = "any source" if is_any_src else src
    dst_phrase = "any destination" if is_any_dst else dst

    summary = f"This rule {verb} {state_phrase}{proto_phrase} traffic from {src_phrase} to {dst_phrase}{port_phrase}{iface_phrase}."

    inferred: list[str] = []
    docker_impact: str | None = None
    ssh_impact: str | None = None
    precedence_note: str | None = None

    is_docker_path = chain in ("DOCKER-USER", "DOCKER", "DOCKER-FORWARD") or (
        chain == "FORWARD" and ((in_iface or "").startswith(("docker", "br-")) or (out_iface or "").startswith(("docker", "br-")))
    )
    if is_docker_path and action in ("DROP", "REJECT", "DENY"):
        docker_impact = (
            f"Inferred: Because this {action} rule is in {chain}, it can block external or inter-network traffic "
            f"before it reaches Docker containers{f' on {in_iface}' if in_iface else ''}."
        )
        summary += " It may prevent external devices from reaching Docker containers."
        inferred.append(docker_impact)
    elif chain == "DOCKER-USER" and action in ("ACCEPT", "RETURN"):
        docker_impact = "Inferred: Permits matching forwarded traffic to continue into Docker's container routing chains."
        inferred.append(docker_impact)

    if action in ("DROP", "REJECT", "DENY") and chain in ("INPUT", "PREROUTING", "ufw-user-input"):
        if not dport or re.search(r"\b22\b", str(dport)):
            ssh_impact = (
                "Inferred: Could block SSH (port 22) if no earlier ACCEPT/ALLOW rule matches your SSH connection"
                + (f" on {in_iface}" if in_iface else "")
                + "."
            )
            inferred.append(ssh_impact)

    earlier_rules = [r for r in chain_rules if r.get("position", 0) < (pos or 0)]
    later_rules = [r for r in chain_rules if r.get("position", 0) > (pos or 0)]
    if earlier_rules:
        precedence_note = (
            f"Evaluated after {len(earlier_rules)} earlier rule(s) in {chain}; "
            f"if an earlier rule matches first, this rule is skipped. "
            f"Overrides {len(later_rules)} later rule(s) when matched."
        )
    elif later_rules:
        precedence_note = f"First rule in {chain}; evaluated before {len(later_rules)} subsequent rule(s)."
    else:
        precedence_note = f"Only rule in {chain}; falls through to chain policy if it does not match."

    return {
        "summary": summary,
        "verifiedFacts": verified,
        "inferredImpacts": inferred,
        "affectedTraffic": f"{proto_phrase}{port_phrase} ({ctstate or 'all states'})",
        "affectedNetworks": f"{src_phrase} -> {dst_phrase}",
        "affectedPorts": str(dport) if dport else ("All ports" if proto in ("tcp", "udp", "all") else "N/A"),
        "dockerImpact": docker_impact,
        "sshImpact": ssh_impact,
        "precedenceNote": precedence_note,
    }


def read_interfaces() -> list[dict[str, Any]]:
    interfaces: list[dict[str, Any]] = []
    try:
        code, stdout, _ = run_cmd("ip", ["-j", "addr"])
        if code == 0 and stdout.strip():
            data = json.loads(stdout)
            for item in data:
                addrs = []
                for addr_info in item.get("addr_info", []):
                    local = addr_info.get("local")
                    prefix = addr_info.get("prefixlen")
                    if local:
                        addrs.append(f"{local}/{prefix}" if prefix is not None else local)
                ifname = item.get("ifname", "")
                kind = "docker" if ifname.startswith(("docker", "br-", "veth")) else ("loopback" if ifname == "lo" else "host")
                interfaces.append(
                    {
                        "name": ifname,
                        "state": str(item.get("operstate", "unknown")).lower(),
                        "addresses": addrs,
                        "kind": kind,
                    }
                )
            return interfaces
    except Exception:
        pass

    try:
        for entry in sorted(Path("/sys/class/net").iterdir()):
            state = "unknown"
            try:
                state = (entry / "operstate").read_text(encoding="utf-8").strip().lower()
            except OSError:
                pass
            name = entry.name
            kind = "docker" if name.startswith(("docker", "br-", "veth")) else ("loopback" if name == "lo" else "host")
            interfaces.append({"name": name, "state": state, "addresses": [], "kind": kind})
    except OSError:
        pass
    return interfaces


def detect_iptables_mode() -> tuple[bool, str | None]:
    try:
        code, stdout, _ = run_cmd("iptables", ["-V"])
        if code != 0:
            return False, None
        lower = stdout.lower()
        if "nf_tables" in lower:
            return True, "nf_tables"
        if "legacy" in lower:
            return True, "legacy"
        return True, "unknown"
    except BridgeError:
        return False, None


def parse_iptables_table(binary: str, family: str, table: str, persistent_lines: set[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    code, stdout, _ = run_cmd(binary, ["-t", table, "-L", "-v", "-n", "-x", "--line-numbers"])
    if code != 0:
        return [], []

    chains: list[dict[str, Any]] = []
    rules: list[dict[str, Any]] = []
    current_chain: dict[str, Any] | None = None
    chain_rules_map: dict[str, list[dict[str, Any]]] = {}

    for raw_line in stdout.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        chain_policy_match = re.match(
            r"^Chain\s+(\S+)\s+\(policy\s+(\S+)\s+(\d+)\s+packets,\s+(\d+)\s+bytes\)",
            line,
        )
        if chain_policy_match:
            name = chain_policy_match.group(1)
            origin, _ = classify_origin(name, "", None, binary)
            current_chain = {
                "backend": binary,
                "family": family,
                "table": table,
                "name": name,
                "policy": chain_policy_match.group(2),
                "hook": name.lower() if name in ("PREROUTING", "INPUT", "FORWARD", "OUTPUT", "POSTROUTING") else None,
                "priority": None,
                "packets": int(chain_policy_match.group(3)),
                "bytes": int(chain_policy_match.group(4)),
                "references": None,
                "origin": origin,
                "isDockerManaged": name.startswith("DOCKER") and name != "DOCKER-USER",
                "isDockerUser": name == "DOCKER-USER",
                "ruleCount": 0,
            }
            chains.append(current_chain)
            chain_rules_map[name] = []
            continue

        chain_ref_match = re.match(r"^Chain\s+(\S+)\s+\((\d+)\s+references\)", line)
        if chain_ref_match:
            name = chain_ref_match.group(1)
            origin, _ = classify_origin(name, "", None, binary)
            current_chain = {
                "backend": binary,
                "family": family,
                "table": table,
                "name": name,
                "policy": None,
                "hook": None,
                "priority": None,
                "packets": None,
                "bytes": None,
                "references": int(chain_ref_match.group(2)),
                "origin": origin,
                "isDockerManaged": name.startswith("DOCKER") and name != "DOCKER-USER",
                "isDockerUser": name == "DOCKER-USER",
                "ruleCount": 0,
            }
            chains.append(current_chain)
            chain_rules_map[name] = []
            continue

        if line.startswith("num ") or line.startswith("pkts "):
            continue

        if current_chain is None:
            continue

        parts = line.split(None, 9)
        if len(parts) < 9 or not parts[0].isdigit():
            continue

        num = int(parts[0])
        pkts = int(parts[1]) if parts[1].isdigit() else None
        byt = int(parts[2]) if parts[2].isdigit() else None
        target = parts[3]
        prot = parts[4]
        # iptables -v -n -x --line-numbers: num pkts bytes target prot opt in out source destination [extra]
        # Note: ip6tables omits 'opt', so check column count carefully
        if binary == "ip6tables":
            # num pkts bytes target prot in out source destination [extra]
            in_iface = None if parts[5] == "*" else parts[5]
            out_iface = None if parts[6] == "*" else parts[6]
            src = parts[7]
            dst = parts[8]
            extra = parts[9] if len(parts) > 9 else ""
        else:
            # num pkts bytes target prot opt in out source destination [extra]
            parts11 = line.split(None, 10)
            if len(parts11) < 10:
                continue
            in_iface = None if parts11[6] == "*" else parts11[6]
            out_iface = None if parts11[7] == "*" else parts11[7]
            src = parts11[8]
            dst = parts11[9]
            extra = parts11[10] if len(parts11) > 10 else ""

        comment_match = re.search(r"/\*\s*(.*?)\s*\*/", extra)
        comment = comment_match.group(1).strip() if comment_match else None

        dport_match = re.search(r"\bdpts?:(\S+)", extra)
        sport_match = re.search(r"\bspts?:(\S+)", extra)
        ctstate_match = re.search(r"\b(?:ctstate|state)\s+([A-Z,]+)", extra)

        origin, origin_label = classify_origin(current_chain["name"], target, comment, binary)
        is_persistent: bool | None = None
        if origin == "ufw" and persistent_lines:
            is_persistent = True
        elif origin == "docker":
            is_persistent = False

        rule_obj: dict[str, Any] = {
            "id": f"{binary}:{table}:{current_chain['name']}:{num}",
            "backend": binary,
            "family": family,
            "table": table,
            "chain": current_chain["name"],
            "position": num,
            "handle": None,
            "action": target,
            "protocol": prot,
            "source": src,
            "destination": dst,
            "sourcePort": sport_match.group(1) if sport_match else None,
            "destinationPort": dport_match.group(1) if dport_match else None,
            "inInterface": in_iface,
            "outInterface": out_iface,
            "ctstate": ctstate_match.group(1) if ctstate_match else None,
            "packets": pkts,
            "bytes": byt,
            "comment": comment,
            "active": True,
            "persistent": is_persistent,
            "origin": origin,
            "originLabel": origin_label,
            "mirroredFrom": None,
            "raw": line,
            "extra": extra,
        }
        current_chain["ruleCount"] += 1
        chain_rules_map[current_chain["name"]].append(rule_obj)
        rules.append(rule_obj)

    for ch_rules in chain_rules_map.values():
        for r in ch_rules:
            r["explanation"] = explain_rule(r, ch_rules)

    return chains, rules


def parse_nft_ruleset(iptables_mode: str | None) -> tuple[bool, bool, list[dict[str, Any]], list[dict[str, Any]]]:
    try:
        code, stdout, _ = run_cmd("nft", ["-j", "list", "ruleset"])
    except BridgeError:
        return False, False, [], []

    if code != 0 or not stdout.strip():
        return True, False, [], []

    try:
        parsed = json.loads(stdout)
    except json.JSONDecodeError:
        return True, False, [], []

    nft_items = parsed.get("nftables", [])
    chains: list[dict[str, Any]] = []
    rules: list[dict[str, Any]] = []
    chain_index: dict[tuple[str, str, str], dict[str, Any]] = {}
    chain_rules_map: dict[tuple[str, str, str], list[dict[str, Any]]] = {}

    for item in nft_items:
        if "chain" in item:
            ch = item["chain"]
            fam = ch.get("family", "inet")
            tbl = ch.get("table", "")
            name = ch.get("name", "")
            origin, _ = classify_origin(name, "", None, "nftables")
            c_obj = {
                "backend": "nftables",
                "family": fam,
                "table": tbl,
                "name": name,
                "policy": ch.get("policy", "").upper() if ch.get("policy") else None,
                "hook": ch.get("hook"),
                "priority": ch.get("prio"),
                "packets": None,
                "bytes": None,
                "references": None,
                "origin": origin,
                "isDockerManaged": name.startswith("DOCKER") and name != "DOCKER-USER",
                "isDockerUser": name == "DOCKER-USER",
                "ruleCount": 0,
            }
            chains.append(c_obj)
            chain_index[(fam, tbl, name)] = c_obj
            chain_rules_map[(fam, tbl, name)] = []

    for item in nft_items:
        if "rule" not in item:
            continue
        r = item["rule"]
        fam = r.get("family", "inet")
        tbl = r.get("table", "")
        ch_name = r.get("chain", "")
        handle = r.get("handle")
        exprs = r.get("expr", [])
        comment = r.get("comment")

        action = "CONTINUE"
        proto = "all"
        src = "any"
        dst = "any"
        dport: str | None = None
        sport: str | None = None
        in_iface: str | None = None
        out_iface: str | None = None
        ctstate: str | None = None
        pkts: int | None = None
        byt: int | None = None

        for expr in exprs:
            if not isinstance(expr, dict):
                continue
            if "accept" in expr:
                action = "ACCEPT"
            elif "drop" in expr:
                action = "DROP"
            elif "reject" in expr:
                action = "REJECT"
            elif "return" in expr:
                action = "RETURN"
            elif "jump" in expr:
                action = expr["jump"].get("target", "JUMP")
            elif "goto" in expr:
                action = expr["goto"].get("target", "GOTO")
            elif "counter" in expr and isinstance(expr["counter"], dict):
                pkts = expr["counter"].get("packets")
                byt = expr["counter"].get("bytes")
            elif "match" in expr and isinstance(expr["match"], dict):
                left = expr["match"].get("left", {})
                right = expr["match"].get("right")
                if isinstance(left, dict) and "payload" in left:
                    pl = left["payload"]
                    field = pl.get("field")
                    pl_proto = pl.get("protocol")
                    if pl_proto in ("tcp", "udp", "icmp", "icmpv6"):
                        proto = pl_proto
                    if field == "saddr":
                        src = str(right)
                    elif field == "daddr":
                        dst = str(right)
                    elif field == "dport":
                        dport = str(right)
                    elif field == "sport":
                        sport = str(right)
                elif isinstance(left, dict) and "meta" in left:
                    key = left["meta"].get("key")
                    if key in ("iifname", "iif"):
                        in_iface = str(right)
                    elif key in ("oifname", "oif"):
                        out_iface = str(right)
                    elif key == "l4proto":
                        proto = str(right)
                elif isinstance(left, dict) and "ct" in left:
                    if left["ct"].get("key") == "state":
                        ctstate = ",".join(right) if isinstance(right, list) else str(right)

        key = (fam, tbl, ch_name)
        pos = len(chain_rules_map.get(key, [])) + 1
        origin, origin_label = classify_origin(ch_name, action, comment, "nftables")
        mirrored_from: str | None = None
        if iptables_mode == "nf_tables" and fam in ("ip", "ip6") and tbl in IPTABLES_TABLES:
            ipt_bin = "iptables" if fam == "ip" else "ip6tables"
            mirrored_from = f"iptables-nft translation of {ipt_bin} {tbl}"

        rule_obj: dict[str, Any] = {
            "id": f"nft:{fam}:{tbl}:{ch_name}:{handle or pos}",
            "backend": "nftables",
            "family": "ipv4" if fam == "ip" else ("ipv6" if fam == "ip6" else ("inet" if fam == "inet" else "other")),
            "table": f"{fam}/{tbl}",
            "chain": ch_name,
            "position": pos,
            "handle": handle,
            "action": action,
            "protocol": proto,
            "source": src,
            "destination": dst,
            "sourcePort": sport,
            "destinationPort": dport,
            "inInterface": in_iface,
            "outInterface": out_iface,
            "ctstate": ctstate,
            "packets": pkts,
            "bytes": byt,
            "comment": comment,
            "active": True,
            "persistent": None,
            "origin": origin,
            "originLabel": origin_label,
            "mirroredFrom": mirrored_from,
            "raw": json.dumps(exprs),
            "extra": f"handle {handle}" if handle is not None else "",
        }
        if key in chain_index:
            chain_index[key]["ruleCount"] += 1
        chain_rules_map.setdefault(key, []).append(rule_obj)
        rules.append(rule_obj)

    for ch_rules in chain_rules_map.values():
        for r in ch_rules:
            r["explanation"] = explain_rule(r, ch_rules)

    return True, len(chains) > 0, chains, rules


def build_network_flow(
    interfaces: list[dict[str, Any]],
    chains: list[dict[str, Any]],
    rules: list[dict[str, Any]],
) -> dict[str, Any]:
    host_ifaces = [i["name"] for i in interfaces if i["kind"] == "host"]
    primary_iface = host_ifaces[0] if host_ifaces else "eth0"

    dnat_ports: list[dict[str, str]] = []
    for r in rules:
        if r["backend"] == "iptables" and r["table"] == "nat" and r["action"] == "DNAT":
            to_m = re.search(r"to:([0-9.]+):(\d+)", r.get("extra", ""))
            if to_m:
                dnat_ports.append(
                    {
                        "protocol": r["protocol"],
                        "hostPort": r.get("destinationPort") or "*",
                        "containerIp": to_m.group(1),
                        "containerPort": to_m.group(2),
                    }
                )

    def stage_highlights(chain_name: str, table_name: str = "filter") -> list[dict[str, Any]]:
        matched = [
            r
            for r in rules
            if r["backend"] in ("iptables", "ip6tables")
            and r["table"] == table_name
            and r["chain"] == chain_name
        ]
        return [
            {
                "id": r["id"],
                "action": r["action"],
                "summary": r["explanation"]["summary"],
                "origin": r["origin"],
                "packets": r["packets"],
            }
            for r in matched[:5]
        ]

    def find_policy(chain_name: str, table_name: str = "filter") -> str | None:
        for ch in chains:
            if ch["backend"] == "iptables" and ch["table"] == table_name and ch["name"] == chain_name:
                return ch["policy"]
        return None

    docker_user_rules = [
        r for r in rules if r["backend"] == "iptables" and r["table"] == "filter" and r["chain"] == "DOCKER-USER"
    ]
    docker_user_blocks = [r for r in docker_user_rules if r["action"] in ("DROP", "REJECT")]
    docker_rules = [
        r for r in rules if r["backend"] == "iptables" and r["table"] == "filter" and r["chain"] == "DOCKER"
    ]
    input_rules = [
        r for r in rules if r["backend"] == "iptables" and r["table"] == "filter" and r["chain"] in ("INPUT", "ufw-user-input")
    ]

    blocking_alerts: list[str] = []
    for br in docker_user_blocks:
        iface_txt = f" on {br['inInterface']}" if br["inInterface"] else ""
        port_txt = f" port {br['destinationPort']}" if br["destinationPort"] else ""
        blocking_alerts.append(
            f"DOCKER-USER #{br['position']}: {br['action']} {br['protocol']}{port_txt}{iface_txt} ({br['source']} -> {br['destination']})"
        )

    nodes: list[dict[str, Any]] = [
        {
            "id": "external",
            "title": "External / LAN Client",
            "subtitle": "Incoming packets from network",
            "kind": "source",
            "tone": "neutral",
            "highlights": [],
        },
        {
            "id": "iface",
            "title": f"Host Interface ({primary_iface})",
            "subtitle": ", ".join(host_ifaces) if host_ifaces else "No host interfaces detected",
            "kind": "interface",
            "tone": "neutral",
            "highlights": [],
        },
        {
            "id": "prerouting",
            "title": "PREROUTING (nat)",
            "subtitle": f"{len(dnat_ports)} Docker DNAT port mapping(s)" if dnat_ports else "Routing & DNAT lookup",
            "kind": "chain",
            "tone": "neutral",
            "policy": find_policy("PREROUTING", "nat"),
            "ruleCount": len([r for r in rules if r["backend"] == "iptables" and r["table"] == "nat" and r["chain"] == "PREROUTING"]),
            "highlights": stage_highlights("PREROUTING", "nat"),
        },
        {
            "id": "input",
            "title": "INPUT (Host Services)",
            "subtitle": "SSH, Server Manager, local ports",
            "kind": "chain",
            "tone": "allow" if find_policy("INPUT") == "ACCEPT" else "warn",
            "policy": find_policy("INPUT"),
            "ruleCount": len(input_rules),
            "highlights": stage_highlights("ufw-user-input", "filter") or stage_highlights("INPUT", "filter"),
        },
        {
            "id": "forward",
            "title": "FORWARD (Routed / Docker)",
            "subtitle": "Packets destined for containers or other interfaces",
            "kind": "chain",
            "tone": "warn" if find_policy("FORWARD") == "DROP" else "neutral",
            "policy": find_policy("FORWARD"),
            "ruleCount": len([r for r in rules if r["backend"] == "iptables" and r["table"] == "filter" and r["chain"] == "FORWARD"]),
            "highlights": stage_highlights("FORWARD", "filter"),
        },
        {
            "id": "docker_user",
            "title": "DOCKER-USER",
            "subtitle": f"{len(docker_user_blocks)} blocking rule(s)" if docker_user_blocks else "User-controlled Docker filter",
            "kind": "decision",
            "tone": "block" if docker_user_blocks else "allow",
            "ruleCount": len(docker_user_rules),
            "highlights": stage_highlights("DOCKER-USER", "filter"),
        },
        {
            "id": "docker_chain",
            "title": "DOCKER Chain & Containers",
            "subtitle": f"{len(docker_rules)} container allow rule(s)" if docker_rules else "Docker bridge (docker0 / br-*)",
            "kind": "target",
            "tone": "allow" if docker_rules and not docker_user_blocks else "neutral",
            "ruleCount": len(docker_rules),
            "highlights": stage_highlights("DOCKER", "filter"),
        },
    ]

    edges = [
        {"from": "external", "to": "iface"},
        {"from": "iface", "to": "prerouting"},
        {"from": "prerouting", "to": "input", "label": "To Host"},
        {"from": "prerouting", "to": "forward", "label": "Forwarded / Docker DNAT"},
        {"from": "forward", "to": "docker_user"},
        {"from": "docker_user", "to": "docker_chain", "label": "ACCEPT / RETURN"},
    ]

    return {
        "nodes": nodes,
        "edges": edges,
        "dockerPublishedPorts": dnat_ports[:20],
        "blockingAlerts": blocking_alerts,
    }


def discover_all() -> dict[str, Any]:
    ufw_data = read_status()
    interfaces = read_interfaces()
    ipt_installed, ipt_mode = detect_iptables_mode()

    ip6_installed = False
    try:
        code, _, _ = run_cmd("ip6tables", ["-V"])
        ip6_installed = code == 0
    except BridgeError:
        pass

    persistent_lines: set[str] = set()
    persistence_notes: list[str] = []
    for p in ("/etc/ufw/user.rules", "/etc/ufw/user6.rules"):
        try:
            text = Path(p).read_text(encoding="utf-8", errors="replace")
            for ln in text.splitlines():
                if ln.startswith("-A "):
                    persistent_lines.add(ln)
            persistence_notes.append(f"UFW persistent rules loaded from {p}.")
        except OSError:
            pass

    all_chains: list[dict[str, Any]] = []
    all_rules: list[dict[str, Any]] = []
    tables_available: list[str] = []

    if ipt_installed:
        for table in IPTABLES_TABLES:
            ch, rl = parse_iptables_table("iptables", "ipv4", table, persistent_lines)
            if ch:
                tables_available.append(table)
                all_chains.extend(ch)
                all_rules.extend(rl)

    if ip6_installed:
        for table in IPTABLES_TABLES:
            ch6, rl6 = parse_iptables_table("ip6tables", "ipv6", table, persistent_lines)
            if ch6:
                all_chains.extend(ch6)
                all_rules.extend(rl6)

    nft_installed, nft_active, nft_chains, nft_rules = parse_nft_ruleset(ipt_mode)
    all_chains.extend(nft_chains)
    all_rules.extend(nft_rules)

    # Also include high-level UFW rules as unified entries clearly annotated
    for ufw_rule in ufw_data.get("rules", []):
        family = "ipv6" if ufw_rule["ipv6"] else "ipv4"
        unified_ufw: dict[str, Any] = {
            "id": f"ufw:{ufw_rule['number']}",
            "backend": "ufw",
            "family": family,
            "table": "ufw",
            "chain": f"ufw-{ufw_rule['direction']}",
            "position": ufw_rule["number"],
            "handle": None,
            "action": ufw_rule["action"],
            "protocol": "any",
            "source": ufw_rule["from"],
            "destination": "Anywhere",
            "sourcePort": None,
            "destinationPort": ufw_rule["to"],
            "inInterface": ufw_rule["interfaceIn"],
            "outInterface": ufw_rule["interfaceOut"],
            "ctstate": None,
            "packets": None,
            "bytes": None,
            "comment": ufw_rule["comment"],
            "active": ufw_data["active"],
            "persistent": True,
            "origin": "ufw",
            "originLabel": "UFW",
            "mirroredFrom": "UFW compiles into iptables/nftables ufw-user-* chains",
            "raw": ufw_rule["raw"],
            "extra": "",
        }
        unified_ufw["explanation"] = explain_rule(unified_ufw, [])
        all_rules.append(unified_ufw)

    docker_chains = sorted({c["name"] for c in all_chains if c["name"].startswith("DOCKER")})
    docker_user_rules = [r for r in all_rules if r["chain"] == "DOCKER-USER" and r["backend"] in ("iptables", "ip6tables")]
    docker_user_blocking = [r for r in docker_user_rules if r["action"] in ("DROP", "REJECT")]
    docker_warnings: list[str] = []
    if docker_user_blocking:
        docker_warnings.append(
            f"Detected {len(docker_user_blocking)} blocking rule(s) in DOCKER-USER that may drop container traffic."
        )
    if ipt_mode == "nf_tables" and nft_active:
        persistence_notes.append(
            "iptables uses nf_tables backend: ip/ip6 tables in nftables reflect iptables rules."
        )

    network_flow = build_network_flow(interfaces, all_chains, all_rules)

    return {
        "discoveredAt": datetime.now(timezone.utc).isoformat(),
        "capabilities": {
            "ufwInstalled": ufw_data["installed"],
            "ufwActive": ufw_data["active"],
            "iptablesInstalled": ipt_installed,
            "iptablesMode": ipt_mode,
            "ip6tablesInstalled": ip6_installed,
            "nftablesInstalled": nft_installed,
            "nftablesActive": nft_active,
            "dockerDetected": len(docker_chains) > 0,
            "tablesAvailable": tables_available,
            "interfaces": interfaces,
            "persistenceNotes": persistence_notes,
        },
        "ufw": ufw_data,
        "chains": all_chains,
        "rules": all_rules,
        "networkFlow": network_flow,
        "dockerSummary": {
            "detected": len(docker_chains) > 0,
            "dockerUserRules": len(docker_user_rules),
            "dockerUserBlockingRules": len(docker_user_blocking),
            "dockerManagedChains": docker_chains,
            "warnings": docker_warnings,
        },
    }


def capture_snapshot() -> dict[str, Any]:
    ipt_save: str | None = None
    ip6_save: str | None = None
    try:
        c, out, _ = run_cmd("iptables-save", [])
        if c == 0:
            ipt_save = out
    except BridgeError:
        pass
    try:
        c6, out6, _ = run_cmd("ip6tables-save", [])
        if c6 == 0:
            ip6_save = out6
    except BridgeError:
        pass
    return {
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "iptablesSave": ipt_save,
        "ip6tablesSave": ip6_save,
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


def build_iptables_rule_spec(payload: dict[str, Any]) -> tuple[str, str, str, list[str]]:
    family = payload.get("family", "ipv4")
    table = payload.get("table", "filter")
    chain = payload.get("chain", "")
    action = payload.get("action", "")
    protocol = payload.get("protocol", "all")
    src = (payload.get("source") or "").strip() if isinstance(payload.get("source"), str) else ""
    dst = (payload.get("destination") or "").strip() if isinstance(payload.get("destination"), str) else ""
    sport = (payload.get("sourcePort") or "").strip() if isinstance(payload.get("sourcePort"), str) else ""
    dport = (payload.get("destinationPort") or "").strip() if isinstance(payload.get("destinationPort"), str) else ""
    in_iface = (payload.get("inInterface") or "").strip() if isinstance(payload.get("inInterface"), str) else ""
    out_iface = (payload.get("outInterface") or "").strip() if isinstance(payload.get("outInterface"), str) else ""
    ctstate = (payload.get("ctstate") or "").strip() if isinstance(payload.get("ctstate"), str) else ""
    comment = (payload.get("comment") or "").strip() if isinstance(payload.get("comment"), str) else ""

    if family not in ("ipv4", "ipv6"):
        raise BridgeError("Invalid family", "validation_error", 400)
    if table not in IPTABLES_TABLES:
        raise BridgeError("Invalid iptables table", "validation_error", 400)
    if not isinstance(chain, str) or not CHAIN_RE.match(chain):
        raise BridgeError("Invalid chain name", "validation_error", 400)
    if action not in VALID_IPT_ACTIONS:
        raise BridgeError("Invalid action", "validation_error", 400)
    if protocol not in VALID_IPT_PROTOCOLS:
        raise BridgeError("Invalid protocol", "validation_error", 400)
    if (sport or dport) and protocol not in ("tcp", "udp"):
        raise BridgeError("Ports require protocol 'tcp' or 'udp'", "validation_error", 400)
    if sport and not is_valid_port_or_range(sport):
        raise BridgeError("Invalid source port", "validation_error", 400)
    if dport and not is_valid_port_or_range(dport):
        raise BridgeError("Invalid destination port", "validation_error", 400)
    if src and not is_valid_address_or_cidr(src):
        raise BridgeError("Invalid source IP/CIDR", "validation_error", 400)
    if dst and not is_valid_address_or_cidr(dst):
        raise BridgeError("Invalid destination IP/CIDR", "validation_error", 400)
    if in_iface and not IFACE_RE.match(in_iface):
        raise BridgeError("Invalid input interface", "validation_error", 400)
    if out_iface and not IFACE_RE.match(out_iface):
        raise BridgeError("Invalid output interface", "validation_error", 400)
    if ctstate:
        states = [s.strip().upper() for s in ctstate.split(",") if s.strip()]
        if not states or any(s not in VALID_CTSTATES for s in states):
            raise BridgeError("Invalid ctstate", "validation_error", 400)
        ctstate = ",".join(states)
    if comment and (len(comment) > 128 or any(c in comment for c in ("\r", "\n", "\0"))):
        raise BridgeError("Invalid comment", "validation_error", 400)

    binary = "iptables" if family == "ipv4" else "ip6tables"
    spec: list[str] = []
    if protocol != "all":
        spec.extend(["-p", protocol])
    if src and src.lower() not in ("any", "0.0.0.0/0", "::/0"):
        spec.extend(["-s", src])
    if dst and dst.lower() not in ("any", "0.0.0.0/0", "::/0"):
        spec.extend(["-d", dst])
    if in_iface:
        spec.extend(["-i", in_iface])
    if out_iface:
        spec.extend(["-o", out_iface])
    if sport:
        spec.extend(["--sport", sport])
    if dport:
        spec.extend(["--dport", dport])
    if ctstate:
        spec.extend(["-m", "conntrack", "--ctstate", ctstate])
    if comment:
        spec.extend(["-m", "comment", "--comment", comment])
    spec.extend(["-j", action])
    return binary, table, chain, spec


def run_iptables_mutation(binary: str, args: list[str]) -> None:
    code, stdout, stderr = run_cmd(binary, args)
    if code != 0:
        msg = (stderr or stdout or f"{binary} exited with code {code}").strip()
        raise BridgeError(msg, "iptables_command_failed", 400)


def handle_iptables_move(payload: dict[str, Any]) -> None:
    family = payload.get("family", "ipv4")
    table = payload.get("table", "filter")
    chain = payload.get("chain", "")
    from_pos = payload.get("fromPosition")
    to_pos = payload.get("toPosition")

    if family not in ("ipv4", "ipv6") or table not in IPTABLES_TABLES or not CHAIN_RE.match(str(chain)):
        raise BridgeError("Invalid move parameters", "validation_error", 400)
    if not isinstance(from_pos, int) or not isinstance(to_pos, int) or from_pos < 1 or to_pos < 1 or from_pos == to_pos:
        raise BridgeError("Invalid rule positions", "validation_error", 400)

    binary = "iptables" if family == "ipv4" else "ip6tables"
    code, stdout, stderr = run_cmd(binary, ["-t", table, "-S", chain])
    if code != 0:
        raise BridgeError((stderr or stdout or "Failed to read chain").strip(), "iptables_command_failed", 400)

    rule_lines = [ln for ln in stdout.splitlines() if ln.startswith(f"-A {chain} ")]
    if from_pos > len(rule_lines) or to_pos > len(rule_lines):
        raise BridgeError("Rule position out of range", "validation_error", 400)

    import shlex

    target_line = rule_lines[from_pos - 1]
    tokens = shlex.split(target_line)
    # tokens[0] == "-A", tokens[1] == chain, rest is exact rule spec
    spec_tokens = tokens[2:]

    # Delete original first, then insert at target index (adjusted since we deleted from_pos)
    run_iptables_mutation(binary, ["-t", table, "-D", chain, str(from_pos)])
    try:
        run_iptables_mutation(binary, ["-t", table, "-I", chain, str(to_pos), *spec_tokens])
    except Exception:
        # Roll back if insert fails
        run_cmd(binary, ["-t", table, "-I", chain, str(from_pos), *spec_tokens])
        raise


def handle_nft_add(payload: dict[str, Any]) -> None:
    family = payload.get("family")
    table = payload.get("table", "")
    chain = payload.get("chain", "")
    action = payload.get("action")
    protocol = payload.get("protocol")
    src = (payload.get("source") or "").strip() if isinstance(payload.get("source"), str) else ""
    dst = (payload.get("destination") or "").strip() if isinstance(payload.get("destination"), str) else ""
    dport = (payload.get("destinationPort") or "").strip() if isinstance(payload.get("destinationPort"), str) else ""
    in_iface = (payload.get("inInterface") or "").strip() if isinstance(payload.get("inInterface"), str) else ""
    out_iface = (payload.get("outInterface") or "").strip() if isinstance(payload.get("outInterface"), str) else ""
    ctstate = (payload.get("ctstate") or "").strip() if isinstance(payload.get("ctstate"), str) else ""
    comment = (payload.get("comment") or "").strip() if isinstance(payload.get("comment"), str) else ""

    if family not in VALID_NFT_FAMILIES:
        raise BridgeError("Invalid nftables family", "validation_error", 400)
    if not CHAIN_RE.match(str(table)) or not CHAIN_RE.match(str(chain)):
        raise BridgeError("Invalid nftables table or chain", "validation_error", 400)
    if action not in VALID_NFT_ACTIONS:
        raise BridgeError("Invalid nftables action", "validation_error", 400)
    if protocol and protocol not in VALID_NFT_PROTOCOLS:
        raise BridgeError("Invalid protocol", "validation_error", 400)
    if dport and protocol not in ("tcp", "udp"):
        raise BridgeError("Destination port requires protocol 'tcp' or 'udp'", "validation_error", 400)
    if dport and not is_valid_port_or_range(dport):
        raise BridgeError("Invalid destination port", "validation_error", 400)
    if src and not is_valid_address_or_cidr(src):
        raise BridgeError("Invalid source IP/CIDR", "validation_error", 400)
    if dst and not is_valid_address_or_cidr(dst):
        raise BridgeError("Invalid destination IP/CIDR", "validation_error", 400)
    if in_iface and not IFACE_RE.match(in_iface):
        raise BridgeError("Invalid input interface", "validation_error", 400)
    if out_iface and not IFACE_RE.match(out_iface):
        raise BridgeError("Invalid output interface", "validation_error", 400)
    if comment and (len(comment) > 128 or any(c in comment for c in ("\r", "\n", "\0", '"'))):
        raise BridgeError("Invalid comment", "validation_error", 400)

    args = ["add", "rule", family, table, chain]
    if in_iface:
        args.extend(["iifname", in_iface])
    if out_iface:
        args.extend(["oifname", out_iface])
    ip_kw = "ip6" if family == "ip6" else "ip"
    if src and src.lower() not in ("any", "0.0.0.0/0", "::/0"):
        args.extend([ip_kw, "saddr", src])
    if dst and dst.lower() not in ("any", "0.0.0.0/0", "::/0"):
        args.extend([ip_kw, "daddr", dst])
    if protocol:
        if dport:
            args.extend([protocol, "dport", dport.replace(":", "-")])
        else:
            args.extend(["meta", "l4proto", protocol])
    if ctstate:
        states = [s.strip().lower() for s in ctstate.split(",") if s.strip() and s.strip().upper() in VALID_CTSTATES]
        if states:
            args.extend(["ct", "state", ",".join(states)])
    args.extend(["counter", action])
    if comment:
        args.extend(["comment", f'"{comment}"'])

    code, stdout, stderr = run_cmd("nft", args)
    if code != 0:
        raise BridgeError((stderr or stdout or "nft add rule failed").strip(), "nft_command_failed", 400)


def handle_request(req: dict[str, Any]) -> dict[str, Any]:
    action = req.get("action")
    with _fw_lock:
        if action == "status":
            return read_status()
        if action == "service_status":
            return read_service_status()
        if action == "discover":
            return discover_all()

        # All mutating actions capture a pre-change snapshot first
        if action == "enable":
            snapshot_before = capture_snapshot()
            run_ufw(["--force", "enable"])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "reload":
            snapshot_before = capture_snapshot()
            run_ufw(["reload"])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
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
            snapshot_before = capture_snapshot()
            for args in cmds:
                run_ufw(args)
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "add_rule":
            args = validate_and_build_add_rule_args(req.get("payload", {}))
            snapshot_before = capture_snapshot()
            run_ufw(args)
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "delete_rule":
            payload = req.get("payload")
            num = payload.get("number") if isinstance(payload, dict) else None
            if not isinstance(num, int) or isinstance(num, bool) or num < 1 or num > 10000:
                raise BridgeError("Rule number must be a positive integer", "validation_error", 400)
            snapshot_before = capture_snapshot()
            run_ufw(["--force", "delete", str(num)])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "iptables_add_rule":
            payload = req.get("payload", {})
            binary, table, chain, spec = build_iptables_rule_spec(payload)
            pos = payload.get("position")
            if pos is not None and (not isinstance(pos, int) or isinstance(pos, bool) or pos < 1 or pos > 10000):
                raise BridgeError("Position must be an integer >= 1", "validation_error", 400)
            snapshot_before = capture_snapshot()
            args = ["-t", table, "-I", chain, str(pos), *spec] if pos is not None else ["-t", table, "-A", chain, *spec]
            run_iptables_mutation(binary, args)
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "iptables_replace_rule":
            payload = req.get("payload", {})
            binary, table, chain, spec = build_iptables_rule_spec(payload)
            pos = payload.get("position")
            if not isinstance(pos, int) or isinstance(pos, bool) or pos < 1 or pos > 10000:
                raise BridgeError("Position must be an integer >= 1", "validation_error", 400)
            snapshot_before = capture_snapshot()
            run_iptables_mutation(binary, ["-t", table, "-R", chain, str(pos), *spec])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "iptables_delete_rule":
            payload = req.get("payload", {})
            family = payload.get("family", "ipv4")
            table = payload.get("table", "filter")
            chain = payload.get("chain", "")
            pos = payload.get("position")
            if family not in ("ipv4", "ipv6") or table not in IPTABLES_TABLES or not CHAIN_RE.match(str(chain)):
                raise BridgeError("Invalid delete parameters", "validation_error", 400)
            if not isinstance(pos, int) or isinstance(pos, bool) or pos < 1 or pos > 10000:
                raise BridgeError("Position must be an integer >= 1", "validation_error", 400)
            binary = "iptables" if family == "ipv4" else "ip6tables"
            snapshot_before = capture_snapshot()
            run_iptables_mutation(binary, ["-t", table, "-D", chain, str(pos)])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "iptables_move_rule":
            snapshot_before = capture_snapshot()
            handle_iptables_move(req.get("payload", {}))
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "iptables_set_policy":
            payload = req.get("payload", {})
            family = payload.get("family", "ipv4")
            table = payload.get("table", "filter")
            chain = payload.get("chain", "")
            policy = payload.get("policy", "")
            if family not in ("ipv4", "ipv6") or table not in IPTABLES_TABLES or chain not in VALID_IPT_POLICY_CHAINS or policy not in VALID_IPT_POLICIES:
                raise BridgeError("Invalid chain policy parameters", "validation_error", 400)
            binary = "iptables" if family == "ipv4" else "ip6tables"
            snapshot_before = capture_snapshot()
            run_iptables_mutation(binary, ["-t", table, "-P", chain, policy])
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "nft_add_rule":
            snapshot_before = capture_snapshot()
            handle_nft_add(req.get("payload", {}))
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "nft_delete_rule":
            payload = req.get("payload", {})
            family = payload.get("family")
            table = payload.get("table", "")
            chain = payload.get("chain", "")
            handle = payload.get("handle")
            if family not in VALID_NFT_FAMILIES or not CHAIN_RE.match(str(table)) or not CHAIN_RE.match(str(chain)) or not isinstance(handle, int) or handle < 1:
                raise BridgeError("Invalid nftables delete parameters", "validation_error", 400)
            snapshot_before = capture_snapshot()
            code, stdout, stderr = run_cmd("nft", ["delete", "rule", family, table, chain, "handle", str(handle)])
            if code != 0:
                raise BridgeError((stderr or stdout or "nft delete rule failed").strip(), "nft_command_failed", 400)
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}
        if action == "restore_snapshot":
            payload = req.get("payload", {})
            if not isinstance(payload, dict):
                raise BridgeError("Invalid snapshot payload", "validation_error", 400)
            snapshot_before = capture_snapshot()
            ipt_save = payload.get("iptablesSave")
            ip6_save = payload.get("ip6tablesSave")
            if isinstance(ipt_save, str) and ipt_save.strip():
                c, out, err = run_cmd("iptables-restore", [], stdin_text=ipt_save)
                if c != 0:
                    raise BridgeError((err or out or "iptables-restore failed").strip(), "restore_failed", 400)
            if isinstance(ip6_save, str) and ip6_save.strip():
                c6, out6, err6 = run_cmd("ip6tables-restore", [], stdin_text=ip6_save)
                if c6 != 0:
                    raise BridgeError((err6 or out6 or "ip6tables-restore failed").strip(), "restore_failed", 400)
            return {"discovery": discover_all(), "snapshotBefore": snapshot_before}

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
                        "error": {"code": exc.code, "message": str(exc), "statusCode": exc.status_code},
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
