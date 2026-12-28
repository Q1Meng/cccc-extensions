"""Build a local, aggregate-only Magpie page from CCCC session receipts and Magpie usage.

Portable across Windows, macOS, and Linux, and compatible with Python 3.10+.
Environment overrides:
  CCCC_HOME         - CCCC data directory (default: sibling CCCC/data or ~/.cccc)
  CCCC_WEB_URL      - Local CCCC web base URL (default: http://127.0.0.1:8848)
  CCCC_WEB_PORT     - Local CCCC web port when CCCC_WEB_URL is unset (default: 8848)
  CCCC_ACCESS_TOKEN - Optional Bearer token for local CCCC web API
  MAGPIE_EXE        - Path to magpie executable (default: sibling or PATH lookup)
  MAGPIE_CONFIG_DIR - Magpie config directory containing usage.jsonl
"""
from __future__ import annotations

import csv
import hashlib
import http.client
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
from collections import Counter, defaultdict, deque
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _resolve_data_dir() -> Path:
    if env := os.getenv("CCCC_HOME"):
        return Path(env).expanduser().resolve()
    for levels in (2, 1):
        if len(ROOT.parents) > levels:
            sibling = ROOT.parents[levels] / "CCCC" / "data"
            if (sibling / "registry.json").is_file():
                return sibling
    return Path.home() / ".cccc"


def _resolve_magpie_exe() -> str:
    if env := os.getenv("MAGPIE_EXE"):
        return env
    names = ["magpie-windows-amd64.exe", "magpie.exe", "magpie"] if os.name == "nt" else ["magpie"]
    for levels in (2, 1):
        if len(ROOT.parents) > levels:
            base = ROOT.parents[levels] / "MagpieAgent"
            for name in names:
                candidate = base / name
                if candidate.is_file():
                    return str(candidate)
    for name in names:
        if found := shutil.which(name):
            return found
    return names[0]


def _resolve_magpie_config() -> Path:
    if env := os.getenv("MAGPIE_CONFIG_DIR"):
        return Path(env).expanduser().resolve()
    return Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / "magpie"


def _resolve_cccc_web() -> tuple[str, int]:
    raw = os.getenv("CCCC_WEB_URL", "").strip()
    if raw:
        parsed = urllib.parse.urlparse(raw)
        if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
            return parsed.hostname, parsed.port or 80
    try:
        port = int(os.getenv("CCCC_WEB_PORT", "8848"))
    except ValueError:
        port = 8848
    return "127.0.0.1", port


def _open_zstd(path: Path):
    """Open a .zstd file using Python 3.14+ stdlib compression.zstd or optional zstandard."""
    try:
        from compression import zstd  # type: ignore[import-not-found]
        return zstd.open(path, "rb"), zstd.ZstdError
    except ImportError:
        pass
    try:
        import zstandard  # type: ignore[import-not-found]
        return zstandard.open(path, "rb"), zstandard.ZstdError
    except ImportError:
        return None, OSError


DATA = _resolve_data_dir()
MAGPIE = _resolve_magpie_exe()
CONFIG = _resolve_magpie_config()
LOG = CONFIG / "usage.jsonl"
INDEX = ROOT / "state/ownership.json"
SNAPSHOT = ROOT / "ui/snapshot.js"
PREFIX = "window.ccccUsage="
csv.field_size_limit(8 * 1024 * 1024)


def read_json(path):
    try:
        obj = json.loads(path.read_bytes())
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def publish(path, text):
    path.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w", encoding="utf8") as f:
        f.write(text)
    try:
        os.replace(f.name, path)
    finally:
        Path(f.name).unlink(missing_ok=True)


def stamp(path):
    try:
        info = path.stat()
        return [info.st_size, info.st_mtime_ns]
    except OSError:
        return None


def identifier(kind, value):
    if not isinstance(value, str) or len(value.strip()) < 8:
        return None
    return hashlib.sha256((kind + "\0" + value.strip()).encode()).hexdigest()


