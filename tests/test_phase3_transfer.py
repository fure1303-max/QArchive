"""Phase 3 tests: enriched analytics, member dossiers & cross-PC portable export/import/merge."""

from __future__ import annotations

import io
import json
import os
import sqlite3
import time
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from qarchive.api import create_app
from qarchive.config import discover_ntqq_accounts, parse_qq_userdata_info_ini
from qarchive.storage import build_or_merge_archive
from tests.test_phase1 import _pb_bytes, _pb_int, _pb_str, _wrap_elem


def _png_bytes(color=(255, 0, 0), size=(64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=color).save(buf, format="PNG")
    return buf.getvalue()


def _wait_transfer_job(client: TestClient, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.time() + timeout
    st = {}
    while time.time() < deadline:
        st = client.get(f"/api/transfer/jobs/{job_id}").json()
        if st.get("status") in ("done", "failed"):
            return st
        time.sleep(0.05)
    raise AssertionError(f"Transfer job {job_id} timed out: {st}")


def _make_nt_msg_db(db_path: Path, rows: list[tuple]) -> None:
    conn = sqlite3.connect(str(db_path))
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
    conn.executemany("INSERT INTO group_msg_table VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    conn.close()


def _seed_rich_archive(tmp_path: Path) -> Path:
    """Create an archive spanning 4 days (3-day streak + gap + 1 day) with replies, night msgs & media."""
    src = tmp_path / "decrypted_rich"
    nt_data = tmp_path / "nt_data_rich"
    archives_dir = tmp_path / "archives_rich"
    src.mkdir(parents=True, exist_ok=True)
    (nt_data / "Pic" / "2025-11" / "Ori").mkdir(parents=True)

    img1_md5 = "1" * 32
    img2_md5 = "2" * 32
    (nt_data / "Pic" / "2025-11" / "Ori" / f"{img1_md5}.png").write_bytes(
        _png_bytes((20, 120, 240), (160, 120))
    )
    (nt_data / "Pic" / "2025-11" / "Ori" / f"{img2_md5}.png").write_bytes(
        _png_bytes((240, 100, 20), (128, 128))
    )

    # Timestamps in UTC+8 (Beijing time):
    # 2024-11-04 (Monday):
    #   02:00 CST = 2024-11-03 18:00 UTC = 1730656800
    #   14:00 CST = 2024-11-04 06:00 UTC = 1730700000
    # 2024-11-05 (Tuesday):
    #   03:00 CST = 1730746800
    #   15:00 CST = 1730790000
    # 2024-11-06 (Wednesday):
    #   16:00 CST = 1730880000
    # 2024-11-09 (Saturday, gap of 2 days):
    #   20:00 CST = 1731153600
    t_mon_night = 1730656800
    t_mon_day = 1730700000
    t_tue_night = 1730746800
    t_tue_day = 1730790000
    t_wed_day = 1730880000
    t_sat_day = 1731153600

    e_txt = lambda s: _wrap_elem(_pb_int(45002, 1), _pb_str(45101, s))
    e_img = lambda md5_hex: _wrap_elem(
        _pb_int(45002, 2),
        _pb_str(45402, f"{md5_hex}.png"),
        _pb_bytes(45406, bytes.fromhex(md5_hex)),
        _pb_int(45405, 420),
        _pb_int(45411, 160),
        _pb_int(45412, 120),
    )
    e_reply = lambda seq, snippet, body: (
        _wrap_elem(_pb_int(45002, 7), _pb_int(47402, seq), _pb_str(47413, snippet))
        + _wrap_elem(_pb_int(45002, 1), _pb_str(45101, body))
    )

    gid = 100001
    rows = [
        # Alice (10001) sends 2 night msgs + 1 daytime msg + 1 reply to Bob
        (1, 201, 100, gid, t_mon_night, 10001, "u_alice", "夜猫Alice", "Alice", e_txt("凌晨两点还在写代码"), 0, None, None),
        (2, 202, 101, gid, t_mon_day, 10002, "u_bob", "摄影Bob", "Bob", e_reply(100, "凌晨两点", "早点睡啊"), 100, None, None),
        (3, 203, 102, gid, t_mon_day + 60, 10002, "u_bob", "摄影Bob", "Bob", e_img(img1_md5), 0, None, None),
        (4, 204, 103, gid, t_tue_night, 10001, "u_alice", "夜猫Alice", "Alice", e_reply(101, "早点睡啊", "刚通宵完"), 101, None, None),
        (5, 205, 104, gid, t_tue_day, 10002, "u_bob", "摄影Bob", "Bob", e_reply(103, "刚通宵完", "服了你了"), 103, None, None),
        (6, 206, 105, gid, t_tue_day + 60, 10002, "u_bob", "摄影Bob", "Bob", e_img(img2_md5), 0, None, None),
        (7, 207, 106, gid, t_wed_day, 10001, "u_alice", "夜猫Alice", "Alice", e_txt("周三下午摸鱼"), 0, None, None),
        (8, 208, 107, gid, t_sat_day, 10003, "u_carol", "Carol", "Carol", e_reply(106, "周三下午", "周末去拍照"), 106, None, None),
    ]
    _make_nt_msg_db(src / "nt_msg.db", rows)
    build_or_merge_archive(src, gid, archives_dir / str(gid), nt_data_dir=nt_data, source_tag="seed")
    return archives_dir


def test_enriched_analytics_and_member_profile(tmp_path: Path):
    archives_dir = _seed_rich_archive(tmp_path)
    client = TestClient(create_app(archives_dir=archives_dir, exports_dir=tmp_path / "exports"))

    ana = client.get("/api/archives/100001/analytics").json()

    # Summary checks
    s = ana["summary"]
    assert s["total_messages"] == 8
    assert s["total_members"] == 3
    assert s["active_members"] == 3
    assert s["active_days"] == 4
    assert s["total_media"] == 2
    assert s["avg_daily_messages"] == 2.0
    assert s["longest_streak_days"] == 3
    assert s["longest_streak_start"] == "2024-11-04"
    assert s["longest_streak_end"] == "2024-11-06"
    assert s["first_date"] == "2024-11-04"
    assert s["last_date"] == "2024-11-09"

    # Weekday distribution: Mon=3, Tue=3, Wed=1, Thu=0, Fri=0, Sat=1, Sun=0
    assert ana["weekday_distribution"] == [3, 3, 1, 0, 0, 1, 0]

    # Night owls: Alice sent 2/3 messages in 00:00..04:59 CST
    assert len(ana["night_owls"]) >= 1
    owl = ana["night_owls"][0]
    assert owl["uin"] == 10001
    assert owl["night_msg_count"] == 2
    assert owl["total_msg_count"] == 3
    assert owl["night_ratio"] == 66.7

    # Media kings: Bob sent 2 images
    assert len(ana["media_kings"]) == 1
    mk = ana["media_kings"][0]
    assert mk["uin"] == 10002
    assert mk["media_count"] == 2
    assert mk["image_count"] == 2
    assert mk["emoji_count"] == 0
    assert mk["video_count"] == 0

    # Top reply pairs: Alice (10001) <-> Bob (10002): Alice->Bob = 1, Bob->Alice = 2, total = 3
    assert len(ana["top_reply_pairs"]) == 2
    top_pair = ana["top_reply_pairs"][0]
    assert top_pair["uin_a"] == 10001
    assert top_pair["uin_b"] == 10002
    assert top_pair["total_replies"] == 3
    assert top_pair["a_to_b"] == 1
    assert top_pair["b_to_a"] == 2

    # Enriched member profile for Alice (10001)
    alice = client.get("/api/archives/100001/members/10001").json()
    assert alice["active_days"] == 3
    assert alice["peak_day"] is not None
    assert alice["peak_day"]["msg_count"] == 1
    assert alice["night_msg_count"] == 2
    assert alice["night_ratio"] == 66.7
    assert alice["msg_type_breakdown"] == {"text": 2, "reply": 1}
    assert alice["recent_media"] == []
    bob_partner = next(p for p in alice["top_partners"] if p["uin"] == 10002)
    assert bob_partner["interactions"] == 3
    assert bob_partner["sent_replies"] == 1
    assert bob_partner["received_replies"] == 2

    # Enriched member profile for Bob (10002) with recent_media
    bob = client.get("/api/archives/100001/members/10002").json()
    assert bob["active_days"] == 2
    assert bob["peak_day"]["msg_count"] == 2
    assert len(bob["recent_media"]) == 2
    first_media = bob["recent_media"][0]
    assert first_media["media_type"] == "image"
    assert first_media["is_missing"] is False
    assert first_media["url"].startswith("/api/archives/100001/media/")
    assert first_media["thumb_url"].startswith("/api/archives/100001/media/")
    alice_partner = next(p for p in bob["top_partners"] if p["uin"] == 10001)
    assert alice_partner["sent_replies"] == 2
    assert alice_partner["received_replies"] == 1


def test_cross_pc_export_import_create_and_smart_merge(tmp_path: Path):
    # ── PC A: build archive with custom avatar, bookmark & media ─────────────
    pc_a_archives = _seed_rich_archive(tmp_path / "pc_a")
    pc_a_exports = tmp_path / "pc_a_exports"
    client_a = TestClient(create_app(archives_dir=pc_a_archives, exports_dir=pc_a_exports))

    # Add a cache junk file inside archive/cache/ to verify export skips cache/
    cache_junk = pc_a_archives / "100001" / "cache" / "temp_thumb.jpg"
    cache_junk.parent.mkdir(parents=True, exist_ok=True)
    cache_junk.write_bytes(b"junk-cache")

    # Upload custom avatar for Alice (10001) and Bob (10002) on PC A
    assert (
        client_a.post(
            "/api/archives/100001/avatars/10001",
            files={"file": ("alice_a.png", _png_bytes((255, 0, 0)), "image/png")},
        ).status_code
        == 200
    )
    assert (
        client_a.post(
            "/api/archives/100001/avatars/10002",
            files={"file": ("bob_a.png", _png_bytes((0, 255, 0)), "image/png")},
        ).status_code
        == 200
    )

    # Create a collection & bookmark on PC A
    col_a = client_a.post("/api/archives/100001/collections", json={"name": "深夜名场面"}).json()
    bm_a = client_a.post(
        "/api/archives/100001/bookmarks",
        json={
            "start_msg_id": 1,
            "end_msg_id": 4,
            "collection_id": col_a["id"],
            "title": "通宵写代码",
            "tags": ["熬夜"],
        },
    ).json()
    assert bm_a["title"] == "通宵写代码"

    # 1) Full export (with custom avatars & bookmarks)
    exp_job = client_a.post(
        "/api/archives/100001/export",
        json={"include_custom_avatars": True, "include_bookmarks": True},
    ).json()
    exp_done = _wait_transfer_job(client_a, exp_job["job_id"])
    assert exp_done["status"] == "done"
    pkg_name = exp_done["result"]["file_name"]
    pkg_path = Path(exp_done["result"]["file_path"])
    assert pkg_path.is_file()
    assert pkg_name.endswith(".qarchive.zip")

    # Verify zip contents: manifest.json + archive.db deflated, media stored, cache skipped
    with zipfile.ZipFile(pkg_path, "r") as zf:
        names = zf.namelist()
        assert "manifest.json" in names
        assert "archive.db" in names
        assert not any(n.startswith("cache/") for n in names)
        assert any(n.startswith("media/") for n in names)
        assert any(n.startswith("avatars/custom/") for n in names)
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["format_version"] == 1
        assert manifest["total_messages"] == 8
        for zi in zf.infolist():
            if zi.filename.startswith("media/"):
                assert zi.compress_type == zipfile.ZIP_STORED

    # List exports & download & security check
    exports_list = client_a.get("/api/transfer/exports").json()["exports"]
    assert len(exports_list) == 1
    assert exports_list[0]["file_name"] == pkg_name
    assert isinstance(exports_list[0]["created_at"], int)
    dl = client_a.get(exports_list[0]["download_url"])
    assert dl.status_code == 200
    assert len(dl.content) == pkg_path.stat().st_size

    # Path traversal blocked on download & delete
    assert client_a.get("/api/transfer/exports/..%2Farchive.db/download").status_code in (400, 404, 405)
    assert client_a.delete("/api/transfer/exports/..%2Farchive.db").status_code in (400, 404, 405)
    assert client_a.get("/api/transfer/exports/..evil.zip/download").status_code == 400
    assert client_a.delete("/api/transfer/exports/..evil.zip").status_code == 400

    # 2) Stripped export (no custom avatars, no bookmarks)
    exp_min_job = client_a.post(
        "/api/archives/100001/export",
        json={"include_custom_avatars": False, "include_bookmarks": False},
    ).json()
    exp_min_done = _wait_transfer_job(client_a, exp_min_job["job_id"])
    assert exp_min_done["status"] == "done"
    min_pkg_path = Path(exp_min_done["result"]["file_path"])
    with zipfile.ZipFile(min_pkg_path, "r") as zf:
        assert not any(n.startswith("avatars/custom/") for n in zf.namelist())

    # ── PC B: Fresh import (create mode) via upload-inspect ──────────────────
    pc_b_archives = tmp_path / "pc_b_archives"
    pc_b_exports = tmp_path / "pc_b_exports"
    client_b = TestClient(create_app(archives_dir=pc_b_archives, exports_dir=pc_b_exports))

    # Zip-slip malicious archive must be rejected!
    evil_zip = tmp_path / "evil.qarchive.zip"
    with zipfile.ZipFile(evil_zip, "w") as zf:
        zf.writestr("archive.db", b"not-even-used")
        zf.writestr("../escape.txt", b"boom")
    r_evil = client_b.post("/api/transfer/import/inspect", json={"package_path": str(evil_zip)})
    assert r_evil.status_code == 400

    # Upload-inspect valid package on PC B
    up_insp = client_b.post(
        "/api/transfer/import/upload-inspect",
        files={"file": (pkg_name, pkg_path.read_bytes(), "application/zip")},
    )
    assert up_insp.status_code == 200
    insp_data = up_insp.json()
    assert insp_data["archive_id"] == "100001"
    assert insp_data["already_exists"] is False
    assert insp_data["mode"] == "create"
    assert insp_data["total_messages"] == 8

    # Execute create import on PC B
    imp_job = client_b.post(
        "/api/transfer/import/execute",
        json={"package_path": insp_data["package_path"]},
    ).json()
    imp_done = _wait_transfer_job(client_b, imp_job["job_id"])
    assert imp_done["status"] == "done"
    assert imp_done["result"]["mode"] == "create"
    assert imp_done["result"]["total_messages"] == 8

    # Verify PC B archive works fully (timeline, FTS search, media, custom avatar, bookmarks)
    assert client_b.get("/api/archives").json()["archives"][0]["total_messages"] == 8
    assert client_b.get("/api/archives/100001/search?q=写代码").json()["total"] == 1
    assert len(client_b.get("/api/archives/100001/bookmarks").json()["bookmarks"]) == 1
    assert client_b.get("/api/archives/100001/avatars/10001").headers["content-type"] == "image/webp"

    # ── PC C: Smart dedup merge with overlapping + new msgs + media upgrade + custom avatar preservation
    pc_c_src = tmp_path / "pc_c_dec"
    pc_c_archives = tmp_path / "pc_c_archives"
    pc_c_exports = tmp_path / "pc_c_exports"
    pc_c_src.mkdir()

    # Seed PC C with partial subset (msgs 1..3 where msg 3's image is MISSING locally!) + 1 unique msg (seq 999)
    img1_md5 = "1" * 32
    e_txt = lambda s: _wrap_elem(_pb_int(45002, 1), _pb_str(45101, s))
    e_img = lambda md5_hex: _wrap_elem(
        _pb_int(45002, 2),
        _pb_str(45402, f"{md5_hex}.png"),
        _pb_bytes(45406, bytes.fromhex(md5_hex)),
        _pb_int(45405, 420),
        _pb_int(45411, 160),
        _pb_int(45412, 120),
    )
    e_reply = lambda seq, snippet, body: (
        _wrap_elem(_pb_int(45002, 7), _pb_int(47402, seq), _pb_str(47413, snippet))
        + _wrap_elem(_pb_int(45002, 1), _pb_str(45101, body))
    )
    rows_c = [
        (1, 201, 100, 100001, 1730656800, 10001, "u_alice", "夜猫Alice", "Alice", e_txt("凌晨两点还在写代码"), 0, None, None),
        (2, 202, 101, 100001, 1730700000, 10002, "u_bob", "摄影Bob", "Bob", e_reply(100, "凌晨两点", "早点睡啊"), 100, None, None),
        (3, 203, 102, 100001, 1730700060, 10002, "u_bob", "摄影Bob", "Bob", e_img(img1_md5), 0, None, None),
        (4, 999, 999, 100001, 1731240000, 10004, "u_dave", "Dave", "Dave", e_txt("只有PC_C才有的独家回忆"), 0, None, None),
    ]
    _make_nt_msg_db(pc_c_src / "nt_msg.db", rows_c)
    # Build without nt_data_dir so msg 3's image is recorded with is_missing=1 on PC C!
    build_or_merge_archive(pc_c_src, 100001, pc_c_archives / "100001", nt_data_dir=None, source_tag="pc_c")

    client_c = TestClient(create_app(archives_dir=pc_c_archives, exports_dir=pc_c_exports))
    assert client_c.get("/api/archives/100001/gallery?media_type=image").json()["total"] == 0

    # Set a distinct LOCAL custom avatar + custom alias for Alice (10001) on PC C -> MUST BE PRESERVED!
    # Leave Bob (10002) WITHOUT a custom avatar on PC C -> SHOULD RECEIVE PC A's custom avatar!
    assert (
        client_c.post(
            "/api/archives/100001/avatars/10001",
            files={"file": ("alice_c.png", _png_bytes((0, 0, 255)), "image/png")},
        ).status_code
        == 200
    )
    alice_c_avatar_bytes = (pc_c_archives / "100001" / "avatars" / "custom" / "10001.webp").read_bytes()
    client_c.patch(
        "/api/archives/100001/members/10001",
        json={"custom_alias": "本机备注Alice", "custom_tags": ["本地标签"]},
    )

    # Inspect PC A's package on PC C -> mode == "merge"
    insp_c = client_c.post(
        "/api/transfer/import/inspect", json={"package_path": str(pkg_path)}
    ).json()
    assert insp_c["already_exists"] is True
    assert insp_c["existing_total_messages"] == 4
    assert insp_c["mode"] == "merge"

    # Execute smart merge on PC C
    merge_job = client_c.post(
        "/api/transfer/import/execute",
        json={"package_path": str(pkg_path)},
    ).json()
    merge_done = _wait_transfer_job(client_c, merge_job["job_id"])
    assert merge_done["status"] == "done"
    mres = merge_done["result"]
    assert mres["mode"] == "merge"
    assert mres["skipped_duplicates"] == 3
    assert mres["inserted_messages"] == 5
    assert mres["upgraded_media"] == 1
    assert mres["bookmarks_merged"] == 1
    assert mres["total_messages"] == 9  # 4 local + 5 new from PC A

    # Verify FTS5 works on BOTH existing local unique msg and newly merged msgs!
    assert client_c.get("/api/archives/100001/search?q=独家回忆").json()["total"] == 1
    assert client_c.get("/api/archives/100001/search?q=周末去拍照").json()["total"] == 1

    # Verify previously missing media was upgraded & both images now appear in gallery!
    gal_c = client_c.get("/api/archives/100001/gallery?media_type=image").json()
    assert gal_c["total"] == 2
    assert client_c.get(gal_c["items"][0]["url"]).status_code == 200

    # Verify Alice's local custom avatar, alias & tags were PRESERVED (not overwritten)!
    assert (
        pc_c_archives / "100001" / "avatars" / "custom" / "10001.webp"
    ).read_bytes() == alice_c_avatar_bytes
    alice_prof_c = client_c.get("/api/archives/100001/members/10001").json()
    assert alice_prof_c["custom_alias"] == "本机备注Alice"
    assert alice_prof_c["custom_tags"] == ["本地标签"]

    # Verify Bob received PC A's custom avatar since PC C didn't have one!
    bob_prof_c = client_c.get("/api/archives/100001/members/10002").json()
    assert bob_prof_c["has_custom_avatar"] is True
    assert client_c.get("/api/archives/100001/avatars/10002").headers["content-type"] == "image/webp"

    # Verify bookmark from PC A was merged & remapped cleanly
    bms_c = client_c.get("/api/archives/100001/bookmarks").json()["bookmarks"]
    assert len(bms_c) == 1
    assert bms_c[0]["title"] == "通宵写代码"

    # Verify delete export on PC A works
    assert client_a.delete(f"/api/transfer/exports/{pkg_name}").json()["deleted"] is True
    remaining = client_a.get("/api/transfer/exports").json()["exports"]
    assert all(e["file_name"] != pkg_name for e in remaining)


def test_universal_qq_discovery_and_userdata_ini(tmp_path: Path):
    # Build synthetic Tencent Files/<qq>/nt_qq/{nt_db/nt_msg.db, nt_data}
    tf_root = tmp_path / "CustomDrive" / "Tencent Files"
    qq_dir = tf_root / "123456789"
    nt_qq_dir = qq_dir / "nt_qq"
    nt_db_dir = nt_qq_dir / "nt_db"
    nt_data_dir = nt_qq_dir / "nt_data"
    nt_db_dir.mkdir(parents=True)
    nt_data_dir.mkdir(parents=True)
    (nt_db_dir / "nt_msg.db").write_bytes(b"sqlite-placeholder")

    # Every one of the 4 folder depths must discover the account, qq_number & sibling nt_data!
    for picked in (tf_root, qq_dir, nt_qq_dir, nt_db_dir):
        found = discover_ntqq_accounts(extra_roots=[picked])
        matched = [a for a in found if a.nt_db_dir == nt_db_dir.resolve()]
        assert len(matched) == 1, f"Failed for picked={picked}"
        acc = matched[0]
        assert acc.qq_number == "123456789"
        assert acc.root_dir == qq_dir.resolve()
        assert acc.nt_data_dir == nt_data_dir.resolve()
        assert acc.nt_msg_size_bytes == len(b"sqlite-placeholder")

    # Passing multiple nested levels together must deduplicate to a single entry
    combined = discover_ntqq_accounts(extra_roots=[tf_root, qq_dir, nt_qq_dir, nt_db_dir])
    assert sum(1 for a in combined if a.nt_db_dir == nt_db_dir.resolve()) == 1

    # UserDataInfo.ini parser extracts custom UserDataSavePath + Tencent Files child
    ini_file = tmp_path / "UserDataInfo.ini"
    custom_base = tmp_path / "MyQQStore"
    ini_file.write_text(
        f"[UserDataSet]\r\nUserDataSavePathType=2\r\nUserDataSavePath={custom_base}\r\n",
        encoding="utf-8-sig",
    )
    parsed = parse_qq_userdata_info_ini(ini_file)
    assert custom_base in parsed
    assert (custom_base / "Tencent Files") in parsed

    # If UserDataSavePath already ends in Tencent Files, don't append a duplicate child
    ini_file2 = tmp_path / "UserDataInfo2.ini"
    ini_file2.write_text(
        f"[UserDataSet]\nUserDataSavePathType=2\nUserDataSavePath={tf_root}\n",
        encoding="utf-8",
    )
    parsed2 = parse_qq_userdata_info_ini(ini_file2)
    assert parsed2 == [tf_root]

    # Bare drive letter in UserDataInfo.ini (e.g. 'D:') must normalize to drive root 'D:\\' on Windows
    if os.name == "nt":
        ini_drive = tmp_path / "UserDataInfoDrive.ini"
        ini_drive.write_text(
            "[UserDataSet]\r\nUserDataSavePathType=2\r\nUserDataSavePath=D:\r\n",
            encoding="utf-8-sig",
        )
        parsed_drive = parse_qq_userdata_info_ini(ini_drive)
        assert parsed_drive[0] == Path("D:\\")
        assert parsed_drive[1] == Path("D:\\Tencent Files")

    # Root-level account directly under custom drive root (no Tencent Files folder, e.g. D:\<qq>\nt_qq\nt_db)
    fake_drive = tmp_path / "FakeDriveRoot"
    root_qq_db = fake_drive / "987654321" / "nt_qq" / "nt_db"
    root_qq_db.mkdir(parents=True)
    (root_qq_db / "nt_msg.db").write_bytes(b"sqlite-root-level")
    # Also nested 2 levels deep inside a custom cache folder (e.g. D:\QQ缓存\<qq>\nt_qq\nt_db)
    nested_qq_db = fake_drive / "QQ缓存" / "555666777" / "nt_qq" / "nt_db"
    nested_qq_db.mkdir(parents=True)
    (nested_qq_db / "nt_msg.db").write_bytes(b"sqlite-nested-level")
    # Also nested inside <custom>/Tencent Files/<qq>/nt_qq/nt_db (depth 3 from fake_drive)
    deep_tf_db = fake_drive / "CustomApp" / "Tencent Files" / "444333222" / "nt_qq" / "nt_db"
    deep_tf_db.mkdir(parents=True)
    (deep_tf_db / "nt_msg.db").write_bytes(b"sqlite-deep-tf")

    found_drive = discover_ntqq_accounts(extra_roots=[fake_drive])
    found_db_dirs = {a.nt_db_dir for a in found_drive}
    assert root_qq_db.resolve() in found_db_dirs
    assert nested_qq_db.resolve() in found_db_dirs
    assert deep_tf_db.resolve() in found_db_dirs


def test_system_pick_path_validation(tmp_path: Path):
    client = TestClient(create_app(archives_dir=tmp_path / "archives", exports_dir=tmp_path / "exports"))
    r = client.post("/api/system/pick-path", json={"mode": "invalid"})
    assert r.status_code == 400
    assert "mode" in r.json()["detail"].lower()


def test_delete_archive_endpoint(tmp_path: Path):
    archives_dir = _seed_rich_archive(tmp_path)
    client = TestClient(create_app(archives_dir=archives_dir, exports_dir=tmp_path / "exports"))
    assert len(client.get("/api/archives").json()["archives"]) == 1

    # Nonexistent archive returns 404
    assert client.delete("/api/archives/999999999").status_code == 404

    # Delete existing archive cleanly
    resp = client.delete("/api/archives/100001")
    assert resp.status_code == 200
    assert resp.json() == {"deleted": True, "archive_id": "100001"}
    assert client.get("/api/archives").json()["archives"] == []
    assert not (archives_dir / "100001").exists()


def test_demo_archive_generator(tmp_path: Path):
    from qarchive.demo import create_demo_archive

    archives_dir = tmp_path / "archives"
    demo_dir = create_demo_archive(archive_dir=archives_dir / "demo_100001", message_count=120)
    assert (demo_dir / "archive.db").is_file()

    client = TestClient(create_app(archives_dir=archives_dir, exports_dir=tmp_path / "exports"))
    archives = client.get("/api/archives").json()["archives"]
    assert len(archives) == 1
    assert archives[0]["total_messages"] == 120

    analytics = client.get("/api/archives/demo_100001/analytics").json()
    assert analytics["summary"]["total_messages"] == 120
    assert len(analytics["top_reply_pairs"]) >= 1
    assert len(client.get("/api/archives/demo_100001/bookmarks").json()["bookmarks"]) == 3


def test_fast_swap_large_package_merge(tmp_path: Path):
    """Merging a huge incoming package (1,050 msgs) into a tiny local archive (5 msgs) uses fast-swap
    and preserves local custom avatars, custom aliases, bookmarks, unique messages & FTS5 search."""
    from qarchive.demo import create_demo_archive

    # Friend PC: 1,050 messages archive -> export .qarchive.zip
    friend_archives = tmp_path / "friend_archives"
    friend_exports = tmp_path / "friend_exports"
    create_demo_archive(archive_dir=friend_archives / "200002", message_count=1050)
    friend_client = TestClient(create_app(archives_dir=friend_archives, exports_dir=friend_exports))
    exp_job = friend_client.post(
        "/api/archives/200002/export",
        json={"include_custom_avatars": True, "include_bookmarks": True},
    ).json()
    exp_done = _wait_transfer_job(friend_client, exp_job["job_id"])
    assert exp_done["status"] == "done"
    pkg_path = exp_done["result"]["file_path"]

    # Local PC: tiny 5-message archive with 1 unique local message, custom alias, custom avatar & bookmark
    local_archives = tmp_path / "local_archives"
    local_exports = tmp_path / "local_exports"
    create_demo_archive(archive_dir=local_archives / "200002", message_count=5)
    local_client = TestClient(create_app(archives_dir=local_archives, exports_dir=local_exports))

    # Add a unique message only on Local PC + custom alias + custom avatar + bookmark on first member
    local_members = local_client.get("/api/archives/200002/members").json()["members"]
    target_uin = local_members[0]["uin"]
    local_client.patch(
        f"/api/archives/200002/members/{target_uin}",
        json={"custom_alias": "本地专属外号", "custom_tags": ["元老"]},
    )
    local_custom_bytes = _png_bytes((255, 100, 0))
    up_r = local_client.post(
        f"/api/archives/200002/avatars/{target_uin}",
        files={"file": ("me.png", local_custom_bytes, "image/png")},
    )
    assert up_r.status_code == 200

    # Insert 1 unique local-only message directly to ensure fast-swap folds local-only rows + FTS5
    conn = sqlite3.connect(str(local_archives / "200002" / "archive.db"))
    try:
        cur = conn.execute(
            """
            INSERT INTO messages (
                dedup_key, group_id, msg_seq, msg_random, timestamp, date_day,
                sender_uin, sender_uid, sender_name_snapshot, msg_type,
                plain_text, segments_json, reply_to_seq, has_media, source_tag
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "local-only-unique-key-999",
                200002,
                9999999,
                123456,
                1766000000,
                "2025-12-18",
                target_uin,
                "",
                "本地测试号",
                "text",
                "绝版本地独家回忆暗号",
                '[{"type":"text","text":"绝版本地独家回忆暗号"}]',
                0,
                0,
                "local",
            ),
        )
        local_only_id = int(cur.lastrowid)
        conn.execute(
            "INSERT INTO bookmarks (collection_id, start_msg_id, end_msg_id, title, note, tags_json, created_at) "
            "VALUES (NULL, ?, ?, '本地独家收藏', '必须保留', '[]', 1766000001)",
            (local_only_id, local_only_id),
        )
        conn.commit()
    finally:
        conn.close()

    # Execute smart-merge (triggers _import_merge_fast_swap!)
    imp_job = local_client.post(
        "/api/transfer/import/execute",
        json={"package_path": pkg_path, "target_archive_id": "200002"},
    ).json()
    imp_done = _wait_transfer_job(local_client, imp_job["job_id"])
    assert imp_done["status"] == "done", imp_done
    assert imp_done["result"]["mode"] == "merge"
    assert imp_done["result"]["total_messages"] >= 1051

    # Verify local custom alias, custom tags, custom avatar survived!
    prof = local_client.get(f"/api/archives/200002/members/{target_uin}").json()
    assert prof["custom_alias"] == "本地专属外号"
    assert "元老" in prof["custom_tags"]
    assert prof["avatar_active_layer"] == "custom"

    # Verify local-only unique message is FTS5 searchable!
    sr = local_client.get("/api/archives/200002/search", params={"q": "绝版本地独家回忆暗号"}).json()
    assert sr["total"] == 1

    # Verify local bookmark survived and points to the remapped message!
    bms = local_client.get("/api/archives/200002/bookmarks").json()["bookmarks"]
    assert any(b["title"] == "本地独家收藏" and b["preview_text"] == "绝版本地独家回忆暗号" for b in bms)

    # Verify analytics cache works and matches updated total
    an = local_client.get("/api/archives/200002/analytics").json()
    assert an["summary"]["total_messages"] >= 1051
    # Second call hits cache cleanly
    an2 = local_client.get("/api/archives/200002/analytics").json()
    assert an2["summary"]["total_messages"] == an["summary"]["total_messages"]



