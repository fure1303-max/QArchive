"""High-performance query, timeline, gallery, member profile, analytics & bookmark service."""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

from qarchive.config import get_archives_dir
from qarchive.storage.tokenizer import build_fts_query

_TZ_CN = timezone(timedelta(hours=8))


def _date_day_to_ts_bounds(date_day: str) -> Optional[Tuple[int, int]]:
    """Convert YYYY-MM-DD (UTC+8) to inclusive (start_ts, end_ts) Unix seconds."""
    s = (date_day or "").strip()
    if len(s) != 10:
        return None
    try:
        dt = datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=_TZ_CN)
        start = int(dt.timestamp())
        return start, start + 86399
    except ValueError:
        return None

MEDIA_TYPE_TO_BIT = {
    "image": 1,
    "emoji": 2,
    "voice": 4,
    "video": 8,
    "file": 16,
}


def _safe_json(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return default


class ArchiveService:
    """Stateless service operating on self-contained archive packages under archives_dir."""

    def __init__(self, archives_dir: Optional[Path] = None) -> None:
        self.archives_dir = (archives_dir or get_archives_dir()).resolve()
        self.archives_dir.mkdir(parents=True, exist_ok=True)
        self._cache_lock = threading.Lock()
        self._analytics_cache: Dict[str, Tuple[Tuple[int, int, int, int], Dict[str, Any]]] = {}

    def _archive_db_signature(self, archive_id: str) -> Tuple[int, int, int, int]:
        arch_dir = self.resolve_archive_dir(archive_id)
        db_p = arch_dir / "archive.db"
        wal_p = arch_dir / "archive.db-wal"
        try:
            st = db_p.stat()
            db_sig = (st.st_mtime_ns, st.st_size)
        except OSError:
            db_sig = (0, 0)
        try:
            wst = wal_p.stat()
            wal_sig = (wst.st_mtime_ns, wst.st_size)
        except OSError:
            wal_sig = (0, 0)
        return (db_sig[0], db_sig[1], wal_sig[0], wal_sig[1])

    def invalidate_cache(self, archive_id: Optional[str] = None) -> None:
        with self._cache_lock:
            if archive_id is None:
                self._analytics_cache.clear()
            else:
                self._analytics_cache.pop(archive_id, None)

    def resolve_archive_dir(self, archive_id: str) -> Path:
        if not archive_id or "/" in archive_id or "\\" in archive_id or ".." in archive_id:
            raise ValueError("Invalid archive_id")
        d = (self.archives_dir / archive_id).resolve()
        if d.parent != self.archives_dir or not (d / "archive.db").is_file():
            raise FileNotFoundError(f"Archive not found: {archive_id}")
        return d

    def delete_archive(self, archive_id: str) -> bool:
        """Delete a local archive folder under archives_dir (never touches original QQ files)."""
        self.invalidate_cache(archive_id)
        arch_dir = self.resolve_archive_dir(archive_id)
        last_err: Optional[Exception] = None
        for _ in range(3):
            try:
                shutil.rmtree(arch_dir)
                return True
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.15)
        if last_err is not None:
            raise last_err
        return False

    @contextmanager
    def connect(self, archive_id: str, readonly: bool = True) -> Iterator[sqlite3.Connection]:
        arch_dir = self.resolve_archive_dir(archive_id)
        db_path = arch_dir / "archive.db"
        if readonly:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=15.0)
            conn.execute("PRAGMA cache_size = -32768;")
            conn.execute("PRAGMA temp_store = MEMORY;")
        else:
            conn = sqlite3.connect(str(db_path), timeout=15.0)
            conn.execute("PRAGMA foreign_keys = ON;")
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def list_archives(self) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        if not self.archives_dir.is_dir():
            return items
        for child in sorted(self.archives_dir.iterdir()):
            db = child / "archive.db"
            if not child.is_dir() or not db.is_file():
                continue
            try:
                with self.connect(child.name, readonly=True) as conn:
                    meta = dict(conn.execute("SELECT key, value FROM archive_meta").fetchall())
                    members_cnt = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
                    media_cnt = conn.execute(
                        "SELECT COUNT(*) FROM media_assets WHERE is_missing = 0"
                    ).fetchone()[0]
                items.append(
                    {
                        "archive_id": child.name,
                        "group_id": int(meta.get("group_id") or 0),
                        "group_name": meta.get("group_name") or child.name,
                        "total_messages": int(meta.get("total_messages") or 0),
                        "members_count": int(members_cnt),
                        "media_count": int(media_cnt),
                        "first_ts": int(meta.get("first_ts") or 0),
                        "last_ts": int(meta.get("last_ts") or 0),
                        "created_at": meta.get("created_at", ""),
                        "updated_at": meta.get("updated_at", ""),
                        "sources": _safe_json(meta.get("sources_json"), []),
                        "db_size_bytes": db.stat().st_size,
                    }
                )
            except Exception:
                continue
        items.sort(key=lambda x: x["total_messages"], reverse=True)
        return items

    def _hydrate_messages(
        self, conn: sqlite3.Connection, rows: List[sqlite3.Row], archive_id: str
    ) -> List[Dict[str, Any]]:
        if not rows:
            return []
        uins = {int(r["sender_uin"]) for r in rows if r["sender_uin"]}
        member_map: Dict[int, Dict[str, Any]] = {}
        if uins:
            ph = ",".join("?" * len(uins))
            for mr in conn.execute(
                f"""
                SELECT uin, uid, latest_nick, latest_card, custom_alias, role, level,
                       custom_avatar_path, cached_avatar_path, avatar_override_enabled,
                       custom_avatar_updated_at, cached_avatar_updated_at
                FROM members WHERE uin IN ({ph})
                """,
                list(uins),
            ).fetchall():
                ver = (
                    mr["custom_avatar_updated_at"]
                    if (mr["avatar_override_enabled"] and mr["custom_avatar_path"])
                    else mr["cached_avatar_updated_at"]
                )
                member_map[int(mr["uin"])] = {
                    "uin": int(mr["uin"]),
                    "uid": mr["uid"],
                    "latest_nick": mr["latest_nick"],
                    "latest_card": mr["latest_card"],
                    "custom_alias": mr["custom_alias"],
                    "role": int(mr["role"]),
                    "level": int(mr["level"]),
                    "avatar_url": f"/api/archives/{archive_id}/avatars/{mr['uin']}?v={ver}",
                }

        # Resolve local reply targets if present in archive
        reply_seqs = {int(r["reply_to_seq"]) for r in rows if r["reply_to_seq"]}
        reply_target_map: Dict[int, Dict[str, Any]] = {}
        if reply_seqs:
            ph = ",".join("?" * len(reply_seqs))
            for rr in conn.execute(
                f"""
                SELECT id, msg_seq, timestamp, sender_uin, sender_name_snapshot, msg_type, plain_text
                FROM messages WHERE msg_seq IN ({ph})
                """,
                list(reply_seqs),
            ).fetchall():
                reply_target_map[int(rr["msg_seq"])] = {
                    "msg_id": int(rr["id"]),
                    "msg_seq": int(rr["msg_seq"]),
                    "timestamp": int(rr["timestamp"]),
                    "sender_uin": int(rr["sender_uin"]),
                    "sender_name": rr["sender_name_snapshot"],
                    "msg_type": rr["msg_type"],
                    "snippet": (rr["plain_text"] or "")[:160],
                }

        out: List[Dict[str, Any]] = []
        for r in rows:
            uin = int(r["sender_uin"] or 0)
            m_info = member_map.get(uin)
            display_name = (
                (m_info["custom_alias"] if m_info and m_info["custom_alias"] else "")
                or r["sender_name_snapshot"]
                or (m_info["latest_card"] or m_info["latest_nick"] if m_info else "")
                or (str(uin) if uin else "系统消息")
            )
            r_seq = int(r["reply_to_seq"] or 0)
            reply_obj = reply_target_map.get(r_seq) or _safe_json(r["reply_preview_json"], None)

            out.append(
                {
                    "id": int(r["id"]),
                    "msg_seq": int(r["msg_seq"]),
                    "timestamp": int(r["timestamp"]),
                    "date_day": r["date_day"],
                    "sender_uin": uin,
                    "sender_uid": r["sender_uid"],
                    "sender_name": display_name,
                    "sender_name_snapshot": r["sender_name_snapshot"],
                    "sender_role": m_info["role"] if m_info else 0,
                    "avatar_url": m_info["avatar_url"] if m_info else "",
                    "msg_type": r["msg_type"],
                    "plain_text": r["plain_text"],
                    "segments": _safe_json(r["segments_json"], []),
                    "reply_to_seq": r_seq,
                    "reply_target": reply_obj,
                    "reactions": _safe_json(r["reactions_json"], []),
                    "has_media": int(r["has_media"]),
                    "source_tag": r["source_tag"],
                }
            )
        return out

    def get_timeline(
        self,
        archive_id: str,
        before_id: Optional[int] = None,
        after_id: Optional[int] = None,
        date_day: Optional[str] = None,
        limit: int = 60,
    ) -> Dict[str, Any]:
        """Chronological (timestamp, msg_seq, id) keyset pagination for bidirectional scroll."""
        limit = max(1, min(limit, 200))
        with self.connect(archive_id, readonly=True) as conn:
            if date_day:
                # Jump to start of target day via idx_messages_time O(log N) seek
                bounds = _date_day_to_ts_bounds(date_day)
                if bounds is not None:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE timestamp >= ?
                        ORDER BY timestamp ASC, msg_seq ASC, id ASC LIMIT ?
                        """,
                        (bounds[0], limit),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE date_day >= ?
                        ORDER BY timestamp ASC, msg_seq ASC, id ASC LIMIT ?
                        """,
                        (date_day, limit),
                    ).fetchall()
            elif before_id is not None:
                cur = conn.execute(
                    "SELECT timestamp, msg_seq, id FROM messages WHERE id = ?",
                    (before_id,),
                ).fetchone()
                if cur is not None:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE (timestamp, msg_seq, id) < (?, ?, ?)
                        ORDER BY timestamp DESC, msg_seq DESC, id DESC LIMIT ?
                        """,
                        (cur["timestamp"], cur["msg_seq"], cur["id"], limit),
                    ).fetchall()
                    rows.reverse()
                else:
                    rows = []
            elif after_id is not None:
                cur = conn.execute(
                    "SELECT timestamp, msg_seq, id FROM messages WHERE id = ?",
                    (after_id,),
                ).fetchone()
                if cur is not None:
                    rows = conn.execute(
                        """
                        SELECT * FROM messages
                        WHERE (timestamp, msg_seq, id) > (?, ?, ?)
                        ORDER BY timestamp ASC, msg_seq ASC, id ASC LIMIT ?
                        """,
                        (cur["timestamp"], cur["msg_seq"], cur["id"], limit),
                    ).fetchall()
                else:
                    rows = []
            else:
                # Default: latest messages in chronological order
                rows = conn.execute(
                    "SELECT * FROM messages ORDER BY timestamp DESC, msg_seq DESC, id DESC LIMIT ?",
                    (limit,),
                ).fetchall()
                rows.reverse()

            hydrated = self._hydrate_messages(conn, rows, archive_id)
            min_id = hydrated[0]["id"] if hydrated else None
            max_id = hydrated[-1]["id"] if hydrated else None
            if rows:
                first_r, last_r = rows[0], rows[-1]
                has_older = bool(
                    conn.execute(
                        "SELECT 1 FROM messages WHERE (timestamp, msg_seq, id) < (?, ?, ?) LIMIT 1",
                        (first_r["timestamp"], first_r["msg_seq"], first_r["id"]),
                    ).fetchone()
                )
                has_newer = bool(
                    conn.execute(
                        "SELECT 1 FROM messages WHERE (timestamp, msg_seq, id) > (?, ?, ?) LIMIT 1",
                        (last_r["timestamp"], last_r["msg_seq"], last_r["id"]),
                    ).fetchone()
                )
            else:
                has_older = False
                has_newer = False
            return {
                "messages": hydrated,
                "has_older": has_older,
                "has_newer": has_newer,
                "first_id": min_id,
                "last_id": max_id,
            }

    def get_context(
        self,
        archive_id: str,
        msg_id: Optional[int] = None,
        msg_seq: Optional[int] = None,
        before: int = 30,
        after: int = 30,
    ) -> Dict[str, Any]:
        """Jump straight into the exact chronological conversation surrounding a message."""
        before = max(0, min(before, 150))
        after = max(0, min(after, 150))
        with self.connect(archive_id, readonly=True) as conn:
            anchor = None
            if msg_id is not None:
                anchor = conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
            elif msg_seq is not None:
                anchor = conn.execute(
                    "SELECT * FROM messages WHERE msg_seq = ? ORDER BY timestamp ASC, id ASC LIMIT 1",
                    (msg_seq,),
                ).fetchone()
            if anchor is None:
                raise FileNotFoundError("Target message not found")

            aid = int(anchor["id"])
            a_key = (anchor["timestamp"], anchor["msg_seq"], aid)
            older = conn.execute(
                """
                SELECT * FROM messages
                WHERE (timestamp, msg_seq, id) < (?, ?, ?)
                ORDER BY timestamp DESC, msg_seq DESC, id DESC LIMIT ?
                """,
                (*a_key, before),
            ).fetchall()
            older.reverse()
            newer = conn.execute(
                """
                SELECT * FROM messages
                WHERE (timestamp, msg_seq, id) > (?, ?, ?)
                ORDER BY timestamp ASC, msg_seq ASC, id ASC LIMIT ?
                """,
                (*a_key, after),
            ).fetchall()

            combined = older + [anchor] + newer
            hydrated = self._hydrate_messages(conn, combined, archive_id)
            first_id = hydrated[0]["id"]
            last_id = hydrated[-1]["id"]
            first_r, last_r = combined[0], combined[-1]
            has_older = bool(
                conn.execute(
                    "SELECT 1 FROM messages WHERE (timestamp, msg_seq, id) < (?, ?, ?) LIMIT 1",
                    (first_r["timestamp"], first_r["msg_seq"], first_r["id"]),
                ).fetchone()
            )
            has_newer = bool(
                conn.execute(
                    "SELECT 1 FROM messages WHERE (timestamp, msg_seq, id) > (?, ?, ?) LIMIT 1",
                    (last_r["timestamp"], last_r["msg_seq"], last_r["id"]),
                ).fetchone()
            )
            return {
                "anchor_id": aid,
                "messages": hydrated,
                "has_older": has_older,
                "has_newer": has_newer,
                "first_id": first_id,
                "last_id": last_id,
            }

    def search_messages(
        self,
        archive_id: str,
        q: str = "",
        regex_mode: bool = False,
        sender_uins: Optional[List[int]] = None,
        date_from: str = "",
        date_to: str = "",
        msg_types: Optional[List[str]] = None,
        media_types: Optional[List[str]] = None,
        only_has_media: bool = False,
        sort: str = "desc",
        page: int = 1,
        page_size: int = 50,
    ) -> Dict[str, Any]:
        """Multi-condition combined search (FTS5 + regex/exact fallback + filters)."""
        t0 = time.time()
        page = max(1, page)
        page_size = max(1, min(page_size, 200))
        order = "ASC" if sort.lower() == "asc" else "DESC"

        where: List[str] = []
        params: List[Any] = []

        if sender_uins:
            ph = ",".join("?" * len(sender_uins))
            where.append(f"m.sender_uin IN ({ph})")
            params.extend(sender_uins)
        if date_from:
            b_from = _date_day_to_ts_bounds(date_from)
            if b_from is not None:
                where.append("m.timestamp >= ?")
                params.append(b_from[0])
            else:
                where.append("m.date_day >= ?")
                params.append(date_from)
        if date_to:
            b_to = _date_day_to_ts_bounds(date_to)
            if b_to is not None:
                where.append("m.timestamp <= ?")
                params.append(b_to[1])
            else:
                where.append("m.date_day <= ?")
                params.append(date_to)
        if msg_types:
            ph = ",".join("?" * len(msg_types))
            where.append(f"m.msg_type IN ({ph})")
            params.extend(msg_types)
        if media_types:
            bitmask = 0
            for mt in media_types:
                bitmask |= MEDIA_TYPE_TO_BIT.get(mt, 0)
            if bitmask:
                where.append("(m.has_media & ?) != 0")
                params.append(bitmask)
        elif only_has_media:
            where.append("m.has_media > 0")

        q_clean = q.strip()
        with self.connect(archive_id, readonly=True) as conn:
            fts_only_expr: Optional[str] = None
            if q_clean and regex_mode:
                try:
                    pattern = re.compile(q_clean, re.IGNORECASE)
                except re.error as exc:
                    raise ValueError(f"Invalid regex: {exc}") from exc

                conn.create_function(
                    "REGEXP_MATCH",
                    1,
                    lambda s: 1 if (s and pattern.search(s)) else 0,
                )
                where.append("REGEXP_MATCH(m.plain_text) = 1")
            elif q_clean:
                fts_expr, excludes = build_fts_query(q_clean)
                if fts_expr:
                    if not where and not excludes:
                        fts_only_expr = fts_expr
                    where.append(
                        "m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)"
                    )
                    params.append(fts_expr)
                for ex in excludes:
                    where.append("m.plain_text NOT LIKE ?")
                    params.append(f"%{ex}%")

            clause = ("WHERE " + " AND ".join(where)) if where else ""
            if fts_only_expr is not None:
                total = conn.execute(
                    "SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH ?",
                    (fts_only_expr,),
                ).fetchone()[0]
            else:
                total = conn.execute(f"SELECT COUNT(*) FROM messages m {clause}", params).fetchone()[0]
            offset = (page - 1) * page_size
            rows = conn.execute(
                f"""
                SELECT m.* FROM messages m
                {clause}
                ORDER BY m.timestamp {order}, m.id {order}
                LIMIT ? OFFSET ?
                """,
                [*params, page_size, offset],
            ).fetchall()

            # Fallback to LIKE substring search when FTS yields 0 on short symbols/kaomoji
            used_fallback = False
            if total == 0 and q_clean and not regex_mode and not q_clean.startswith("-"):
                fb_where = [w for w in where if "messages_fts" not in w]
                fb_params = [p for w, p in zip(where, params) if "messages_fts" not in w]
                # Re-derive clean params when FTS clause was removed
                fb_where = []
                fb_params = []
                if sender_uins:
                    ph = ",".join("?" * len(sender_uins))
                    fb_where.append(f"m.sender_uin IN ({ph})")
                    fb_params.extend(sender_uins)
                if date_from:
                    fb_where.append("m.date_day >= ?")
                    fb_params.append(date_from)
                if date_to:
                    fb_where.append("m.date_day <= ?")
                    fb_params.append(date_to)
                if msg_types:
                    ph = ",".join("?" * len(msg_types))
                    fb_where.append(f"m.msg_type IN ({ph})")
                    fb_params.extend(msg_types)
                if media_types:
                    bitmask = sum(MEDIA_TYPE_TO_BIT.get(mt, 0) for mt in media_types)
                    if bitmask:
                        fb_where.append("(m.has_media & ?) != 0")
                        fb_params.append(bitmask)
                elif only_has_media:
                    fb_where.append("m.has_media > 0")
                for tok in q_clean.split():
                    if tok.startswith("-") and len(tok) > 1:
                        fb_where.append("m.plain_text NOT LIKE ?")
                        fb_params.append(f"%{tok[1:]}%")
                    else:
                        fb_where.append("m.plain_text LIKE ?")
                        fb_params.append(f"%{tok}%")
                fb_clause = "WHERE " + " AND ".join(fb_where)
                total = conn.execute(
                    f"SELECT COUNT(*) FROM messages m {fb_clause}", fb_params
                ).fetchone()[0]
                if total > 0:
                    used_fallback = True
                    rows = conn.execute(
                        f"""
                        SELECT m.* FROM messages m
                        {fb_clause}
                        ORDER BY m.timestamp {order}, m.id {order}
                        LIMIT ? OFFSET ?
                        """,
                        [*fb_params, page_size, offset],
                    ).fetchall()

            hydrated = self._hydrate_messages(conn, rows, archive_id)
            return {
                "total": int(total),
                "page": page,
                "page_size": page_size,
                "elapsed_ms": round((time.time() - t0) * 1000, 1),
                "used_substring_fallback": used_fallback,
                "messages": hydrated,
            }

    def list_members(
        self,
        archive_id: str,
        q: str = "",
        sort: str = "msg_count",
        page: int = 1,
        page_size: int = 60,
    ) -> Dict[str, Any]:
        page = max(1, page)
        page_size = max(1, min(page_size, 200))
        sort_sql = {
            "msg_count": "m.msg_count DESC, m.uin ASC",
            "media_count": "m.media_count DESC, m.msg_count DESC",
            "last_seen": "m.last_seen_ts DESC, m.msg_count DESC",
            "first_seen": "m.first_seen_ts ASC, m.msg_count DESC",
        }.get(sort, "m.msg_count DESC, m.uin ASC")

        where: List[str] = []
        params: List[Any] = []
        qc = q.strip()
        if qc:
            like = f"%{qc}%"
            where.append(
                """(
                    CAST(m.uin AS TEXT) LIKE ?
                    OR m.uid LIKE ?
                    OR m.latest_nick LIKE ?
                    OR m.latest_card LIKE ?
                    OR m.custom_alias LIKE ?
                    OR EXISTS (
                        SELECT 1 FROM member_aliases ma
                        WHERE ma.uin = m.uin AND ma.alias_name LIKE ?
                    )
                )"""
            )
            params.extend([like, like, like, like, like, like])

        clause = ("WHERE " + " AND ".join(where)) if where else ""
        with self.connect(archive_id, readonly=True) as conn:
            total = conn.execute(f"SELECT COUNT(*) FROM members m {clause}", params).fetchone()[0]
            rows = conn.execute(
                f"""
                SELECT m.* FROM members m
                {clause}
                ORDER BY {sort_sql}
                LIMIT ? OFFSET ?
                """,
                [*params, page_size, (page - 1) * page_size],
            ).fetchall()

            items = [self._format_member(r, archive_id) for r in rows]
            return {"total": int(total), "page": page, "page_size": page_size, "members": items}

    def _member_avatar_url(self, r: sqlite3.Row, archive_id: str) -> str:
        has_custom = bool(r["custom_avatar_path"])
        override_on = bool(r["avatar_override_enabled"])
        ver = (
            r["custom_avatar_updated_at"]
            if (has_custom and override_on)
            else r["cached_avatar_updated_at"]
        )
        return f"/api/archives/{archive_id}/avatars/{r['uin']}?v={ver}"

    def _format_member(self, r: sqlite3.Row, archive_id: str) -> Dict[str, Any]:
        has_custom = bool(r["custom_avatar_path"])
        has_cached = bool(r["cached_avatar_path"])
        override_on = bool(r["avatar_override_enabled"])
        active_layer = (
            "custom" if (has_custom and override_on) else ("cached" if has_cached else "fallback")
        )
        ver = r["custom_avatar_updated_at"] if active_layer == "custom" else r["cached_avatar_updated_at"]
        display_name = r["custom_alias"] or r["latest_card"] or r["latest_nick"] or str(r["uin"])
        return {
            "uin": int(r["uin"]),
            "uid": r["uid"],
            "display_name": display_name,
            "latest_nick": r["latest_nick"],
            "latest_card": r["latest_card"],
            "custom_alias": r["custom_alias"],
            "custom_tags": _safe_json(r["custom_tags_json"], []),
            "role": int(r["role"]),
            "level": int(r["level"]),
            "msg_count": int(r["msg_count"]),
            "media_count": int(r["media_count"]),
            "first_seen_ts": int(r["first_seen_ts"]),
            "last_seen_ts": int(r["last_seen_ts"]),
            "avatar_url": f"/api/archives/{archive_id}/avatars/{r['uin']}?v={ver}",
            "avatar_active_layer": active_layer,
            "has_custom_avatar": has_custom,
            "custom_avatar_source": r["custom_avatar_source"],
            "has_cached_avatar": has_cached,
            "cached_avatar_source": r["cached_avatar_source"],
            "avatar_override_enabled": override_on,
        }

    def get_member_profile(self, archive_id: str, uin: int) -> Dict[str, Any]:
        """Rich member dossier: historical aliases, hourly rhythm, top reply partners, media stats."""
        with self.connect(archive_id, readonly=True) as conn:
            row = conn.execute("SELECT * FROM members WHERE uin = ?", (uin,)).fetchone()
            if not row:
                raise FileNotFoundError(f"Member {uin} not found")
            member = self._format_member(row, archive_id)

            aliases = [
                dict(a)
                for a in conn.execute(
                    """
                    SELECT alias_name, first_ts, last_ts, use_count
                    FROM member_aliases WHERE uin = ?
                    ORDER BY use_count DESC, last_ts DESC
                    """,
                    (uin,),
                ).fetchall()
            ]

            # 24-hour activity rhythm (UTC+8, uses idx_messages_sender_time covering index)
            hourly = [0] * 24
            for h, cnt in conn.execute(
                """
                SELECT ((timestamp + 28800) % 86400) / 3600 AS hr, COUNT(*)
                FROM messages
                WHERE sender_uin = ? AND timestamp > 0
                GROUP BY hr
                """,
                (uin,),
            ).fetchall():
                if h is not None and 0 <= h < 24:
                    hourly[int(h)] = int(cnt)

            night_msg_count = sum(hourly[0:5])
            total_for_ratio = int(member["msg_count"]) or sum(hourly)
            night_ratio = (
                round(night_msg_count / total_for_ratio * 100, 1) if total_for_ratio > 0 else 0.0
            )

            # Active days & peak single day
            day_rows = conn.execute(
                """
                SELECT date_day, COUNT(*) AS cnt
                FROM messages
                WHERE sender_uin = ? AND date_day != ''
                GROUP BY date_day
                ORDER BY cnt DESC, date_day DESC
                """,
                (uin,),
            ).fetchall()
            active_days = len(day_rows)
            peak_day = (
                {"date_day": day_rows[0]["date_day"], "msg_count": int(day_rows[0]["cnt"])}
                if day_rows
                else None
            )

            # Message type breakdown
            msg_type_breakdown = {
                r["msg_type"]: int(r["cnt"])
                for r in conn.execute(
                    """
                    SELECT msg_type, COUNT(*) AS cnt
                    FROM messages
                    WHERE sender_uin = ?
                    GROUP BY msg_type
                    ORDER BY cnt DESC
                    """,
                    (uin,),
                ).fetchall()
            }

            # Top interaction partners via replies (who they replied to & who replied to them)
            partners_rows = conn.execute(
                """
                WITH pairs AS (
                    SELECT m2.sender_uin AS partner_uin, 1 AS is_sent, 0 AS is_recv
                    FROM messages m1
                    JOIN messages m2 ON m2.msg_seq = m1.reply_to_seq AND m1.reply_to_seq > 0
                    WHERE m1.sender_uin = ? AND m2.sender_uin > 0 AND m2.sender_uin != ?
                    UNION ALL
                    SELECT m1.sender_uin AS partner_uin, 0 AS is_sent, 1 AS is_recv
                    FROM messages m1
                    JOIN messages m2 ON m2.msg_seq = m1.reply_to_seq AND m1.reply_to_seq > 0
                    WHERE m2.sender_uin = ? AND m1.sender_uin > 0 AND m1.sender_uin != ?
                )
                SELECT p.partner_uin,
                       COUNT(*) AS interactions,
                       SUM(p.is_sent) AS sent_replies,
                       SUM(p.is_recv) AS received_replies,
                       mem.latest_card, mem.latest_nick, mem.custom_alias,
                       mem.custom_avatar_path, mem.avatar_override_enabled,
                       mem.custom_avatar_updated_at, mem.cached_avatar_updated_at
                FROM pairs p
                LEFT JOIN members mem ON mem.uin = p.partner_uin
                GROUP BY p.partner_uin
                ORDER BY interactions DESC
                LIMIT 10
                """,
                (uin, uin, uin, uin),
            ).fetchall()
            top_partners = []
            for pr in partners_rows:
                puin = int(pr["partner_uin"])
                has_c = bool(pr["custom_avatar_path"])
                ov = bool(pr["avatar_override_enabled"]) if pr["avatar_override_enabled"] is not None else True
                ver = (
                    pr["custom_avatar_updated_at"]
                    if (has_c and ov)
                    else (pr["cached_avatar_updated_at"] or 0)
                )
                top_partners.append(
                    {
                        "uin": puin,
                        "display_name": pr["custom_alias"] or pr["latest_card"] or pr["latest_nick"] or str(puin),
                        "interactions": int(pr["interactions"]),
                        "sent_replies": int(pr["sent_replies"] or 0),
                        "received_replies": int(pr["received_replies"] or 0),
                        "avatar_url": f"/api/archives/{archive_id}/avatars/{puin}?v={ver}",
                    }
                )

            # Up to 9 most recent non-missing image/emoji media assets
            recent_media_rows = conn.execute(
                """
                SELECT ma.*, m.sender_name_snapshot
                FROM media_assets ma
                LEFT JOIN messages m ON m.id = ma.msg_id
                WHERE ma.sender_uin = ?
                  AND ma.media_type IN ('image', 'emoji')
                  AND ma.is_missing = 0
                ORDER BY ma.timestamp DESC, ma.id DESC
                LIMIT 9
                """,
                (uin,),
            ).fetchall()
            recent_media = []
            for mr in recent_media_rows:
                rel = mr["orig_rel_path"]
                thumb = mr["thumb_rel_path"] or rel
                recent_media.append(
                    {
                        "id": int(mr["id"]),
                        "msg_id": int(mr["msg_id"]),
                        "sender_uin": int(mr["sender_uin"]),
                        "sender_name": (
                            member["custom_alias"]
                            or mr["sender_name_snapshot"]
                            or member["latest_card"]
                            or member["latest_nick"]
                            or str(mr["sender_uin"])
                        ),
                        "timestamp": int(mr["timestamp"]),
                        "date_day": mr["date_day"],
                        "media_type": mr["media_type"],
                        "file_name": mr["file_name"],
                        "file_size": int(mr["file_size"]),
                        "duration_sec": int(mr["duration_sec"]),
                        "width": int(mr["width"]),
                        "height": int(mr["height"]),
                        "is_missing": bool(mr["is_missing"]),
                        "url": f"/api/archives/{archive_id}/media/{rel}" if rel else "",
                        "thumb_url": f"/api/archives/{archive_id}/media/{thumb}" if thumb else "",
                    }
                )

            rank = (
                conn.execute(
                    "SELECT COUNT(*) + 1 FROM members WHERE msg_count > ?", (member["msg_count"],)
                ).fetchone()[0]
            )
            member["rank"] = int(rank)
            member["aliases"] = aliases
            member["hourly_activity"] = hourly
            member["top_partners"] = top_partners
            member["active_days"] = active_days
            member["peak_day"] = peak_day
            member["night_msg_count"] = night_msg_count
            member["night_ratio"] = night_ratio
            member["msg_type_breakdown"] = msg_type_breakdown
            member["recent_media"] = recent_media
            return member

    def update_member_meta(
        self,
        archive_id: str,
        uin: int,
        custom_alias: Optional[str] = None,
        custom_tags: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        with self.connect(archive_id, readonly=False) as conn:
            row = conn.execute("SELECT 1 FROM members WHERE uin = ?", (uin,)).fetchone()
            if not row:
                raise FileNotFoundError(f"Member {uin} not found")
            if custom_alias is not None:
                conn.execute(
                    "UPDATE members SET custom_alias = ? WHERE uin = ?",
                    (custom_alias.strip(), uin),
                )
            if custom_tags is not None:
                clean_tags = [str(t).strip() for t in custom_tags if str(t).strip()]
                conn.execute(
                    "UPDATE members SET custom_tags_json = ? WHERE uin = ?",
                    (json.dumps(clean_tags, ensure_ascii=False), uin),
                )
            conn.commit()
        self.invalidate_cache(archive_id)
        return self.get_member_profile(archive_id, uin)

    def get_media_gallery(
        self,
        archive_id: str,
        media_type: str = "image",
        sender_uin: Optional[int] = None,
        month: str = "",
        include_missing: bool = False,
        page: int = 1,
        page_size: int = 60,
    ) -> Dict[str, Any]:
        page = max(1, page)
        page_size = max(1, min(page_size, 200))
        where = ["ma.media_type = ?"]
        params: List[Any] = [media_type]
        if not include_missing:
            where.append("ma.is_missing = 0")
        if sender_uin:
            where.append("ma.sender_uin = ?")
            params.append(sender_uin)
        if month:
            where.append("ma.date_day LIKE ?")
            params.append(f"{month}%")

        clause = "WHERE " + " AND ".join(where)
        with self.connect(archive_id, readonly=True) as conn:
            total = conn.execute(f"SELECT COUNT(*) FROM media_assets ma {clause}", params).fetchone()[0]
            rows = conn.execute(
                f"""
                SELECT ma.*, m.sender_name_snapshot, mem.custom_alias, mem.latest_card, mem.latest_nick
                FROM media_assets ma
                LEFT JOIN messages m ON m.id = ma.msg_id
                LEFT JOIN members mem ON mem.uin = ma.sender_uin
                {clause}
                ORDER BY ma.timestamp DESC, ma.id DESC
                LIMIT ? OFFSET ?
                """,
                [*params, page_size, (page - 1) * page_size],
            ).fetchall()

            items = []
            for r in rows:
                rel = r["orig_rel_path"]
                thumb = r["thumb_rel_path"] or rel
                items.append(
                    {
                        "id": int(r["id"]),
                        "msg_id": int(r["msg_id"]),
                        "sender_uin": int(r["sender_uin"]),
                        "sender_name": r["custom_alias"] or r["sender_name_snapshot"] or r["latest_card"] or r["latest_nick"] or str(r["sender_uin"]),
                        "timestamp": int(r["timestamp"]),
                        "date_day": r["date_day"],
                        "media_type": r["media_type"],
                        "file_name": r["file_name"],
                        "file_size": int(r["file_size"]),
                        "duration_sec": int(r["duration_sec"]),
                        "width": int(r["width"]),
                        "height": int(r["height"]),
                        "is_missing": bool(r["is_missing"]),
                        "url": f"/api/archives/{archive_id}/media/{rel}" if rel else "",
                        "thumb_url": f"/api/archives/{archive_id}/media/{thumb}" if thumb else "",
                    }
                )
            return {"total": int(total), "page": page, "page_size": page_size, "items": items}

    def get_analytics(self, archive_id: str) -> Dict[str, Any]:
        """Calendar heatmap, monthly totals, peak days, top speakers, night owls, media kings & reply pairs."""
        sig = self._archive_db_signature(archive_id)
        with self._cache_lock:
            cached = self._analytics_cache.get(archive_id)
            if cached and cached[0] == sig:
                return cached[1]
        with self.connect(archive_id, readonly=True) as conn:
            daily = [
                dict(r)
                for r in conn.execute(
                    "SELECT date_day, msg_count, active_senders, media_count FROM daily_stats ORDER BY date_day ASC"
                ).fetchall()
            ]
            peak_days = [
                dict(r)
                for r in conn.execute(
                    "SELECT date_day, msg_count, active_senders, media_count FROM daily_stats ORDER BY msg_count DESC LIMIT 20"
                ).fetchall()
            ]
            monthly = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT substr(date_day, 1, 7) AS month,
                           SUM(msg_count) AS msg_count,
                           SUM(media_count) AS media_count,
                           COUNT(*) AS active_days
                    FROM daily_stats
                    GROUP BY month ORDER BY month ASC
                    """
                ).fetchall()
            ]
            top_speakers = [
                self._format_member(r, archive_id)
                for r in conn.execute(
                    "SELECT * FROM members WHERE msg_count > 0 ORDER BY msg_count DESC LIMIT 30"
                ).fetchall()
            ]
            type_counts = {
                r["msg_type"]: int(r["cnt"])
                for r in conn.execute(
                    "SELECT msg_type, COUNT(*) AS cnt FROM messages GROUP BY msg_type ORDER BY cnt DESC"
                ).fetchall()
            }
            # Covering-index hourly distribution (UTC+8)
            hourly = [0] * 24
            for h, cnt in conn.execute(
                """
                SELECT ((timestamp + 28800) % 86400) / 3600 AS hr, COUNT(*)
                FROM messages WHERE timestamp > 0 GROUP BY hr
                """
            ).fetchall():
                if h is not None and 0 <= h < 24:
                    hourly[int(h)] = int(cnt)

            # Summary + weekday distribution + longest consecutive-day streak in O(days)
            weekday_distribution = [0] * 7
            best_streak = 0
            best_start = ""
            best_end = ""
            cur_streak = 0
            cur_start = ""
            prev_date = None

            for d in daily:
                ds = d["date_day"]
                try:
                    dt = datetime.strptime(ds, "%Y-%m-%d").date()
                except ValueError:
                    continue
                weekday_distribution[dt.weekday()] += int(d["msg_count"])
                if prev_date is not None and dt == prev_date + timedelta(days=1):
                    cur_streak += 1
                else:
                    cur_streak = 1
                    cur_start = ds
                prev_date = dt
                if cur_streak > best_streak:
                    best_streak = cur_streak
                    best_start = cur_start
                    best_end = ds

            mem_stats = conn.execute(
                """
                SELECT COUNT(*) AS total_members,
                       COALESCE(SUM(CASE WHEN msg_count > 0 THEN 1 ELSE 0 END), 0) AS active_members
                FROM members
                """
            ).fetchone()
            total_media = int(
                conn.execute("SELECT COUNT(*) FROM media_assets WHERE is_missing = 0").fetchone()[0]
            )
            total_messages = sum(type_counts.values())
            active_days = len(daily)
            summary = {
                "total_messages": int(total_messages),
                "total_members": int(mem_stats["total_members"] or 0),
                "active_members": int(mem_stats["active_members"] or 0),
                "active_days": active_days,
                "total_media": total_media,
                "avg_daily_messages": round(total_messages / active_days, 1) if active_days > 0 else 0.0,
                "longest_streak_days": best_streak,
                "longest_streak_start": best_start,
                "longest_streak_end": best_end,
                "first_date": daily[0]["date_day"] if daily else "",
                "last_date": daily[-1]["date_day"] if daily else "",
            }

            # Helper to batch-fetch member display metadata
            def _fetch_member_meta(uins: List[int]) -> Dict[int, Dict[str, Any]]:
                uniq = [u for u in set(uins) if u > 0]
                if not uniq:
                    return {}
                ph = ",".join("?" * len(uniq))
                res: Dict[int, Dict[str, Any]] = {}
                for mr in conn.execute(
                    f"""
                    SELECT uin, latest_nick, latest_card, custom_alias, msg_count,
                           custom_avatar_path, avatar_override_enabled,
                           custom_avatar_updated_at, cached_avatar_updated_at
                    FROM members WHERE uin IN ({ph})
                    """,
                    uniq,
                ).fetchall():
                    u = int(mr["uin"])
                    res[u] = {
                        "display_name": mr["custom_alias"] or mr["latest_card"] or mr["latest_nick"] or str(u),
                        "avatar_url": self._member_avatar_url(mr, archive_id),
                        "msg_count": int(mr["msg_count"] or 0),
                    }
                return res

            # Night owls (00:00..04:59 Beijing time, uses idx_messages_sender_time covering index)
            night_rows = conn.execute(
                """
                SELECT sender_uin, COUNT(*) AS night_msg_count
                FROM messages
                WHERE sender_uin > 0 AND timestamp > 0
                  AND ((timestamp + 28800) % 86400) < 18000
                GROUP BY sender_uin
                ORDER BY night_msg_count DESC
                """
            ).fetchall()
            night_meta = _fetch_member_meta([int(r["sender_uin"]) for r in night_rows])
            all_night: List[Dict[str, Any]] = []
            for r in night_rows:
                u = int(r["sender_uin"])
                nc = int(r["night_msg_count"])
                meta = night_meta.get(u)
                tc = meta["msg_count"] if meta and meta["msg_count"] > 0 else nc
                all_night.append(
                    {
                        "uin": u,
                        "display_name": meta["display_name"] if meta else str(u),
                        "avatar_url": meta["avatar_url"] if meta else f"/api/archives/{archive_id}/avatars/{u}",
                        "night_msg_count": nc,
                        "total_msg_count": tc,
                        "night_ratio": round(nc / tc * 100, 1) if tc > 0 else 0.0,
                    }
                )
            qualified_night = [x for x in all_night if x["total_msg_count"] >= 20]
            night_owls = qualified_night[:10] if qualified_night else all_night[:10]

            # Media kings (top 10 by media_count DESC with image/emoji/video breakdown)
            mk_rows = conn.execute(
                """
                SELECT sender_uin,
                       COUNT(*) AS media_count,
                       SUM(CASE WHEN media_type = 'image' THEN 1 ELSE 0 END) AS image_count,
                       SUM(CASE WHEN media_type = 'emoji' THEN 1 ELSE 0 END) AS emoji_count,
                       SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) AS video_count
                FROM media_assets
                WHERE sender_uin > 0
                GROUP BY sender_uin
                ORDER BY media_count DESC
                LIMIT 10
                """
            ).fetchall()
            mk_meta = _fetch_member_meta([int(r["sender_uin"]) for r in mk_rows])
            media_kings = []
            for r in mk_rows:
                u = int(r["sender_uin"])
                meta = mk_meta.get(u)
                media_kings.append(
                    {
                        "uin": u,
                        "display_name": meta["display_name"] if meta else str(u),
                        "avatar_url": meta["avatar_url"] if meta else f"/api/archives/{archive_id}/avatars/{u}",
                        "media_count": int(r["media_count"]),
                        "image_count": int(r["image_count"] or 0),
                        "emoji_count": int(r["emoji_count"] or 0),
                        "video_count": int(r["video_count"] or 0),
                    }
                )

            # Top 12 bi-directional reply pairs (uses idx_messages_reply_seq & idx_messages_seq)
            pair_rows = conn.execute(
                """
                SELECT
                    CASE WHEN m1.sender_uin < m2.sender_uin THEN m1.sender_uin ELSE m2.sender_uin END AS uin_a,
                    CASE WHEN m1.sender_uin < m2.sender_uin THEN m2.sender_uin ELSE m1.sender_uin END AS uin_b,
                    COUNT(*) AS total_replies,
                    SUM(CASE WHEN m1.sender_uin < m2.sender_uin THEN 1 ELSE 0 END) AS a_to_b,
                    SUM(CASE WHEN m1.sender_uin > m2.sender_uin THEN 1 ELSE 0 END) AS b_to_a
                FROM messages m1
                JOIN messages m2 ON m2.msg_seq = m1.reply_to_seq
                WHERE m1.reply_to_seq > 0
                  AND m1.sender_uin > 0
                  AND m2.sender_uin > 0
                  AND m1.sender_uin != m2.sender_uin
                GROUP BY uin_a, uin_b
                ORDER BY total_replies DESC
                LIMIT 12
                """
            ).fetchall()
            pair_uins: List[int] = []
            for pr in pair_rows:
                pair_uins.append(int(pr["uin_a"]))
                pair_uins.append(int(pr["uin_b"]))
            pair_meta = _fetch_member_meta(pair_uins)
            top_reply_pairs = []
            for pr in pair_rows:
                ua = int(pr["uin_a"])
                ub = int(pr["uin_b"])
                ma = pair_meta.get(ua)
                mb = pair_meta.get(ub)
                top_reply_pairs.append(
                    {
                        "uin_a": ua,
                        "name_a": ma["display_name"] if ma else str(ua),
                        "avatar_a": ma["avatar_url"] if ma else f"/api/archives/{archive_id}/avatars/{ua}",
                        "uin_b": ub,
                        "name_b": mb["display_name"] if mb else str(ub),
                        "avatar_b": mb["avatar_url"] if mb else f"/api/archives/{archive_id}/avatars/{ub}",
                        "total_replies": int(pr["total_replies"]),
                        "a_to_b": int(pr["a_to_b"] or 0),
                        "b_to_a": int(pr["b_to_a"] or 0),
                    }
                )

            result = {
                "daily_heatmap": daily,
                "peak_days": peak_days,
                "monthly": monthly,
                "top_speakers": top_speakers,
                "type_counts": type_counts,
                "hourly_distribution": hourly,
                "summary": summary,
                "weekday_distribution": weekday_distribution,
                "night_owls": night_owls,
                "media_kings": media_kings,
                "top_reply_pairs": top_reply_pairs,
            }
            with self._cache_lock:
                self._analytics_cache[archive_id] = (sig, result)
            return result

    # ── Collections & Bookmarks ──────────────────────────────────────────────

    def list_collections(self, archive_id: str) -> List[Dict[str, Any]]:
        with self.connect(archive_id, readonly=True) as conn:
            rows = conn.execute(
                """
                SELECT c.*, COUNT(b.id) AS bookmark_count
                FROM collections c
                LEFT JOIN bookmarks b ON b.collection_id = c.id
                GROUP BY c.id ORDER BY c.created_at DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def create_collection(
        self, archive_id: str, name: str, description: str = "", color: str = "#3b82f6"
    ) -> Dict[str, Any]:
        now = int(time.time())
        with self.connect(archive_id, readonly=False) as conn:
            cur = conn.execute(
                "INSERT INTO collections (name, description, color, created_at) VALUES (?, ?, ?, ?)",
                (name.strip(), description.strip(), color, now),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM collections WHERE id = ?", (cur.lastrowid,)).fetchone()
            out = dict(row)
            out["bookmark_count"] = 0
            return out

    def list_bookmarks(
        self, archive_id: str, collection_id: Optional[int] = None
    ) -> List[Dict[str, Any]]:
        where = "WHERE b.collection_id = ?" if collection_id is not None else ""
        params = [collection_id] if collection_id is not None else []
        with self.connect(archive_id, readonly=True) as conn:
            rows = conn.execute(
                f"""
                SELECT b.*, m.timestamp AS start_ts, m.date_day, m.sender_name_snapshot, m.plain_text AS preview_text
                FROM bookmarks b
                LEFT JOIN messages m ON m.id = b.start_msg_id
                {where}
                ORDER BY b.created_at DESC
                """,
                params,
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["tags"] = _safe_json(d.pop("tags_json", "[]"), [])
                out.append(d)
            return out

    def create_bookmark(
        self,
        archive_id: str,
        start_msg_id: int,
        end_msg_id: Optional[int] = None,
        collection_id: Optional[int] = None,
        title: str = "",
        note: str = "",
        tags: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        now = int(time.time())
        end_id = end_msg_id or start_msg_id
        if end_id < start_msg_id:
            start_msg_id, end_id = end_id, start_msg_id
        tags_json = json.dumps([t.strip() for t in (tags or []) if t.strip()], ensure_ascii=False)
        with self.connect(archive_id, readonly=False) as conn:
            cur = conn.execute(
                """
                INSERT INTO bookmarks (collection_id, start_msg_id, end_msg_id, title, note, tags_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (collection_id, start_msg_id, end_id, title.strip(), note.strip(), tags_json, now),
            )
            conn.commit()
            bid = cur.lastrowid
            row = conn.execute("SELECT * FROM bookmarks WHERE id = ?", (bid,)).fetchone()
            d = dict(row)
            d["tags"] = _safe_json(d.pop("tags_json", "[]"), [])
            return d

    def delete_bookmark(self, archive_id: str, bookmark_id: int) -> bool:
        with self.connect(archive_id, readonly=False) as conn:
            cur = conn.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
            conn.commit()
            return cur.rowcount > 0