def member_labels(actors):
    labels = {}
    for actor in actors:
        key = actor["id"]
        title = " ".join((actor.get("title") or "").split())
        labels[key] = title[:96] or key
    counts = Counter(name.casefold() for name in labels.values())
    for key, name in labels.items():
        if counts[name.casefold()] > 1:
            labels[key] = f"{name} · {key}" if name.casefold() != key.casefold() else f"ID {key}"
    return labels


def actor_info(group):
    # The live roster also lists members with no recorded model usage.
    host, port = _resolve_cccc_web()
    headers = {"Accept": "application/json"}
    if token := os.getenv("CCCC_ACCESS_TOKEN", "").strip():
        headers["Authorization"] = f"Bearer {token}"
    client = http.client.HTTPConnection(host, port, timeout=2)
    try:
        client.request("GET", f"/api/v1/groups/{urllib.parse.quote(group, safe='')}/actors", headers=headers)
        response = client.getresponse()
        if response.status == 200:
            actors = json.loads(response.read())["result"]["actors"]
            return member_labels(actors)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException):
        pass
    finally:
        client.close()
    return None


def previous_members(group_id):
    # Keep the last display names if CCCC is restarting during a refresh.
    try:
        script = SNAPSHOT.read_text(encoding="utf8").strip()
        saved = json.loads(script.removeprefix(PREFIX).removesuffix(";"))
        for group in saved["groups"]:
            if group["id"] == group_id:
                return dict(group["members"])
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {}


class Ownership:
    def __init__(self, saved):
        self.owners = saved.get("owners", {})
        self.seen = saved.get("files", {})
        self.groups = {}
        self.previous_groups = saved.get("group_keys", {})
        self.current = {}
        self.incomplete = 0

    def bind(self, key, group, actor, session):
        if not key or not actor:
            return
        claim = [group, actor, session]
        previous = self.owners.setdefault(key, claim)
        if previous is not None and previous[:2] != claim[:2]:
            # A shared identifier is never assigned to the last directory scanned.
            self.owners[key] = None

    def read_session(self, group, actor, path, deepseek):
        sig = stamp(path)
        key = identifier("file", str(path))
        if not sig or self.seen.get(key) == sig:
            return
        native = path.parent.name if deepseek else path.stem.rsplit("_", 1)[-1]
        session = identifier("session", native)
        self.bind(session, group, actor, session)
        zstd_err = OSError
        try:
            # Only inspect identity fields of native assistant records. Chat
            # content is never included in the index, snapshot or diagnostics.
            if deepseek:
                stream, zstd_err = _open_zstd(path)
                if stream is None:
                    self.incomplete += 1
                    return
            else:
                stream = path.open("rb")
            with stream:
                for line in stream:
                    if not line.strip():
                        continue
                    item = json.loads(line)
                    if deepseek:
                        if item.get("type") != "assistant/message":
                            continue
                        message = item["data"]["message"]
                        replay = message.get("source", {}).get("replayState", {})
                        response = replay.get("response", {}).get("responseId")
                    else:
                        message = item.get("message") or {}
                        if message.get("role") != "assistant":
                            continue
                        response = message.get("responseId")
                    self.bind(identifier("response", response), group, actor, session)
            if stamp(path) == sig:
                self.seen[key] = sig
        except (OSError, EOFError, KeyError, ValueError, TypeError, AttributeError, zstd_err):
            self.incomplete += 1

    def scan(self, catalog, data_dir: Path | None = None):
        base = data_dir or DATA
        for item in catalog.values():
            gid = item.get("group_id", "")
            if not re.fullmatch(r"[a-zA-Z0-9_-]+", gid):
                continue
            root = base / "groups" / gid
            if not (root / "group.yaml").is_file():
                continue
            group = identifier("group", gid + "|" + str(item.get("created_at", "")))
            members = actor_info(gid)
            if members is None:
                members = previous_members(gid) if self.previous_groups.get(gid) == group else {}
            self.groups[group] = {
                "id": gid,
                "name": (item.get("title") or gid)[:96],
                "members": members,
                "rows": [],
            }
            state = root / "state"
            receipts = state / "runtime_sessions"
            if receipts.is_dir():
                for path in receipts.rglob("*.json"):
                    if "sessions" in path.relative_to(receipts).parts:
                        continue
                    doc = read_json(path)
                    actor = doc.get("actor_id") or path.stem
                    if doc.get("group_id", gid) != gid or path.stem != actor:
                        continue
                    for field in ("provider_thread_id", "provider_session_id", "session_id"):
                        key = identifier("session", doc.get(field))
                        if key:
                            self.bind(key, group, actor, key)
                            self.current[key] = [group, actor]
                            members.setdefault(actor, actor)
                for path in (receipts / "pi").glob("*/sessions/*.jsonl"):
                    self.read_session(group, path.parents[1].name, path, False)
            deepseek_dir = state / "deepseek"
            if deepseek_dir.is_dir():
                for path in deepseek_dir.glob("*/harness/sessions/**/session*.jsonl.zstd"):
                    self.read_session(group, path.relative_to(deepseek_dir).parts[0], path, True)

    def resolve(self, native, response, request):
        owner = None
        for kind, value in (("session", native), ("response", response), ("response", request)):
            key = identifier(kind, value)
            if key not in self.owners:
                continue
            candidate = self.owners[key]
            if not candidate or (owner and owner[:2] != candidate[:2]):
                return None
            owner = owner or candidate
        if owner and owner[0] in self.groups:
            return owner
        return None


