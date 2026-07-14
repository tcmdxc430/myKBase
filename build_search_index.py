#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Build a local hybrid-search index from archive/all-conversations.jsonl.

The generated file contains private conversation text. Keep it local.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


CJK_RE = re.compile(r"[\u4e00-\u9fff]")
WORD_RE = re.compile(r"[a-zA-Z0-9_+#.\-]+|[\u4e00-\u9fff]")
STOPWORDS = {
    "的",
    "了",
    "和",
    "是",
    "我",
    "你",
    "他",
    "她",
    "它",
    "在",
    "有",
    "也",
    "就",
    "都",
    "而",
    "及",
    "与",
    "或",
    "the",
    "a",
    "an",
    "and",
    "or",
    "to",
    "of",
    "in",
    "for",
    "on",
    "is",
    "are",
    "be",
}


def parse_dt(value: Any) -> str | None:
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            dt = datetime.fromisoformat(text[:-1] + "+00:00")
        else:
            dt = datetime.fromisoformat(text)
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except ValueError:
        return text


def tokenize(text: str) -> list[str]:
    """Mixed Chinese/English tokenizer suitable for BM25 and local vectors."""
    text = (text or "").lower()
    raw = WORD_RE.findall(text)
    tokens: list[str] = []
    cjk_run: list[str] = []

    def flush_cjk() -> None:
        if not cjk_run:
            return
        run = "".join(cjk_run)
        tokens.extend(ch for ch in run if ch not in STOPWORDS)
        if len(run) >= 2:
            tokens.extend(run[i : i + 2] for i in range(len(run) - 1))
        if len(run) >= 3:
            tokens.extend(run[i : i + 3] for i in range(len(run) - 2))
        cjk_run.clear()

    for item in raw:
        if CJK_RE.fullmatch(item):
            cjk_run.append(item)
            continue
        flush_cjk()
        item = item.strip("-_.")
        if len(item) > 1 and item not in STOPWORDS:
            tokens.append(item)
    flush_cjk()
    return tokens


def stable_hash(value: str) -> int:
    """Same 32-bit hash as search/app.js stableHash()."""

    def imul(a: int, b: int) -> int:
        return ((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF)) & 0xFFFFFFFF

    h1 = 0xDEADBEEF
    h2 = 0x41C6CE57
    for ch in value:
        code = ord(ch)
        h1 = imul(h1 ^ code, 2654435761)
        h2 = imul(h2 ^ code, 1597334677)
    h1 = imul(h1 ^ (h1 >> 16), 2246822507) ^ imul(h2 ^ (h2 >> 13), 3266489909)
    return h1 & 0xFFFFFFFF


def make_vector(tokens: list[str], idf: dict[str, float], dims: int = 192) -> list[float]:
    """Create a compact hashed TF-IDF vector for browser-side semantic fallback."""
    if not tokens:
        return []
    counts = Counter(tokens)
    vec = [0.0] * dims
    for token, tf in counts.items():
        weight = (1.0 + math.log(tf)) * idf.get(token, 1.0)
        h = stable_hash(token)
        idx = h % dims
        sign = -1.0 if (h >> 8) & 1 else 1.0
        vec[idx] += sign * weight
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def extract_topics(text: str, title: str, max_topics: int = 8) -> list[str]:
    candidates = Counter(tokenize(f"{title} {title} {text[:5000]}"))
    topics: list[str] = []
    for token, _ in candidates.most_common(40):
        if token in STOPWORDS or len(token) < 2:
            continue
        if len(token) == 2 and all(CJK_RE.fullmatch(ch) for ch in token):
            topics.append(token)
        elif not CJK_RE.search(token):
            topics.append(token)
        elif len(token) >= 3:
            topics.append(token)
        if len(topics) >= max_topics:
            break
    return topics


def make_snippet(text: str, limit: int = 420) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    return text[:limit] + ("…" if len(text) > limit else "")


def chunk_messages(conversation: dict[str, Any], max_chars: int = 2400) -> list[dict[str, Any]]:
    messages = conversation.get("messages") or []
    chunks: list[dict[str, Any]] = []
    buffer: list[str] = []
    roles: list[str] = []
    first_seq = 0

    def flush(last_seq: int) -> None:
        nonlocal buffer, roles, first_seq
        text = "\n\n".join(part for part in buffer if part.strip()).strip()
        if not text:
            buffer = []
            roles = []
            first_seq = last_seq + 1
            return
        chunks.append(
            {
                "chunk_index": len(chunks),
                "message_start": first_seq,
                "message_end": last_seq,
                "roles": sorted(set(roles)),
                "text": text,
            }
        )
        buffer = []
        roles = []
        first_seq = last_seq + 1

    for idx, msg in enumerate(messages):
        role = msg.get("role") or "unknown"
        body = (msg.get("markdown") or msg.get("text") or "").strip()
        if not body:
            continue
        part = f"{role}: {body}"
        if buffer and sum(len(x) for x in buffer) + len(part) > max_chars:
            flush(idx - 1)
        if not buffer:
            first_seq = idx
        buffer.append(part)
        roles.append(role)
    if buffer:
        flush(len(messages) - 1)
    return chunks


