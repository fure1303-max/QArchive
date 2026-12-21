"""Option-A self-contained group archive builder and multi-source dedup merger."""

from __future__ import annotations

import datetime
import hashlib
import json
import sqlite3
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from qarchive.parser import MediaCollector, NtDataIndex, parse_group_message_blobs
from qarchive.storage.schema import init_archive_db
from qarchive.storage.tokenizer import segment_for_fts

ProgressCallback = Callable[[str, int, int], None]

_TZ_CN = datetime.timezone(datetime.timedelta(hours=8))


@dataclass
class GroupSummary:
    group_id: int
    group_name: str
    msg_count: int
    sender_count: int
    first_ts: int
    last_ts: int


@dataclass
class ImportReport:
    group_id: int
    group_name: str
    archive_dir: Path
    scanned_rows: int = 0
    inserted_messages: int = 0
    skipped_duplicates: int = 0
    upgraded_media: int = 0
    media_copied: int = 0
    media_deduped: int = 0
    media_missing: int = 0
    members_count: int = 0
    aliases_count: int = 0
    cached_local_avatars: int = 0
    elapsed_sec: float = 0.0
    msg_type_counts: Dict[str, int] = field(default_factory=dict)


def _load_group_names(decrypted_dir: Path) -> Dict[int, str]:
    names: Dict[int, str] = {}
    gpath = decrypted_dir / "group_info.db"
    if not gpath.is_file():
        return names
    conn = sqlite3.connect(str(gpath))
    try:
        for gid, gname in conn.execute(
            'SELECT "60001", "60007" FROM group_detail_info_ver1'
        ).fetchall():
            if gid and gname:
                names[int(gid)] = str(gname)
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return names


def _salvage_rowid_ranges(
    conn: sqlite3.Connection,
    sql_template: str,
    extra_params: Tuple = (),
    chunk_size: int = 20000,
):
    """Yield rows from group_msg_table using rowid chunking + bisection to skip corrupt B-tree pages."""
    try:
        min_row = conn.execute("SELECT MIN(rowid), MAX(rowid) FROM group_msg_table").fetchone()
    except sqlite3.DatabaseError:
        min_row = (1, 50_000_000)
    lo_all = int(min_row[0] or 1) if min_row else 1
    hi_all = int(min_row[1] or 0) if min_row else 0
    if hi_all < lo_all:
        return

    def _fetch_range(lo: int, hi: int) -> None:
        try:
            batch = conn.execute(sql_template, (lo, hi, *extra_params)).fetchall()
            for r in batch:
                yield r
        except sqlite3.DatabaseError:
            if lo >= hi:
                return
            mid = (lo + hi) // 2
            yield from _fetch_range(lo, mid)
            yield from _fetch_range(mid + 1, hi)

    cur = lo_all
    while cur <= hi_all:
        end = min(cur + chunk_size - 1, hi_all)
        yield from _fetch_range(cur, end)
        cur = end + 1


def list_available_groups(decrypted_dir: Path) -> List[GroupSummary]:
    """Scan decrypted nt_msg.db + optional group_info.db and list all archivable groups."""
    msg_db = decrypted_dir / "nt_msg.db"
    if not msg_db.is_file():
        raise FileNotFoundError(f"Decrypted nt_msg.db not found in {decrypted_dir}")

    group_names = _load_group_names(decrypted_dir)
    conn = sqlite3.connect(str(msg_db))
    summaries: List[GroupSummary] = []
    try:
        rows = None
        for table_clause in ("group_msg_table", "group_msg_table NOT INDEXED"):
            try:
                rows = conn.execute(
                    f"""
                    SELECT "40027", COUNT(*), COUNT(DISTINCT "40033"),
                           MIN(CASE WHEN "40050" > 0 THEN "40050" END),
                           MAX("40050")
                    FROM {table_clause}
                    WHERE "40027" IS NOT NULL AND "40027" > 0
                    GROUP BY "40027"
                    ORDER BY COUNT(*) DESC
                    """
                ).fetchall()
                break
            except sqlite3.DatabaseError:
                rows = None

        if rows is not None:
            for gid, cnt, senders, tmin, tmax in rows:
                gid_i = int(gid)
                summaries.append(
                    GroupSummary(
                        group_id=gid_i,
                        group_name=group_names.get(gid_i, f"群 {gid_i}"),
                        msg_count=int(cnt),
                        sender_count=int(senders or 0),
                        first_ts=int(tmin or 0),
                        last_ts=int(tmax or 0),
                    )
                )
        else:
            # Last-resort salvage: scan table by rowid ranges, skipping any corrupt page
            agg: Dict[int, list] = {}
            for gid, sender, ts in _salvage_rowid_ranges(
                conn,
                'SELECT "40027", "40033", "40050" FROM group_msg_table NOT INDEXED '
                'WHERE rowid >= ? AND rowid <= ? AND "40027" IS NOT NULL AND "40027" > 0',
            ):
                gid_i = int(gid)
                ts_i = int(ts or 0)
                st = agg.get(gid_i)
                if st is None:
                    st = [0, set(), ts_i if ts_i > 0 else 0, ts_i]
                    agg[gid_i] = st
                st[0] += 1
                if sender is not None:
                    st[1].add(sender)
                if ts_i > 0:
                    if st[2] == 0 or ts_i < st[2]:
                        st[2] = ts_i
                    if ts_i > st[3]:
                        st[3] = ts_i
            for gid_i, st in sorted(agg.items(), key=lambda kv: kv[1][0], reverse=True):
                summaries.append(
                    GroupSummary(
                        group_id=gid_i,
                        group_name=group_names.get(gid_i, f"群 {gid_i}"),
                        msg_count=int(st[0]),
                        sender_count=len(st[1]),
                        first_ts=int(st[2]),
                        last_ts=int(st[3]),
                    )
                )
    finally:
        conn.close()
    return summaries


