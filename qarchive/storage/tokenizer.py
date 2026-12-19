"""Chinese + English FTS5 tokenizer and query builder."""

from __future__ import annotations

import logging
import re
from typing import List, Tuple

import jieba

# Silence jieba's noisy stdout banner on import
jieba.setLogLevel(logging.WARNING)

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_WS_RE = re.compile(r"\s+")
_TOKEN_SAFE_RE = re.compile(r"[\w\u4e00-\u9fff]+")


def segment_for_fts(text: str) -> str:
    """Segment Chinese/English text for SQLite FTS5 indexing.

    Fast-paths pure ASCII/empty messages to keep 350k+ row indexing rapid.
    """
    if not text:
        return ""
    stripped = text.strip()
    if not stripped:
        return ""
    if not _CJK_RE.search(stripped):
        return stripped
    tokens = [tok for tok in jieba.cut_for_search(stripped) if tok.strip()]
    return " ".join(tokens)


def build_fts_query(raw_query: str) -> Tuple[str, List[str]]:
    """Convert user search input into an FTS5 MATCH expression + exclude terms.

    Supports:
      - Space-separated AND terms: `成都 摄影`
      - Negated terms with leading `-`: `漫展 -广告`
      - Quoted exact phrases: `"明天几点"`
    """
    raw = raw_query.strip()
    if not raw:
        return "", []

    parts = _WS_RE.split(raw)
    include_clauses: List[str] = []
    exclude_terms: List[str] = []

    for part in parts:
        if not part:
            continue
        is_neg = part.startswith("-") and len(part) > 1
        term = part[1:] if is_neg else part
        term = term.strip('"').strip("'")
        if not term:
            continue

        if is_neg:
            exclude_terms.append(term)
            continue

        if _CJK_RE.search(term):
            sub_tokens = [t for t in jieba.cut(term) if _TOKEN_SAFE_RE.search(t)]
            if len(sub_tokens) > 1:
                escaped = " ".join(f'"{t.replace(chr(34), "")}"' for t in sub_tokens)
                include_clauses.append(f"({escaped})")
            elif sub_tokens:
                clean = sub_tokens[0].replace('"', "")
                include_clauses.append(f'"{clean}"')
        else:
            clean = term.replace('"', "")
            if clean:
                include_clauses.append(f'"{clean}"')

    return " AND ".join(include_clauses), exclude_terms