def number(value):
    try:
        return max(0, int(value or 0))
    except (ValueError, TypeError):
        return 0


def micros(value):
    try:
        return int(Decimal(value or "0") * 1_000_000)
    except (InvalidOperation, ValueError, OverflowError):
        return 0


def transfer_key(row, raw):
    # The CSV uses second precision. A queue consumes each physical row once,
    # including repeated same-second attempts with no response or request ID.
    if raw:
        return (
            row["t"][:19], row.get("agent", ""), row.get("session") or "",
            row.get("rid") or "", row.get("response_id") or "",
            number(row.get("status")), number(row.get("in")), number(row.get("out")),
        )
    return (
        row["time"][:19], row["agent"], row["session"],
        row.get("request_id") or "", row.get("response_id") or "", number(row["status"]),
        number(row["input_tokens"]), number(row["output_tokens"]),
    )


def transfers(owners, log_path: Path | None = None):
    buckets = defaultdict(deque)
    target_log = log_path or LOG
    if target_log.is_file():
        with target_log.open("rb") as f:
            for line in f:
                try:
                    row = json.loads(line)
                    owner = owners.resolve(
                        row.get("native_session") or row.get("session"),
                        row.get("response_id"),
                        row.get("rid"),
                    )
                    if owner:
                        # One uncompressed request body. Magpie aggregates transmitted
                        # bytes across attempts, including unsuccessful retries.
                        body = number(row.get("plain_bytes"))
                        if not body and number(row.get("tries")) <= 1:
                            body = number(row.get("up_bytes"))
                        buckets[transfer_key(row, True)].append(
                            (owner, row.get("up_bytes"), row.get("down_bytes"), body)
                        )
                except (ValueError, TypeError, KeyError):
                    continue
    return buckets


def export_rows():
    # The official export combines gateway traffic, imported native logs and
    # Magpie's historical pricing. Never add usage.jsonl tokens a second time.
    kwargs = {"capture_output": True, "timeout": 35, "check": True}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    result = subprocess.run([MAGPIE, "usage", "--csv", "all"], **kwargs)
    reader = csv.DictReader(io.StringIO(result.stdout.decode("utf-8-sig"), newline=""))
    required = {"time", "agent", "session", "input_tokens", "output_tokens", "status", "cost_usd"}
    if not required.issubset(reader.fieldnames or []):
        raise ValueError("Unrecognized usage export")
    return reader