def _load_member_directory(
    decrypted_dir: Path, group_id: int
) -> Tuple[Dict[int, dict], Dict[str, int]]:
    """Load member profiles & uid->uin mapping from group_info.db and profile_info.db."""
    members: Dict[int, dict] = {}
    uid_to_uin: Dict[str, int] = {}

    p_db = decrypted_dir / "profile_info.db"
    if p_db.is_file():
        conn = sqlite3.connect(str(p_db))
        try:
            for uid, uin, nick in conn.execute(
                'SELECT "1000", "1002", "20002" FROM profile_info_v6 WHERE "1002" > 0'
            ).fetchall():
                uin_i = int(uin)
                uid_s = str(uid or "")
                if uid_s:
                    uid_to_uin[uid_s] = uin_i
                members[uin_i] = {
                    "uin": uin_i,
                    "uid": uid_s,
                    "nick": str(nick or ""),
                    "card": "",
                    "role": 0,
                    "level": 0,
                }
        except sqlite3.Error:
            pass
        finally:
            conn.close()

    g_db = decrypted_dir / "group_info.db"
    if g_db.is_file():
        conn = sqlite3.connect(str(g_db))
        try:
            for uid, uin, nick, card, role, level in conn.execute(
                """
                SELECT "1000", "1002", "20002", "64029", "64012", "64020"
                FROM group_member3
                WHERE "60001" = ? AND "1002" > 0
                """,
                (group_id,),
            ).fetchall():
                uin_i = int(uin)
                uid_s = str(uid or "")
                if uid_s:
                    uid_to_uin[uid_s] = uin_i
                entry = members.setdefault(
                    uin_i,
                    {"uin": uin_i, "uid": uid_s, "nick": "", "card": "", "role": 0, "level": 0},
                )
                if uid_s:
                    entry["uid"] = uid_s
                if nick:
                    entry["nick"] = str(nick)
                if card:
                    entry["card"] = str(card)
                if role:
                    entry["role"] = int(role)
                if level:
                    entry["level"] = int(level)
        except sqlite3.Error:
            pass
        finally:
            conn.close()

    return members, uid_to_uin


def _ts_to_day(ts: int) -> str:
    if ts <= 0:
        return "1970-01-01"
    return datetime.datetime.fromtimestamp(ts, tz=_TZ_CN).strftime("%Y-%m-%d")


def _compute_dedup_key(
    group_id: int,
    msg_seq: int,
    msg_random: int,
    ts: int,
    msg_type: str,
    sender_uin: int,
    sender_uid: str,
    plain_text: str,
    segments_json: str,
) -> str:
    if msg_seq > 0 and msg_random != 0 and msg_type != "system":
        return f"seq:{group_id}:{msg_seq}:{msg_random}"
    h = hashlib.sha1(f"{plain_text}\0{segments_json}".encode("utf-8")).hexdigest()[:16]
    who = str(sender_uin) if sender_uin else sender_uid
    return f"sys:{group_id}:{ts}:{msg_seq}:{msg_type}:{who}:{h}"


