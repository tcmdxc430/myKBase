#!/usr/bin/env python3
"""Merge ChatGPT, Doubao, and Tencent Yuanbao exports into one repeatable local archive."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterable


SCHEMA_VERSION = 1
EXPORT_PATTERNS = (
    "chatgpt-export*.zip",
    "doubao-export*.zip",
    "doubao-incremental*.zip",
    "yuanbao-export*.zip",
    "yuanbao-incremental*.zip",
    "chatgpt-export*",
    "doubao-export*",
    "doubao-incremental*",
    "yuanbao-export*",
    "yuanbao-incremental*",
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def iso_from_unix(value: Any) -> str | None:
    try:
        return datetime.fromtimestamp(float(value), timezone.utc).isoformat().replace("+00:00", "Z")
    except (TypeError, ValueError, OSError):
        return None


def newer_or_equal(left: str | None, right: str | None) -> bool:
    """ISO UTC timestamps produced by the exporters compare lexicographically."""
    return bool(left) and (not right or left >= right)


def normalized_text(value: Any) -> str:
    return re.sub(r"\n{3,}", "\n\n", str(value or "").replace("\r\n", "\n").strip())


def content_hash(role: str, text: str, attachments: list[dict[str, Any]]) -> str:
    body = json.dumps(
        {"role": role, "text": text, "attachments": attachments},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def fallback_message_id(source: str, conversation_id: str, sequence: int, role: str, text: str) -> str:
    raw = f"{source}\0{conversation_id}\0{sequence}\0{role}\0{text}"
    return "generated-" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def detect_source(data: dict[str, Any]) -> str | None:
    if data.get("conversation_id") and isinstance(data.get("mapping"), dict):
        return "chatgpt"
    source = str(data.get("source", "")).lower()
    if source == "doubao" or (data.get("id") and isinstance(data.get("messages"), list) and "doubao.com" in str(data.get("url", ""))):
        return "doubao"
    if source in {"tencent yuanbao", "yuanbao"} or (
        data.get("id") and isinstance(data.get("messages"), list) and "yuanbao.tencent.com" in str(data.get("url", ""))
    ):
        return "yuanbao"
    return None


def extract_chatgpt_part(part: Any, attachments: list[dict[str, Any]]) -> str:
    if isinstance(part, str):
        return part
    if not isinstance(part, dict):
        return ""
    kind = part.get("content_type")
    if kind == "image_asset_pointer" or part.get("asset_pointer"):
        attachments.append(
            {
                "type": "image",
                "asset_pointer": part.get("asset_pointer"),
                "width": part.get("width"),
                "height": part.get("height"),
            }
        )
        return ""
    return str(part.get("text") or part.get("content") or "")


def chatgpt_active_path(data: dict[str, Any]) -> list[dict[str, Any]]:
    mapping = data.get("mapping") or {}
    current = data.get("current_node")
    if not current or current not in mapping:
        leaves = [node for node in mapping.values() if node.get("message") and not node.get("children")]
        current = max(
            leaves,
            key=lambda node: (node.get("message") or {}).get("create_time") or 0,
            default={},
        ).get("id")
    path: list[dict[str, Any]] = []
    visited: set[str] = set()
    while current and current in mapping and current not in visited:
        visited.add(current)
        node = mapping[current]
        path.append(node)
        current = node.get("parent")
    path.reverse()
    return path


def normalize_chatgpt(data: dict[str, Any]) -> dict[str, Any]:
    conversation_id = str(data["conversation_id"])
    conversation_updated_at = iso_from_unix(data.get("update_time"))
    messages: list[dict[str, Any]] = []
    for node in chatgpt_active_path(data):
        raw = node.get("message") or {}
        role = str((raw.get("author") or {}).get("role") or "unknown")
        if role not in {"user", "assistant"}:
            continue
        content = raw.get("content") or {}
        attachments: list[dict[str, Any]] = []
        parts = content.get("parts") or []
        text = normalized_text("\n".join(extract_chatgpt_part(part, attachments) for part in parts))
        for item in (raw.get("metadata") or {}).get("attachments") or []:
            if isinstance(item, dict):
                attachments.append(
                    {
                        "type": "file",
                        "id": item.get("id"),
                        "name": item.get("name"),
                        "mime_type": item.get("mime_type"),
                    }
                )
        if not text and not attachments:
            continue
        sequence = len(messages)
        message_id = str(raw.get("id") or node.get("id") or fallback_message_id("chatgpt", conversation_id, sequence, role, text))
        messages.append(
            {
                "message_id": message_id,
                "parent_id": node.get("parent"),
                "sequence": sequence,
                "role": role,
                "text": text,
                "markdown": text,
                "content_type": content.get("content_type") or "text",
                "created_at": iso_from_unix(raw.get("create_time")),
                "updated_at": iso_from_unix(raw.get("update_time")),
                "snapshot_at": iso_from_unix(raw.get("update_time")) or iso_from_unix(raw.get("create_time")) or conversation_updated_at,
                "attachments": attachments,
                "content_hash": content_hash(role, text, attachments),
            }
        )
    return {
        "schema_version": SCHEMA_VERSION,
        "archive_key": f"chatgpt:{conversation_id}",
        "source": "chatgpt",
        "conversation_id": conversation_id,
        "title": normalized_text(data.get("title")) or "Untitled",
        "source_url": f"https://chatgpt.com/c/{conversation_id}",
        "created_at": iso_from_unix(data.get("create_time")),
        "updated_at": conversation_updated_at,
        "messages": messages,
    }


def normalize_doubao(data: dict[str, Any]) -> dict[str, Any]:
    conversation_id = str(data["id"])
    snapshot_at = data.get("exported_at")
    messages: list[dict[str, Any]] = []
    for raw in data.get("messages") or []:
        role = str(raw.get("role") or "unknown")
        text = normalized_text(raw.get("text") or raw.get("markdown"))
        markdown = normalized_text(raw.get("markdown") or raw.get("text"))
        attachments = [item for item in (raw.get("images") or []) if isinstance(item, dict)]
        if not text and not markdown and not attachments:
            continue
        sequence = len(messages)
        message_id = str(raw.get("id") or fallback_message_id("doubao", conversation_id, sequence, role, text))
        messages.append(
            {
                "message_id": message_id,
                "parent_id": None,
                "sequence": sequence,
                "role": role,
                "text": text,
                "markdown": markdown,
                "content_type": "text",
                "created_at": raw.get("created_at"),
                "updated_at": raw.get("updated_at"),
                "snapshot_at": raw.get("updated_at") or snapshot_at,
                "attachments": attachments,
                "content_hash": content_hash(role, text, attachments),
            }
        )
    return {
        "schema_version": SCHEMA_VERSION,
        "archive_key": f"doubao:{conversation_id}",
        "source": "doubao",
        "conversation_id": conversation_id,
        "title": normalized_text(data.get("title")) or "未命名对话",
        "source_url": data.get("url"),
        "created_at": data.get("created_at"),
        "updated_at": data.get("exported_at"),
        "messages": messages,
    }


def normalize_yuanbao(data: dict[str, Any]) -> dict[str, Any]:
    conversation_id = str(data["id"])
    snapshot_at = data.get("exported_at")
    messages: list[dict[str, Any]] = []
    for raw in data.get("messages") or []:
        role = str(raw.get("role") or "unknown").lower()
        if role in {"human", "用户"}:
            role = "user"
        elif role in {"ai", "bot", "模型"}:
            role = "assistant"
        text = normalized_text(raw.get("text") or raw.get("markdown"))
        markdown = normalized_text(raw.get("markdown") or raw.get("text"))
        attachments = [item for item in (raw.get("attachments") or []) if isinstance(item, dict)]
        citations = [item for item in (raw.get("citations") or []) if isinstance(item, dict)]
        if citations:
            attachments.append({"type": "citations", "items": citations})
        thinking = normalized_text(raw.get("thinking"))
        if thinking:
            attachments.append({"type": "thinking", "text": thinking})
        model = raw.get("model")
        if model:
            attachments.append({"type": "model", "name": model})
        if not text and not markdown and not attachments:
            continue
        sequence = len(messages)
        message_id = str(raw.get("id") or fallback_message_id("yuanbao", conversation_id, sequence, role, text))
        messages.append(
            {
                "message_id": message_id,
                "parent_id": None,
                "sequence": sequence,
                "role": role,
                "text": text,
                "markdown": markdown,
                "content_type": "text",
                "created_at": raw.get("created_at"),
                "updated_at": raw.get("updated_at"),
                "snapshot_at": raw.get("updated_at") or raw.get("created_at") or snapshot_at,
                "attachments": attachments,
                "content_hash": content_hash(role, text, attachments),
            }
        )
    return {
        "schema_version": SCHEMA_VERSION,
        "archive_key": f"yuanbao:{conversation_id}",
        "source": "yuanbao",
        "conversation_id": conversation_id,
        "title": normalized_text(data.get("title")) or "未命名对话",
        "source_url": data.get("url"),
        "created_at": data.get("created_at"),
        "updated_at": data.get("updated_at") or data.get("exported_at"),
        "messages": messages,
    }


def normalize_conversation(data: dict[str, Any]) -> dict[str, Any] | None:
    source = detect_source(data)
    if source == "chatgpt":
        return normalize_chatgpt(data)
    if source == "doubao":
        return normalize_doubao(data)
    if source == "yuanbao":
        return normalize_yuanbao(data)
    return None


def merge_conversation(existing: dict[str, Any] | None, incoming: dict[str, Any]) -> tuple[dict[str, Any], int, int]:
    if not existing:
        incoming["archived_at"] = now_iso()
        return incoming, len(incoming["messages"]), 0
    order = [message["message_id"] for message in existing.get("messages") or []]
    by_id = {message["message_id"]: message for message in existing.get("messages") or []}
    added = 0
    updated = 0
    for message in incoming.get("messages") or []:
        message_id = message["message_id"]
        previous = by_id.get(message_id)
        if previous is None:
            by_id[message_id] = message
            order.append(message_id)
            added += 1
        elif previous.get("content_hash") != message.get("content_hash"):
            incoming_snapshot = message.get("snapshot_at")
            previous_snapshot = previous.get("snapshot_at")
            should_replace = newer_or_equal(incoming_snapshot, previous_snapshot)
            if incoming_snapshot == previous_snapshot:
                should_replace = str(message.get("content_hash")) > str(previous.get("content_hash"))
            if should_replace:
                by_id[message_id] = message
                updated += 1
    merged_messages = [by_id[message_id] for message_id in order]
    for sequence, message in enumerate(merged_messages):
        message["sequence"] = sequence
    if newer_or_equal(incoming.get("updated_at"), existing.get("updated_at")):
        existing.update({key: value for key, value in incoming.items() if key != "messages" and value is not None})
    existing["messages"] = merged_messages
    existing["archived_at"] = now_iso()
    return existing, added, updated


def iter_json_documents(path: Path) -> Iterable[tuple[str, dict[str, Any]]]:
    if path.is_dir():
        for file in sorted(path.rglob("*.json")):
            if file.name.lower() == "index.json" or "json" not in {part.lower() for part in file.parts}:
                continue
            try:
                yield str(file), json.loads(file.read_text(encoding="utf-8-sig"))
            except (OSError, UnicodeError, json.JSONDecodeError) as error:
                print(f"警告：跳过无法读取的 JSON：{file}（{error}）", file=sys.stderr)
        return
    if path.suffix.lower() != ".zip":
        return
    with zipfile.ZipFile(path) as archive:
        for info in archive.infolist():
            member = PurePosixPath(info.filename.replace("\\", "/"))
            if info.is_dir() or member.suffix.lower() != ".json" or member.name.lower() == "index.json" or "json" not in {part.lower() for part in member.parts}:
                continue
            try:
                yield f"{path}!{info.filename}", json.loads(archive.read(info).decode("utf-8-sig"))
            except (UnicodeError, json.JSONDecodeError, OSError) as error:
                print(f"警告：跳过无法读取的 JSON：{path}!{info.filename}（{error}）", file=sys.stderr)


def archive_asset(data: bytes, original_name: str, output: Path) -> tuple[str, str]:
    digest = hashlib.sha256(data).hexdigest()
    suffix = PurePosixPath(original_name).suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{1,8}", suffix):
        suffix = ".bin"
    relative = Path("assets") / digest[:2] / f"{digest}{suffix}"
    destination = output / relative
    if not destination.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
    return relative.as_posix(), digest


def archive_assets(path: Path, output: Path, manifest: dict[str, Any]) -> int:
    count = 0
    if path.is_dir():
        for file in sorted(path.rglob("*")):
            if not file.is_file() or "files" not in {part.lower() for part in file.parts}:
                continue
            key = f"{path.name}::{file.relative_to(path).as_posix()}"
            relative, digest = archive_asset(file.read_bytes(), file.name, output)
            manifest[key] = {"archived_path": relative, "sha256": digest}
            count += 1
        return count
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                member = PurePosixPath(info.filename.replace("\\", "/"))
                if info.is_dir() or "files" not in {part.lower() for part in member.parts}:
                    continue
                key = f"{path.name}::{member.as_posix()}"
                relative, digest = archive_asset(archive.read(info), member.name, output)
                manifest[key] = {"archived_path": relative, "sha256": digest}
                count += 1
    return count


def discover_inputs(root: Path, output: Path, explicit: list[str]) -> list[Path]:
    if explicit:
        candidates = [Path(item).resolve() for item in explicit]
    else:
        candidates = []
        for pattern in EXPORT_PATTERNS:
            candidates.extend(root.glob(pattern))
    unique: dict[str, Path] = {}
    for path in candidates:
        resolved = path.resolve()
        if not resolved.exists() or resolved == output.resolve() or output.resolve() in resolved.parents:
            continue
        if resolved.is_dir() or resolved.suffix.lower() == ".zip":
            unique[str(resolved).lower()] = resolved
    if not explicit:
        # Exporters are commonly kept both as a ZIP and an extracted directory.
        # Prefer the immutable ZIP so the same snapshot is not parsed twice.
        for path in list(unique.values()):
            if path.is_dir():
                sibling_zip = path.with_suffix(".zip")
                if str(sibling_zip).lower() in unique:
                    unique.pop(str(path).lower(), None)
    return sorted(unique.values(), key=lambda item: str(item).lower())


def write_archive_index(output: Path) -> dict[str, Any]:
    conversations: list[dict[str, Any]] = []
    jsonl: list[str] = []
    conversations_root = output / "conversations"
    for file in sorted(conversations_root.glob("*/*.json")):
        data = json.loads(file.read_text(encoding="utf-8"))
        conversations.append(
            {
                "archive_key": data["archive_key"],
                "source": data["source"],
                "conversation_id": data["conversation_id"],
                "title": data["title"],
                "message_count": len(data.get("messages") or []),
                "updated_at": data.get("updated_at"),
                "path": file.relative_to(output).as_posix(),
            }
        )
        jsonl.append(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    index = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": now_iso(),
        "conversation_count": len(conversations),
        "message_count": sum(item["message_count"] for item in conversations),
        "conversations": conversations,
    }
    (output / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
    (output / "all-conversations.jsonl").write_text("\n".join(jsonl) + ("\n" if jsonl else ""), encoding="utf-8")
    return index


def main() -> int:
    parser = argparse.ArgumentParser(description="合并 ChatGPT、豆包和元宝导出为统一、可重复更新的本地对话档案。")
    parser.add_argument("inputs", nargs="*", help="ZIP 或已解压的导出目录；不提供时自动扫描当前目录。")
    parser.add_argument("--root", default=".", help="自动扫描根目录，默认当前目录。")
    parser.add_argument("--output", default="archive", help="归档输出目录，默认 ./archive。")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    output = (root / args.output).resolve() if not Path(args.output).is_absolute() else Path(args.output).resolve()
    inputs = discover_inputs(root, output, args.inputs)
    if not inputs:
        print("没有找到 ChatGPT、豆包或元宝导出 ZIP/目录。", file=sys.stderr)
        return 1

    output.mkdir(parents=True, exist_ok=True)
    (output / "conversations" / "chatgpt").mkdir(parents=True, exist_ok=True)
    (output / "conversations" / "doubao").mkdir(parents=True, exist_ok=True)
    (output / "conversations" / "yuanbao").mkdir(parents=True, exist_ok=True)
    manifest_path = output / "assets" / "manifest.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = {}

    stats = {"documents": 0, "conversations": 0, "added_messages": 0, "updated_messages": 0, "assets_seen": 0}
    for source_path in inputs:
        print(f"读取：{source_path}")
        for origin, raw in iter_json_documents(source_path):
            conversation = normalize_conversation(raw)
            if not conversation:
                continue
            stats["documents"] += 1
            destination = output / "conversations" / conversation["source"] / f"{conversation['conversation_id']}.json"
            existing = json.loads(destination.read_text(encoding="utf-8")) if destination.exists() else None
            merged, added, updated = merge_conversation(existing, conversation)
            merged.setdefault("import_origins", [])
            if origin not in merged["import_origins"]:
                merged["import_origins"].append(origin)
            destination.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
            stats["conversations"] += 1
            stats["added_messages"] += added
            stats["updated_messages"] += updated
        stats["assets_seen"] += archive_assets(source_path, output, manifest)

    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    index = write_archive_index(output)
    print(
        f"完成：{index['conversation_count']} 个对话，{index['message_count']} 条消息；"
        f"本次新增 {stats['added_messages']} 条、更新 {stats['updated_messages']} 条。"
    )
    print(f"归档目录：{output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