def summarize(owners, rows, buckets):
    totals = {}
    session_numbers = {}
    for row in rows:
        owner = owners.resolve(row.get("session"), row.get("response_id"), row.get("request_id"))
        transfer = None
        if row.get("source") != "log":
            candidates = buckets.get(transfer_key(row, False))
            if candidates:
                transfer = candidates.popleft()
                if owner and owner[:2] != transfer[0][:2]:
                    continue
                owner = owner or transfer[0]
        if not owner:
            continue
        group, actor, session = owner
        moment = datetime.fromisoformat(row["time"]).astimezone()
        day = moment.date().isoformat()
        model = row.get("requested_model") or row.get("model") or row.get("kind") or "未知"
        served = row.get("served_model") or row.get("model") or model
        source = "native" if row.get("source") == "log" else "gateway"
        session_no = session_numbers.setdefault((group, actor, session), len(session_numbers) + 1)
        key = (group, actor, session_no, day, model, served, source)
        if key not in totals:
            owners.groups[group]["members"].setdefault(actor, actor)
            totals[key] = dict(
                actor=actor, session=session_no, day=day, model=model[:140],
                served=served[:140], source=source, codes={}, requests=0,
                input=0, output=0, read=0, write=0, reasoning=0, peak=0,
                cost=0, priced=0, unpriced=0, credits=0, creditCount=0,
                up=0, down=0, plain=0, upCount=0, downCount=0, plainCount=0,
                duration=0, timed=0,
            )
        item = totals[key]
        code = str(number(row.get("status")))
        item["requests"] += 1
        item["codes"][code] = item["codes"].get(code, 0) + 1
        tokens = 0
        for field, column in (
            ("input", "input_tokens"),
            ("read", "cache_read_tokens"),
            ("write", "cache_write_tokens"),
            ("output", "output_tokens"),
        ):
            value = number(row.get(column))
            item[field] += value
            if field != "output":
                tokens += value
        item["peak"] = max(item["peak"], tokens)
        if tokens and (source == "native" or 200 <= int(code) < 300):
            at = int(moment.timestamp() * 1000)
            if at > item.get("last", {}).get("at", 0):
                item["last"] = {
                    "at": at,
                    "input": tokens,
                    "body": transfer[3] if transfer else 0,
                    "up": number(transfer[1]) if transfer else 0,
                }
        item["reasoning"] += number(row.get("reasoning_tokens"))
        if row.get("cost_usd"):
            item["cost"] += micros(row["cost_usd"])
            item["priced"] += 1
        elif tokens or number(row.get("output_tokens")):
            item["unpriced"] += 1
        if row.get("credits"):
            item["credits"] += micros(row["credits"])
            item["creditCount"] += 1
        if number(row.get("duration_ms")):
            item["duration"] += number(row["duration_ms"])
            item["timed"] += 1
        if transfer:
            for field, val in zip(("up", "down", "plain"), transfer[1:]):
                if number(val):
                    item[field] += number(val)
                    item[field + "Count"] += 1
    for key, item in totals.items():
        owners.groups[key[0]]["rows"].append(item)
    return list(owners.groups.values())


def refresh(force=False):
    saved = read_json(INDEX)
    catalog = read_json(DATA / "registry.json").get("groups")
    if not isinstance(catalog, dict):
        raise ValueError("CCCC registry unavailable")
    owners = Ownership(saved)
    owners.scan(catalog)
    if catalog and not owners.groups:
        raise ValueError("No registered group folders available")
    # Names, numbering and zero-usage members can change without a new request.
    roster = json.dumps(owners.groups, separators=(",", ":")).encode("utf8")
    signature = [stamp(LOG), stamp(DATA / "registry.json"), owners.current, len(owners.owners),
                 hashlib.sha256(roster).hexdigest()]
    if (
        not force
        and SNAPSHOT.exists()
        and not owners.incomplete
        and signature == saved.get("signature")
        and time.time() - saved.get("at", 0) < 300
    ):
        return
    groups = summarize(owners, export_rows(), transfers(owners))
    result = dict(at=round(time.time() * 1000), groups=groups, incomplete=owners.incomplete)
    group_keys = {group["id"]: key for key, group in owners.groups.items()}
    index = dict(at=time.time(), owners=owners.owners, files=owners.seen, signature=signature,
                 group_keys=group_keys)
    payload = json.dumps(result, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")
    publish(SNAPSHOT, PREFIX + payload + ";\n")
    publish(INDEX, json.dumps(index, separators=(",", ":")))


if __name__ == "__main__":
    try:
        refresh("--force" in sys.argv)
    except Exception as error:
        print("CCCC refresh failed:", type(error).__name__, file=sys.stderr)
        raise SystemExit(1)