def _sync_local_cached_avatars(
    archive_conn: sqlite3.Connection,
    archive_dir: Path,
    nt_index: NtDataIndex,
) -> int:
    """Copy locally cached NTQQ user avatars into avatars/cached/ without touching custom/."""
    if not nt_index.user_avatars:
        return 0
    cached_dir = archive_dir / "avatars" / "cached"
    cached_dir.mkdir(parents=True, exist_ok=True)

    now = int(time.time())
    copied = 0
    rows = archive_conn.execute(
        "SELECT uin, uid, cached_avatar_path FROM members"
    ).fetchall()
    updates = []
    for uin, uid, existing_cached in rows:
        if existing_cached and (archive_dir / existing_cached).is_file():
            continue
        src = nt_index.user_avatars.get(str(uin)) or (
            nt_index.user_avatars.get(uid.lower()) if uid else None
        )
        if not src or not src.is_file():
            continue
        ext = src.suffix.lower() or ".jpg"
        dst = cached_dir / f"{uin}{ext}"
        if not dst.exists():
            try:
                import shutil
                shutil.copy2(src, dst)
            except OSError:
                continue
        rel = f"avatars/cached/{uin}{ext}"
        updates.append((rel, "nt_local", now, uin))
        copied += 1

    if updates:
        archive_conn.executemany(
            """
            UPDATE members
            SET cached_avatar_path = ?, cached_avatar_source = ?, cached_avatar_updated_at = ?
            WHERE uin = ?
            """,
            updates,
        )
        archive_conn.commit()
    return copied


