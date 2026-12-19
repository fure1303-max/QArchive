"""Unified CLI entrypoint for QArchive."""

from __future__ import annotations

import argparse
import datetime
import sqlite3
import sys
import time
from pathlib import Path

from qarchive.config import discover_ntqq_accounts, get_archives_dir, get_decrypted_dir
from qarchive.crypto import decrypt_directory
from qarchive.storage import build_fts_query, build_or_merge_archive, list_available_groups


def _fmt_ts(ts: int) -> str:
    if not ts:
        return "?"
    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")


def _cmd_discover(_args: argparse.Namespace) -> None:
    accounts = discover_ntqq_accounts()
    if not accounts:
        print("No NTQQ accounts auto-discovered. Use --db-dir to specify manually.")
        return
    print(f"Discovered {len(accounts)} NTQQ account(s):")
    for acc in accounts:
        mb = acc.nt_msg_size_bytes / 1048576
        print(f"  QQ {acc.qq_number}: nt_msg.db={mb:.1f} MB | db={acc.nt_db_dir}")


def _cmd_decrypt(args: argparse.Namespace) -> None:
    db_dir = Path(args.db_dir)
    out_dir = Path(args.out_dir) if args.out_dir else (get_decrypted_dir() / db_dir.parent.parent.name)
    key_file = Path(args.key_map) if args.key_map else None

    def cb(stage: str, cur: int, total: int) -> None:
        print(f"  [{stage}] {cur:,}/{total:,}", flush=True)

    results = decrypt_directory(db_dir, out_dir, key_file=key_file, progress_cb=cb)
    for r in results:
        if r.ok:
            print(f"[OK]   {r.db_name}: {r.tables} tables ({r.elapsed_sec:.1f}s) -> {r.output_path}")
        else:
            print(f"[FAIL] {r.db_name}: {r.error}")


def _cmd_groups(args: argparse.Namespace) -> None:
    groups = list_available_groups(Path(args.decrypted_dir))
    print(f"Found {len(groups)} group(s):")
    for g in groups[: args.limit]:
        print(
            f"  {g.group_id:>12}  msgs={g.msg_count:>8,}  senders={g.sender_count:>5,}  "
            f"range={_fmt_ts(g.first_ts)} ~ {_fmt_ts(g.last_ts)}  {g.group_name}"
        )


def _cmd_import(args: argparse.Namespace) -> None:
    archive_dir = Path(args.archive_dir) if args.archive_dir else (get_archives_dir() / str(args.group_id))
    nt_data = Path(args.nt_data_dir) if args.nt_data_dir else None

    last_print = [0.0]

    def cb(stage: str, cur: int, total: int) -> None:
        now = time.time()
        if cur == total or now - last_print[0] >= 2.0:
            pct = (cur / total * 100) if total > 0 else 0.0
            print(f"  [{stage}] {cur:,}/{total:,} ({pct:.1f}%)", flush=True)
            last_print[0] = now

    report = build_or_merge_archive(
        decrypted_dir=Path(args.decrypted_dir),
        group_id=args.group_id,
        archive_dir=archive_dir,
        nt_data_dir=nt_data,
        source_tag=args.source_tag,
        progress_cb=cb,
    )
    print("\n=== Archive Build Report ===")
    print(f"  Group:       {report.group_name} ({report.group_id})")
    print(f"  Output:      {report.archive_dir}")
    print(f"  Scanned:     {report.scanned_rows:,}")
    print(f"  Inserted:    {report.inserted_messages:,}  (duplicates skipped: {report.skipped_duplicates:,})")
    print(f"  Members:     {report.members_count:,}  (historical aliases: {report.aliases_count:,})")
    print(
        f"  Media:       copied={report.media_copied:,}, deduped={report.media_deduped:,}, "
        f"missing={report.media_missing:,}, upgraded={report.upgraded_media:,}"
    )
    print(f"  Avatars:     {report.cached_local_avatars:,} locally cached")
    print(f"  Types:       {report.msg_type_counts}")
    print(f"  Elapsed:     {report.elapsed_sec:.2f}s")