def build_index(archive_file: Path) -> dict[str, Any]:
    conversations: list[dict[str, Any]] = []
    chunks: list[dict[str, Any]] = []
    document_tokens: list[list[str]] = []
    df: Counter[str] = Counter()

    with archive_file.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            conv = json.loads(line)
            archive_key = conv.get("archive_key") or f"{conv.get('source')}:{conv.get('conversation_id')}"
            title = conv.get("title") or "未命名对话"
            source = conv.get("source") or "unknown"
            updated_at = parse_dt(conv.get("updated_at") or conv.get("created_at") or conv.get("archived_at"))
            created_at = parse_dt(conv.get("created_at"))
            full_text = "\n".join((m.get("text") or m.get("markdown") or "") for m in conv.get("messages") or [])
            topics = extract_topics(full_text, title)
            project = source
            conversations.append(
                {
                    "id": archive_key,
                    "source": source,
                    "project": project,
                    "title": title,
                    "url": conv.get("source_url"),
                    "created_at": created_at,
                    "updated_at": updated_at,
                    "message_count": len(conv.get("messages") or []),
                    "topics": topics,
                }
            )
            for chunk in chunk_messages(conv):
                chunk_id = f"{archive_key}#chunk-{chunk['chunk_index']}"
                search_text = f"{title}\n{source}\n{' '.join(topics)}\n{chunk['text']}"
                tokens = tokenize(search_text)
                doc = {
                    "id": chunk_id,
                    "conversation_id": archive_key,
                    "source": source,
                    "project": project,
                    "title": title,
                    "url": conv.get("source_url"),
                    "created_at": created_at,
                    "updated_at": updated_at,
                    "topics": topics,
                    "message_start": chunk["message_start"],
                    "message_end": chunk["message_end"],
                    "roles": chunk["roles"],
                    "snippet": make_snippet(chunk["text"]),
                    "length": len(tokens),
                    "term_freq": dict(Counter(tokens).most_common(220)),
                }
                chunks.append(doc)
                document_tokens.append(tokens)
                df.update(set(tokens))

    doc_count = max(1, len(chunks))
    idf = {term: math.log(1 + (doc_count - freq + 0.5) / (freq + 0.5)) for term, freq in df.items()}
    for doc, tokens in zip(chunks, document_tokens):
        doc["vector"] = make_vector(tokens, idf)

    sources = sorted({c["source"] for c in conversations})
    projects = sorted({c["project"] for c in conversations})
    topic_counts = Counter(topic for c in conversations for topic in c["topics"])
    dates = [c["updated_at"] for c in conversations if c["updated_at"]]

    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "engine": {
            "bm25": {"k1": 1.45, "b": 0.72},
            "vector": {
                "type": "hashed_tfidf",
                "dimensions": 192,
                "note": "本地轻量向量；可后续替换为 bge/m3e/OpenAI/Ollama embeddings。",
            },
            "reranker": {
                "type": "local_feature_reranker",
                "note": "前端按 BM25、向量、标题命中、短语命中、时间新鲜度和角色信号二次重排。",
            },
        },
        "stats": {
            "conversation_count": len(conversations),
            "chunk_count": len(chunks),
            "source_count": len(sources),
            "topic_count": len(topic_counts),
            "avg_doc_len": round(sum(len(t) for t in document_tokens) / doc_count, 2),
            "min_date": min(dates) if dates else None,
            "max_date": max(dates) if dates else None,
        },
        "idf": {k: round(v, 6) for k, v in idf.items()},
        "sources": sources,
        "projects": projects,
        "topics": [{"name": k, "count": v} for k, v in topic_counts.most_common(80)],
        "conversations": conversations,
        "chunks": chunks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build local search index for myKBase.")
    parser.add_argument("--archive", default="archive/all-conversations.jsonl", help="archive JSONL path")
    parser.add_argument("--output", default="search/search-index.json", help="output index path")
    args = parser.parse_args()

    archive_file = Path(args.archive)
    output = Path(args.output)
    if not archive_file.exists():
        raise SystemExit(f"Archive file not found: {archive_file}")
    output.parent.mkdir(parents=True, exist_ok=True)
    index = build_index(archive_file)
    output.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"Built {output} with {index['stats']['conversation_count']} conversations "
        f"and {index['stats']['chunk_count']} searchable chunks."
    )


if __name__ == "__main__":
    main()