def build_or_merge_archive(
    decrypted_dir: Path,
    group_id: int,
    archive_dir: Path,
    nt_data_dir: Optional[Path] = None,
    source_tag: str = "default",
    batch_size: int = 5000,
    progress_cb: Optional[ProgressCallback] = None,
) -> ImportReport:
    """Build a self-contained Option-A archive (or merge into an existing one)."""
    t0 = time.time()
    msg_db = decrypted_dir / "nt_msg.db"
    if not msg_db.is_file():
        raise FileNotFoundError(f"Decrypted nt_msg.db not found: {msg_db}")

    group_names = _load_group_names(decrypted_dir)
    group_name = group_names.get(group_id, f"群 {group_id}")

    archive_dir.mkdir(parents=True, exist_ok=True)
    (archive_dir / "media").mkdir(exist_ok=True)
    (archive_dir / "avatars" / "custom").mkdir(parents=True, exist_ok=True)
    (archive_dir / "avatars" / "cached").mkdir(parents=True, exist_ok=True)
    (archive_dir / "cache").mkdir(exist_ok=True)

    if progress_cb:
        progress_cb("Indexing nt_data media files", 0, 1)
    nt_index = NtDataIndex(nt_data_dir)
    collector = MediaCollector(archive_dir, nt_index)

    member_dir, uid_to_uin = _load_member_directory(decrypted_dir, group_id)

    src_conn = sqlite3.connect(str(msg_db))
    use_not_indexed = False
    try:
        total_src = src_conn.execute(
            'SELECT COUNT(*) FROM group_msg_table WHERE "40027" = ?', (group_id,)
        ).fetchone()[0]
    except sqlite3.DatabaseError:
        use_not_indexed = True
        try:
            total_src = src_conn.execute(
                'SELECT COUNT(*) FROM group_msg_table NOT INDEXED WHERE "40027" = ?', (group_id,)
            ).fetchone()[0]
        except sqlite3.DatabaseError:
            total_src = 0

    dst_conn = init_archive_db(archive_dir / "archive.db")
    dst_conn.execute("PRAGMA cache_size = -65536;")
    dst_conn.execute("PRAGMA temp_store = MEMORY;")

    # Preload existing dedup_key -> msg_id for fast multi-source merge & media upgrade
    existing_keys: Dict[str, int] = dict(
        dst_conn.execute("SELECT dedup_key, id FROM messages").fetchall()
    )

    report = ImportReport(
        group_id=group_id,
        group_name=group_name,
        archive_dir=archive_dir,
    )

    # Track observed member info & aliases in memory during stream
    seen_members: Dict[int, dict] = {}
    alias_agg: Dict[Tuple[int, str], List[int]] = {}  # (uin, alias) -> [first_ts, last_ts, count]

    def _iter_source_batches():
        tbl = "group_msg_table NOT INDEXED" if use_not_indexed else "group_msg_table"
        sql = f"""
            SELECT "40001", "40002", "40003", "40050", "40033", "40020",
                   "40090", "40093", "40800", "40850", "40900", "40062"
            FROM {tbl}
            WHERE "40027" = ?
            ORDER BY "40050" ASC, "40003" ASC, "40001" ASC
        """
        try:
            cur = src_conn.execute(sql, (group_id,))
            while True:
                batch = cur.fetchmany(batch_size)
                if not batch:
                    break
                yield batch
            return
        except sqlite3.DatabaseError:
            if not use_not_indexed:
                try:
                    cur = src_conn.execute(
                        sql.replace("FROM group_msg_table", "FROM group_msg_table NOT INDEXED"),
                        (group_id,),
                    )
                    while True:
                        batch = cur.fetchmany(batch_size)
                        if not batch:
                            break
                        yield batch
                    return
                except sqlite3.DatabaseError:
                    pass

        # Last-resort salvage by rowid range (skips corrupt B-tree pages)
        buf = []
        for row in _salvage_rowid_ranges(
            src_conn,
            'SELECT "40001", "40002", "40003", "40050", "40033", "40020", '
            '"40090", "40093", "40800", "40850", "40900", "40062" '
            'FROM group_msg_table NOT INDEXED '
            'WHERE rowid >= ? AND rowid <= ? AND "40027" = ?',
            extra_params=(group_id,),
        ):
            buf.append(row)
            if len(buf) >= batch_size:
                yield buf
                buf = []
        if buf:
            yield buf

    processed = 0
    for rows in _iter_source_batches():

        with dst_conn:
            for (
                _msg_id,
                msg_random,
                msg_seq,
                ts,
                sender_uin,
                sender_uid,
                card,
                nick,
                b40800,
                reply_seq_col,
                b40900,
                b40062,
            ) in rows:
                processed += 1
                ts_i = int(ts or 0)
                seq_i = int(msg_seq or 0)
                rand_i = int(msg_random or 0)
                uid_s = str(sender_uid or "")
                uin_i = int(sender_uin or 0)
                if uin_i == 0 and uid_s in uid_to_uin:
                    uin_i = uid_to_uin[uid_s]

                card_s = str(card or "").strip()
                nick_s = str(nick or "").strip()
                snap_name = card_s or nick_s
                if not snap_name and uin_i in member_dir:
                    snap_name = member_dir[uin_i]["card"] or member_dir[uin_i]["nick"]

                parsed = parse_group_message_blobs(
                    b40800, b40900, b40062, int(reply_seq_col or 0)
                )

                # Resolve & copy referenced media (Option-A MD5 dedup)
                resolved_list = []
                for ref in parsed.media_refs:
                    res = collector.collect(ref)
                    seg = parsed.segments[ref.segment_index]
                    if res.rel_path:
                        seg["rel_path"] = res.rel_path
                    if res.thumb_rel_path:
                        seg["thumb_rel_path"] = res.thumb_rel_path
                    if res.file_size and not seg.get("size"):
                        seg["size"] = res.file_size
                    seg["is_missing"] = res.is_missing
                    resolved_list.append((ref, res))

                segments_json = json.dumps(parsed.segments, ensure_ascii=False, separators=(",", ":"))
                dedup_key = _compute_dedup_key(
                    group_id,
                    seq_i,
                    rand_i,
                    ts_i,
                    parsed.msg_type,
                    uin_i,
                    uid_s,
                    parsed.plain_text,
                    segments_json,
                )

                if dedup_key in existing_keys:
                    report.skipped_duplicates += 1
                    # Media upgrade: if previously missing media is now present, upgrade it!
                    if resolved_list:
                        existing_id = existing_keys[dedup_key]
                        upgraded = False
                        for ref, res in resolved_list:
                            if not res.is_missing and res.rel_path:
                                cur_upd = dst_conn.execute(
                                    """
                                    UPDATE media_assets
                                    SET orig_rel_path = ?, thumb_rel_path = ?, file_size = ?, is_missing = 0
                                    WHERE msg_id = ? AND segment_index = ? AND is_missing = 1
                                    """,
                                    (res.rel_path, res.thumb_rel_path, res.file_size, existing_id, ref.segment_index),
                                )
                                if cur_upd.rowcount > 0:
                                    upgraded = True
                                    report.upgraded_media += 1
                        if upgraded:
                            dst_conn.execute(
                                "UPDATE messages SET segments_json = ? WHERE id = ?",
                                (segments_json, existing_id),
                            )
                    continue

                date_day = _ts_to_day(ts_i)
                reply_preview_json = (
                    json.dumps(parsed.reply_preview, ensure_ascii=False, separators=(",", ":"))
                    if parsed.reply_preview
                    else None
                )
                reactions_json = (
                    json.dumps(parsed.reactions, ensure_ascii=False, separators=(",", ":"))
                    if parsed.reactions
                    else None
                )

                cur_ins = dst_conn.execute(
                    """
                    INSERT INTO messages (
                        dedup_key, group_id, msg_seq, msg_random, timestamp, date_day,
                        sender_uin, sender_uid, sender_name_snapshot, msg_type,
                        plain_text, segments_json, reply_to_seq, reply_preview_json,
                        reactions_json, has_media, source_tag
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        dedup_key,
                        group_id,
                        seq_i,
                        rand_i,
                        ts_i,
                        date_day,
                        uin_i,
                        uid_s,
                        snap_name,
                        parsed.msg_type,
                        parsed.plain_text,
                        segments_json,
                        parsed.reply_to_seq,
                        reply_preview_json,
                        reactions_json,
                        parsed.has_media,
                        source_tag,
                    ),
                )
                new_id = cur_ins.lastrowid
                existing_keys[dedup_key] = new_id
                report.inserted_messages += 1
                report.msg_type_counts[parsed.msg_type] = (
                    report.msg_type_counts.get(parsed.msg_type, 0) + 1
                )

                # Index into FTS5
                seg_text = segment_for_fts(parsed.plain_text)
                if seg_text:
                    dst_conn.execute(
                        "INSERT INTO messages_fts(rowid, content_segmented) VALUES (?, ?)",
                        (new_id, seg_text),
                    )

                # Insert media_assets rows
                for ref, res in resolved_list:
                    dst_conn.execute(
                        """
                        INSERT INTO media_assets (
                            msg_id, segment_index, sender_uin, timestamp, date_day,
                            media_type, md5, file_name, orig_rel_path, thumb_rel_path,
                            file_size, duration_sec, width, height, is_missing
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_id,
                            ref.segment_index,
                            uin_i,
                            ts_i,
                            date_day,
                            ref.media_type,
                            ref.md5,
                            ref.file_name,
                            res.rel_path,
                            res.thumb_rel_path,
                            res.file_size or ref.file_size,
                            ref.duration_sec,
                            ref.width,
                            ref.height,
                            1 if res.is_missing else 0,
                        ),
                    )

                # Track member & alias history
                if uin_i > 0:
                    m = seen_members.get(uin_i)
                    if m is None:
                        base_m = member_dir.get(uin_i, {})
                        m = {
                            "uid": uid_s or base_m.get("uid", ""),
                            "nick": nick_s or base_m.get("nick", ""),
                            "card": card_s or base_m.get("card", ""),
                            "role": base_m.get("role", 0),
                            "level": base_m.get("level", 0),
                        }
                        seen_members[uin_i] = m
                    else:
                        if uid_s:
                            m["uid"] = uid_s
                        if nick_s:
                            m["nick"] = nick_s
                        if card_s:
                            m["card"] = card_s

                    for alias in {x for x in (card_s, nick_s) if x}:
                        ak = (uin_i, alias)
                        a_rec = alias_agg.get(ak)
                        if a_rec is None:
                            alias_agg[ak] = [ts_i, ts_i, 1]
                        else:
                            if ts_i > 0 and (a_rec[0] == 0 or ts_i < a_rec[0]):
                                a_rec[0] = ts_i
                            if ts_i > a_rec[1]:
                                a_rec[1] = ts_i
                            a_rec[2] += 1

        if progress_cb:
            progress_cb("Importing messages", processed, total_src)

    src_conn.close()

    # Upsert members (preserving custom avatars/aliases/tags!)
    if progress_cb:
        progress_cb("Updating member directory & statistics", 0, 1)

    # Also include non-speaking group members from group_info.db
    for uin_i, info in member_dir.items():
        if uin_i not in seen_members and info.get("role", 0) > 0:
            seen_members[uin_i] = {
                "uid": info["uid"],
                "nick": info["nick"],
                "card": info["card"],
                "role": info["role"],
                "level": info["level"],
            }

    with dst_conn:
        for uin_i, m in seen_members.items():
            dst_conn.execute(
                """
                INSERT INTO members (uin, uid, latest_nick, latest_card, role, level)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(uin) DO UPDATE SET
                    uid = CASE WHEN excluded.uid != '' THEN excluded.uid ELSE members.uid END,
                    latest_nick = CASE WHEN excluded.latest_nick != '' THEN excluded.latest_nick ELSE members.latest_nick END,
                    latest_card = CASE WHEN excluded.latest_card != '' THEN excluded.latest_card ELSE members.latest_card END,
                    role = CASE WHEN excluded.role > 0 THEN excluded.role ELSE members.role END,
                    level = CASE WHEN excluded.level > 0 THEN excluded.level ELSE members.level END
                """,
                (uin_i, m["uid"], m["nick"], m["card"], m["role"], m["level"]),
            )

        for (uin_i, alias), (fts, lts, cnt) in alias_agg.items():
            dst_conn.execute(
                """
                INSERT INTO member_aliases (uin, alias_name, first_ts, last_ts, use_count)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(uin, alias_name) DO UPDATE SET
                    first_ts = CASE
                        WHEN member_aliases.first_ts = 0 THEN excluded.first_ts
                        WHEN excluded.first_ts = 0 THEN member_aliases.first_ts
                        ELSE MIN(member_aliases.first_ts, excluded.first_ts)
                    END,
                    last_ts = MAX(member_aliases.last_ts, excluded.last_ts),
                    use_count = member_aliases.use_count + excluded.use_count
                """,
                (uin_i, alias, fts, lts, cnt),
            )

        # Recompute exact member counts & daily_stats across entire archive (handles multi-source merge accurately)
        dst_conn.execute(
            """
            UPDATE members SET
                msg_count = COALESCE((SELECT COUNT(*) FROM messages WHERE sender_uin = members.uin), 0),
                media_count = COALESCE((SELECT COUNT(*) FROM media_assets WHERE sender_uin = members.uin), 0),
                first_seen_ts = COALESCE((SELECT MIN(timestamp) FROM messages WHERE sender_uin = members.uin AND timestamp > 0), 0),
                last_seen_ts = COALESCE((SELECT MAX(timestamp) FROM messages WHERE sender_uin = members.uin), 0)
            """
        )

        dst_conn.execute("DELETE FROM daily_stats")
        dst_conn.execute(
            """
            INSERT INTO daily_stats (date_day, msg_count, active_senders, media_count)
            SELECT
                date_day,
                COUNT(*),
                COUNT(DISTINCT CASE WHEN sender_uin > 0 THEN sender_uin END),
                SUM(CASE WHEN has_media > 0 THEN 1 ELSE 0 END)
            FROM messages
            WHERE date_day != ''
            GROUP BY date_day
            """
        )

        # Update archive_meta
        total_msgs, min_ts, max_ts = dst_conn.execute(
            "SELECT COUNT(*), COALESCE(MIN(CASE WHEN timestamp>0 THEN timestamp END), 0), COALESCE(MAX(timestamp), 0) FROM messages"
        ).fetchone()
        existing_sources_row = dst_conn.execute(
            "SELECT value FROM archive_meta WHERE key = 'sources_json'"
        ).fetchone()
        sources = json.loads(existing_sources_row[0]) if existing_sources_row else []
        sources.append(
            {
                "source_tag": source_tag,
                "imported_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                "inserted": report.inserted_messages,
                "duplicates": report.skipped_duplicates,
            }
        )
        now_str = time.strftime("%Y-%m-%d %H:%M:%S")
        meta_pairs = [
            ("group_id", str(group_id)),
            ("group_name", group_name),
            ("updated_at", now_str),
            ("total_messages", str(total_msgs)),
            ("first_ts", str(min_ts)),
            ("last_ts", str(max_ts)),
            ("sources_json", json.dumps(sources, ensure_ascii=False)),
        ]
        dst_conn.executemany(
            "INSERT OR REPLACE INTO archive_meta(key, value) VALUES (?, ?)", meta_pairs
        )
        dst_conn.execute(
            "INSERT OR IGNORE INTO archive_meta(key, value) VALUES ('created_at', ?)", (now_str,)
        )

    cached_avatars = _sync_local_cached_avatars(dst_conn, archive_dir, nt_index)

    report.scanned_rows = processed
    report.media_copied = collector.stats_copied
    report.media_deduped = collector.stats_deduped
    report.media_missing = collector.stats_missing
    report.members_count = dst_conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
    report.aliases_count = dst_conn.execute("SELECT COUNT(*) FROM member_aliases").fetchone()[0]
    report.cached_local_avatars = cached_avatars
    report.elapsed_sec = time.time() - t0

    dst_conn.close()
    return report