def _cmd_search(args: argparse.Namespace) -> None:
    db_path = Path(args.archive_dir) / "archive.db"
    if not db_path.is_file():
        sys.exit(f"Archive DB not found: {db_path}")

    t0 = time.time()
    conn = sqlite3.connect(str(db_path))
    where = []
    params = []

    if args.query:
        fts_q, excludes = build_fts_query(args.query)
        if fts_q:
            where.append("m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)")
            params.append(fts_q)
        for ex in excludes:
            where.append("m.plain_text NOT LIKE ?")
            params.append(f"%{ex}%")
    if args.sender:
        where.append("m.sender_uin = ?")
        params.append(args.sender)
    if args.date_from:
        where.append("m.date_day >= ?")
        params.append(args.date_from)
    if args.date_to:
        where.append("m.date_day <= ?")
        params.append(args.date_to)
    if args.msg_type:
        where.append("m.msg_type = ?")
        params.append(args.msg_type)

    clause = ("WHERE " + " AND ".join(where)) if where else ""
    total = conn.execute(f"SELECT COUNT(*) FROM messages m {clause}", params).fetchone()[0]
    rows = conn.execute(
        f"""
        SELECT m.id, m.timestamp, m.sender_uin, m.sender_name_snapshot, m.msg_type, m.plain_text
        FROM messages m
        {clause}
        ORDER BY m.timestamp DESC, m.id DESC
        LIMIT ?
        """,
        [*params, args.limit],
    ).fetchall()
    elapsed_ms = (time.time() - t0) * 1000
    print(f"Matched {total:,} message(s) in {elapsed_ms:.1f} ms (showing {len(rows)}):")
    for mid, ts, uin, snap, mt, txt in rows:
        print(f"  #{mid} [{_fmt_ts(ts)}] ({mt}) {snap or uin}: {txt[:100]}")
    conn.close()


def _cmd_serve(args: argparse.Namespace) -> None:
    from qarchive.launcher import main as launcher_main

    launch_args = ["--host", args.host, "--port", str(args.port)]
    if not args.open_browser:
        launch_args.append("--no-browser")
    launcher_main(launch_args)


def _cmd_demo(args: argparse.Namespace) -> None:
    from qarchive.demo import create_demo_archive

    out = create_demo_archive(
        archive_dir=Path(args.archive_dir) if args.archive_dir else None,
        overwrite=args.overwrite,
        message_count=args.count,
    )
    print(f"Demo archive ready: {out}")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="qarchive", description="QArchive local QQ group archive CLI")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("discover", help="Auto-discover local NTQQ accounts")

    p_dec = sub.add_parser("decrypt", help="Read-only key extract & decrypt NTQQ databases")
    p_dec.add_argument("--db-dir", required=True)
    p_dec.add_argument("--out-dir", default="")
    p_dec.add_argument("--key-map", default="")

    p_grp = sub.add_parser("groups", help="List available groups in decrypted nt_msg.db")
    p_grp.add_argument("--decrypted-dir", required=True)
    p_grp.add_argument("--limit", type=int, default=30)

    p_imp = sub.add_parser("import", help="Build or merge a self-contained group archive (Option A)")
    p_imp.add_argument("--decrypted-dir", required=True)
    p_imp.add_argument("--group-id", type=int, required=True)
    p_imp.add_argument("--nt-data-dir", default="")
    p_imp.add_argument("--archive-dir", default="")
    p_imp.add_argument("--source-tag", default="default")

    p_sea = sub.add_parser("search", help="Search messages in a QArchive package")
    p_sea.add_argument("--archive-dir", required=True)
    p_sea.add_argument("--query", default="")
    p_sea.add_argument("--sender", type=int, default=0)
    p_sea.add_argument("--from", dest="date_from", default="")
    p_sea.add_argument("--to", dest="date_to", default="")
    p_sea.add_argument("--type", dest="msg_type", default="")
    p_sea.add_argument("--limit", type=int, default=15)

    p_srv = sub.add_parser("serve", help="Start QArchive local Web server (127.0.0.1)")
    p_srv.add_argument("--host", default="127.0.0.1")
    p_srv.add_argument("--port", type=int, default=8765)
    p_srv.add_argument("--open", dest="open_browser", action="store_true", help="Open browser automatically")

    p_demo = sub.add_parser("demo", help="Generate an anonymized synthetic demo archive for preview")
    p_demo.add_argument("--archive-dir", default="")
    p_demo.add_argument("--count", type=int, default=260)
    p_demo.add_argument("--overwrite", action="store_true")

    args = ap.parse_args(argv)
    handlers = {
        "discover": _cmd_discover,
        "decrypt": _cmd_decrypt,
        "groups": _cmd_groups,
        "import": _cmd_import,
        "search": _cmd_search,
        "serve": _cmd_serve,
        "demo": _cmd_demo,
    }
    handlers[args.cmd](args)


if __name__ == "__main__":
    main()
