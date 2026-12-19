"""Unit tests for QArchive Phase 1: wire decoder, message parser, FTS tokenizer, and Option-A merge."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from qarchive.parser import MediaCollector, NtDataIndex, parse_group_message_blobs
from qarchive.parser.wire import parse_wire
from qarchive.storage import build_fts_query, build_or_merge_archive, segment_for_fts


def _varint(v: int) -> bytes:
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _pb_int(fnum: int, val: int) -> bytes:
    return _varint((fnum << 3) | 0) + _varint(val)


def _pb_bytes(fnum: int, data: bytes) -> bytes:
    return _varint((fnum << 3) | 2) + _varint(len(data)) + data


def _pb_str(fnum: int, s: str) -> bytes:
    return _pb_bytes(fnum, s.encode("utf-8"))


def _wrap_elem(*parts: bytes) -> bytes:
    return _pb_bytes(40800, b"".join(parts))


def test_wire_parser_handles_truncation():
    raw = _pb_int(1, 42) + _pb_str(2, "hello") + b"\x12\x7f"  # truncated length-delimited tail
    fields = parse_wire(raw)
    assert len(fields) == 2
    assert fields[0].number == 1 and fields[0].value == 42
    assert fields[1].number == 2 and fields[1].value == b"hello"


def test_parse_text_at_and_face():
    blob = (
        _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "@Alice "), _pb_int(45102, 2), _pb_int(45104, 12345))
        + _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "早上好"), _pb_int(45102, 0))
        + _wrap_elem(_pb_int(45002, 6), _pb_int(47601, 262), _pb_str(47602, "/脑阔疼"))
    )
    parsed = parse_group_message_blobs(blob)
    assert parsed.msg_type == "text"
    assert parsed.plain_text == "@Alice 早上好/脑阔疼"
    assert [s["type"] for s in parsed.segments] == ["at", "text", "face"]
    assert parsed.segments[0]["uin"] == 12345
    assert parsed.segments[2]["face_id"] == 262


def test_parse_ark_multimsg_and_reactions():
    ark = json.dumps(
        {
            "app": "com.tencent.multimsg",
            "prompt": "[聊天记录]",
            "meta": {
                "detail": {
                    "source": "群聊的聊天记录",
                    "summary": "查看3条转发消息",
                    "news": [{"text": "张三: 哈哈哈"}, {"text": "李四: 确实"}],
                }
            },
        },
        ensure_ascii=False,
    )
    blob = _wrap_elem(_pb_int(45002, 10), _pb_str(47901, ark))
    react_blob = _pb_bytes(40062, _pb_str(48301, "66") + _pb_int(48302, 1) + _pb_int(48303, 5))
    parsed = parse_group_message_blobs(blob, blob_40062=react_blob)
    assert parsed.msg_type == "forward"
    assert "张三: 哈哈哈" in parsed.plain_text
    assert parsed.reactions == [{"emoji_id": "66", "emoji_type": 1, "count": 5}]


def test_tokenizer_and_fts_query():
    seg = segment_for_fts("今天去成都看摄影展")
    assert "成都" in seg and "摄影" in seg
    fts_q, excludes = build_fts_query("成都 摄影 -广告")
    assert "成都" in fts_q and "摄影" in fts_q
    assert excludes == ["广告"]


def _create_mock_decrypted_db(path: Path, include_extra_msg: bool = False) -> None:
    conn = sqlite3.connect(str(path / "nt_msg.db"))
    conn.execute(
        """
        CREATE TABLE group_msg_table (
            "40001" INTEGER PRIMARY KEY, "40002" INTEGER, "40003" INTEGER,
            "40027" INTEGER, "40050" INTEGER, "40033" INTEGER, "40020" TEXT,
            "40090" TEXT, "40093" TEXT, "40800" BLOB, "40850" INTEGER,
            "40900" BLOB, "40062" BLOB
        )
        """
    )
    md5_hex = "a" * 32
    pic_blob = _wrap_elem(
        _pb_int(45002, 2),
        _pb_str(45402, f"{md5_hex}.png"),
        _pb_bytes(45406, bytes.fromhex(md5_hex)),
        _pb_int(45405, 123),
        _pb_int(45411, 100),
        _pb_int(45412, 100),
    )
    txt_blob = _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "回忆太珍贵了"))
    rows = [
        (1, 9001, 10, 100001, 1730640000, 10001, "u_alice", "老名片A", "Alice", txt_blob, 0, None, None),
        (2, 9002, 11, 100001, 1730640060, 10002, "u_bob", "", "Bob", pic_blob, 0, None, None),
    ]
    if include_extra_msg:
        txt2 = _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "朋友补充的早期记录"))
        rows.append((99, 9003, 12, 100001, 1730640120, 10001, "u_alice", "新名片A", "Alice", txt2, 0, None, None))
    conn.executemany("INSERT INTO group_msg_table VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    conn.close()


def test_option_a_merge_media_upgrade_and_custom_avatar_safety(tmp_path: Path):
    src1 = tmp_path / "src1"
    src2 = tmp_path / "src2"
    nt_data2 = tmp_path / "nt_data2"
    archive_dir = tmp_path / "archive_100001"
    src1.mkdir()
    src2.mkdir()
    _create_mock_decrypted_db(src1, include_extra_msg=False)
    _create_mock_decrypted_db(src2, include_extra_msg=True)

    # First import: no nt_data -> image is marked missing
    r1 = build_or_merge_archive(src1, 100001, archive_dir, nt_data_dir=None, source_tag="self")
    assert r1.inserted_messages == 2
    assert r1.media_missing == 1

    # Simulate user uploading a custom avatar for uin 10001
    conn = sqlite3.connect(str(archive_dir / "archive.db"))
    conn.execute(
        "UPDATE members SET custom_avatar_path='avatars/custom/10001.webp', custom_avatar_source='upload' WHERE uin=10001"
    )
    conn.commit()
    conn.close()

    # Second import (friend's data): has the real PNG file + 1 extra msg + duplicate of first 2 msgs
    pic_dir = nt_data2 / "Pic" / "2024-11" / "Ori"
    pic_dir.mkdir(parents=True)
    (pic_dir / ("a" * 32 + ".png")).write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)

    r2 = build_or_merge_archive(src2, 100001, archive_dir, nt_data_dir=nt_data2, source_tag="friend")
    assert r2.inserted_messages == 1
    assert r2.skipped_duplicates == 2
    assert r2.upgraded_media == 1
    assert r2.media_copied == 1

    conn = sqlite3.connect(str(archive_dir / "archive.db"))
    # Verify custom avatar was untouched during merge
    av = conn.execute("SELECT custom_avatar_path, custom_avatar_source FROM members WHERE uin=10001").fetchone()
    assert av == ("avatars/custom/10001.webp", "upload")
    # Verify historical aliases recorded both names for uin 10001
    aliases = {row[0] for row in conn.execute("SELECT alias_name FROM member_aliases WHERE uin=10001").fetchall()}
    assert {"老名片A", "新名片A", "Alice"}.issubset(aliases)
    # Verify upgraded media uses portable relative path and file exists
    rel, missing = conn.execute("SELECT orig_rel_path, is_missing FROM media_assets").fetchone()
    assert missing == 0
    assert rel.startswith("media/pic/aa/")
    assert (archive_dir / rel).is_file()
    conn.close()
