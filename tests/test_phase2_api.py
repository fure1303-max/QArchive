"""Comprehensive API & service tests for QArchive Phase 2."""

from __future__ import annotations

import io
import sqlite3
import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from qarchive.api import create_app
from qarchive.storage import build_or_merge_archive
from tests.test_phase1 import _pb_bytes, _pb_int, _pb_str, _wrap_elem


def _png_bytes(color=(255, 0, 0), size=(64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=color).save(buf, format="PNG")
    return buf.getvalue()


def _seed_test_archive(tmp_path: Path) -> tuple[Path, Path]:
    src = tmp_path / "decrypted"
    nt_data = tmp_path / "nt_data"
    archives_dir = tmp_path / "archives"
    src.mkdir()
    (nt_data / "Pic" / "2025-11" / "Ori").mkdir(parents=True)

    md5_hex = "b" * 32
    (nt_data / "Pic" / "2025-11" / "Ori" / f"{md5_hex}.png").write_bytes(_png_bytes((0, 128, 255), (200, 150)))

    conn = sqlite3.connect(str(src / "nt_msg.db"))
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
    m1 = _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "今天去成都吃火锅"))
    m2 = _wrap_elem(_pb_int(45002, 1), _pb_str(45101, "火锅太香了，不要广告"))
    m3 = _wrap_elem(
        _pb_int(45002, 2),
        _pb_str(45402, f"{md5_hex}.png"),
        _pb_bytes(45406, bytes.fromhex(md5_hex)),
        _pb_int(45405, 500),
        _pb_int(45411, 200),
        _pb_int(45412, 150),
    )
    m4 = _wrap_elem(_pb_int(45002, 7), _pb_int(47402, 100), _pb_str(47413, "今天去成都吃火锅")) + _wrap_elem(
        _pb_int(45002, 1), _pb_str(45101, "带我一个 ^_^")
    )
    rows = [
        (1, 101, 100, 100001, 1730640000, 10001, "u_alice", "火锅王", "Alice", m1, 0, None, None),
        (2, 102, 101, 100001, 1730640060, 10002, "u_bob", "摄影师Bob", "Bob", m2, 0, None, None),
        (3, 103, 102, 100001, 1730640120, 10002, "u_bob", "摄影师Bob", "Bob", m3, 0, None, None),
        (4, 104, 103, 100001, 1730726400, 10002, "u_bob", "新名片Bob", "Bob", m4, 100, None, None),
    ]
    conn.executemany("INSERT INTO group_msg_table VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    conn.close()

    build_or_merge_archive(src, 100001, archives_dir / "100001", nt_data_dir=nt_data, source_tag="test")
    return archives_dir, src


def test_timeline_context_search_and_analytics(tmp_path: Path):
    archives_dir, _ = _seed_test_archive(tmp_path)
    client = TestClient(create_app(archives_dir=archives_dir))

    assert client.get("/api/health").json()["status"] == "ok"

    archs = client.get("/api/archives").json()["archives"]
    assert len(archs) == 1
    assert archs[0]["archive_id"] == "100001"
    assert archs[0]["total_messages"] == 4

    # Timeline & Keyset pagination
    tl = client.get("/api/archives/100001/timeline?limit=2").json()
    assert len(tl["messages"]) == 2
    assert tl["has_older"] is True
    older = client.get(f"/api/archives/100001/timeline?before_id={tl['first_id']}&limit=10").json()
    assert len(older["messages"]) == 2
    assert older["has_older"] is False

    # Context jump by msg_seq
    ctx = client.get("/api/archives/100001/context?msg_seq=103&before=5&after=5").json()
    assert ctx["anchor_id"] == 4
    assert ctx["messages"][-1]["reply_target"]["msg_seq"] == 100

    # Multi-condition FTS5 search with exclude term
    s1 = client.get("/api/archives/100001/search?q=火锅 -广告").json()
    assert s1["total"] == 1
    assert s1["messages"][0]["sender_uin"] == 10001

    # Substring fallback for kaomoji
    s2 = client.get("/api/archives/100001/search?q=^_^").json()
    assert s2["total"] == 1
    assert s2["used_substring_fallback"] is True

    # Regex search
    s3 = client.get("/api/archives/100001/search?q=成都.*火锅&regex=true").json()
    assert s3["total"] == 1

    # Member search by historical alias + dossier partners
    mems = client.get("/api/archives/100001/members?q=摄影师Bob").json()
    assert mems["total"] == 1
    assert mems["members"][0]["uin"] == 10002

    prof = client.get("/api/archives/100001/members/10002").json()
    assert any(a["alias_name"] == "摄影师Bob" for a in prof["aliases"])
    assert any(a["alias_name"] == "新名片Bob" for a in prof["aliases"])
    assert prof["top_partners"][0]["uin"] == 10001

    # Analytics
    ana = client.get("/api/archives/100001/analytics").json()
    assert len(ana["daily_heatmap"]) == 2
    assert ana["top_speakers"][0]["uin"] == 10002


def test_three_layer_non_conflicting_avatars(tmp_path: Path):
    archives_dir, _ = _seed_test_archive(tmp_path)
    client = TestClient(create_app(archives_dir=archives_dir))

    # Layer 3 fallback SVG initially
    r0 = client.get("/api/archives/100001/avatars/10001")
    assert r0.status_code == 200
    assert r0.headers["content-type"].startswith("image/svg+xml")

    # Seed a Layer 2 cached avatar manually to simulate offline qlogo cache
    cached_file = archives_dir / "100001" / "avatars" / "cached" / "10001.jpg"
    cached_file.write_bytes(_png_bytes((0, 255, 0)))
    conn = sqlite3.connect(str(archives_dir / "100001" / "archive.db"))
    conn.execute(
        "UPDATE members SET cached_avatar_path='avatars/cached/10001.jpg', cached_avatar_source='qlogo', cached_avatar_updated_at=100 WHERE uin=10001"
    )
    conn.commit()
    conn.close()

    r_cached = client.get("/api/archives/100001/avatars/10001")
    assert r_cached.headers["content-type"].startswith("image/jpeg")

    # Upload Layer 1 custom avatar for 10001 -> takes highest priority without touching cached
    up = client.post(
        "/api/archives/100001/avatars/10001",
        files={"file": ("alice.png", _png_bytes((255, 0, 0)), "image/png")},
    )
    assert up.status_code == 200
    assert client.get("/api/archives/100001/avatars/10001").headers["content-type"] == "image/webp"

    # Batch folder preview & conflict-safe execute
    batch_dir = tmp_path / "batch_avatars"
    batch_dir.mkdir()
    (batch_dir / "10001.png").write_bytes(_png_bytes((10, 10, 10)))  # conflict with existing custom upload!
    (batch_dir / "10002.png").write_bytes(_png_bytes((20, 20, 20)))  # new custom
    (batch_dir / "999999.png").write_bytes(_png_bytes((30, 30, 30)))  # unmatched

    prev = client.post(
        "/api/archives/100001/avatars/batch/preview", json={"folder": str(batch_dir)}
    ).json()
    assert prev["matched_new_count"] == 1
    assert prev["matched_conflict_count"] == 1
    assert prev["unmatched_count"] == 1

    # Execute with policy='skip': 10002 imported, 10001 upload preserved!
    ex = client.post(
        "/api/archives/100001/avatars/batch/execute",
        json={"folder": str(batch_dir), "conflict_policy": "skip"},
    ).json()
    assert ex["imported"] == 1
    assert ex["skipped_conflicts"] == 1
    p1 = client.get("/api/archives/100001/members/10001").json()
    assert p1["custom_avatar_source"] == "upload"
    assert p1["has_cached_avatar"] is True

    # Toggle override OFF -> falls back to Layer 2 cached without deleting custom!
    client.patch("/api/archives/100001/avatars/10001/override", json={"enabled": False})
    assert client.get("/api/archives/100001/avatars/10001").headers["content-type"].startswith("image/jpeg")

    # Toggle override back ON -> returns Layer 1 custom again!
    client.patch("/api/archives/100001/avatars/10001/override", json={"enabled": True})
    assert client.get("/api/archives/100001/avatars/10001").headers["content-type"] == "image/webp"

    # Delete custom -> cached still intact!
    client.delete("/api/archives/100001/avatars/10001/custom")
    assert client.get("/api/archives/100001/avatars/10001").headers["content-type"].startswith("image/jpeg")


def test_gallery_media_security_bookmarks_and_import_wizard(tmp_path: Path):
    archives_dir, dec_src = _seed_test_archive(tmp_path)
    client = TestClient(create_app(archives_dir=archives_dir))

    # Gallery & media serving + thumbnail
    gal = client.get("/api/archives/100001/gallery?media_type=image").json()
    assert gal["total"] == 1
    media_url = gal["items"][0]["url"]
    assert client.get(media_url).status_code == 200
    assert client.get(media_url + "?thumb=1").status_code == 200

    # Path traversal blocked (normalized path may hit 405 Method Not Allowed when web/dist is absent)
    assert client.get("/api/archives/100001/media/../../archive.db").status_code in (400, 404, 405)
    assert client.get("/api/archives/100001/media/%2e%2e/archive.db").status_code in (400, 404)

    # Bookmarks & Collections
    col = client.post("/api/archives/100001/collections", json={"name": "名场面"}).json()
    bm = client.post(
        "/api/archives/100001/bookmarks",
        json={"start_msg_id": 1, "end_msg_id": 4, "collection_id": col["id"], "title": "吃火锅回忆", "tags": ["聚餐"]},
    ).json()
    assert len(client.get(f"/api/archives/100001/bookmarks?collection_id={col['id']}").json()["bookmarks"]) == 1
    assert client.delete(f"/api/archives/100001/bookmarks/{bm['id']}").json()["deleted"] is True

    # Universal Import Wizard scan & async build
    scanned = client.get(f"/api/import/groups?decrypted_dir={dec_src}").json()["groups"]
    assert scanned[0]["group_id"] == 100001
    assert scanned[0]["already_archived"] is True

    job = client.post(
        "/api/import/build",
        json={"decrypted_dir": str(dec_src), "group_ids": [100001], "source_tag": "reimport"},
    ).json()
    for _ in range(50):
        st = client.get(f"/api/import/jobs/{job['job_id']}").json()
        if st["status"] in ("done", "failed"):
            break
        time.sleep(0.05)
    assert st["status"] == "done"
    assert st["result"]["reports"][0]["skipped_duplicates"] == 4
