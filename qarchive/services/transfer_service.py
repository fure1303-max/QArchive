"""Cross-PC portable archive export (.qarchive.zip) and smart-merge import service."""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import quote

from qarchive.config import get_data_dir
from qarchive.storage.tokenizer import segment_for_fts

from .archive_service import ArchiveService

_UNSAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")


def _safe_filename_part(name: str, max_len: int = 40) -> str:
    cleaned = _UNSAFE_FILENAME_RE.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._")
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip("._")
    return cleaned or "archive"


def _validate_archive_id(archive_id: str) -> str:
    aid = (archive_id or "").strip()
    if not aid or "/" in aid or "\\" in aid or ".." in aid or "\x00" in aid:
        raise ValueError(f"Invalid archive_id: {archive_id!r}")
    return aid


def _validate_zip_members(zf: zipfile.ZipFile) -> List[zipfile.ZipInfo]:
    """Validate all zip entries against Zip-Slip path traversal and symlinks."""
    safe_infos: List[zipfile.ZipInfo] = []
    has_db = False
    for info in zf.infolist():
        raw = info.filename
        norm = raw.replace("\\", "/")
        if not norm or norm.startswith("/") or _DRIVE_PREFIX_RE.match(norm):
            raise ValueError(f"Unsafe path in archive package: {raw}")
        parts = PurePosixPath(norm).parts
        if any(p in ("..", "") for p in parts):
            raise ValueError(f"Path traversal detected in archive package: {raw}")
        # Reject Unix symlinks (mode 0o120000 in upper 16 bits of external_attr)
        unix_mode = (info.external_attr >> 16) & 0o170000
        if unix_mode == 0o120000:
            raise ValueError(f"Symlink entry not allowed in archive package: {raw}")
        if norm == "archive.db":
            has_db = True
        safe_infos.append(info)
    if not has_db:
        raise ValueError("Invalid archive package: archive.db not found")
    return safe_infos


def _safe_extract_entry(zf: zipfile.ZipFile, info: zipfile.ZipInfo, dest_root: Path) -> Path:
    norm = info.filename.replace("\\", "/").lstrip("/")
    target = (dest_root / norm).resolve()
    root_resolved = dest_root.resolve()
    if target != root_resolved and not target.is_relative_to(root_resolved):
        raise ValueError(f"Unsafe extraction path: {info.filename}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with zf.open(info, "r") as src, open(target, "wb") as dst:
        shutil.copyfileobj(src, dst, length=1024 * 1024)
    return target


def _verify_sqlite_db(db_path: Path) -> None:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=15.0)
    try:
        row = conn.execute("PRAGMA quick_check").fetchone()
        if not row or str(row[0]).lower() != "ok":
            raise ValueError(f"Corrupted SQLite archive.db: {row}")
    finally:
        conn.close()


def _read_db_summary(db_path: Path) -> Dict[str, Any]:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=15.0)
    try:
        meta = dict(conn.execute("SELECT key, value FROM archive_meta").fetchall())
        members_count = int(conn.execute("SELECT COUNT(*) FROM members").fetchone()[0])
        media_count = int(
            conn.execute("SELECT COUNT(*) FROM media_assets WHERE is_missing = 0").fetchone()[0]
        )
        total_messages = int(meta.get("total_messages") or 0)
        if total_messages == 0:
            total_messages = int(conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
        group_id = int(meta.get("group_id") or 0)
        group_name = meta.get("group_name") or (str(group_id) if group_id else "archive")
        return {
            "group_id": group_id,
            "group_name": group_name,
            "total_messages": total_messages,
            "members_count": members_count,
            "media_count": media_count,
            "first_ts": int(meta.get("first_ts") or 0),
            "last_ts": int(meta.get("last_ts") or 0),
            "exported_at": meta.get("updated_at", ""),
        }
    finally:
        conn.close()


@dataclass
class TransferJobState:
    job_id: str
    kind: str  # export | import_package
    status: str = "queued"  # queued | running | done | failed
    stage: str = ""
    current: int = 0
    total: int = 0
    percent: float = 0.0
    started_at: float = 0.0
    finished_at: float = 0.0
    result: Any = None
    error: str = ""
    logs: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "job_id": self.job_id,
            "kind": self.kind,
            "status": self.status,
            "stage": self.stage,
            "current": self.current,
            "total": self.total,
            "percent": round(self.percent, 1),
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "result": self.result,
            "error": self.error,
            "logs": self.logs[-50:],
        }


class TransferService:
    """Export archives into portable .qarchive.zip bundles and import/smart-merge them."""

    def __init__(
        self,
        archive_service: ArchiveService,
        exports_dir: Optional[Path] = None,
    ) -> None:
        self.archives = archive_service
        self.exports_dir = (exports_dir or (get_data_dir() / "exports")).resolve()
        self.exports_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._jobs: Dict[str, TransferJobState] = {}
        self._manifest_cache: Dict[str, Tuple[int, int, Dict[str, Any]]] = {}

    @property
    def incoming_dir(self) -> Path:
        d = self.exports_dir / "_incoming"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def allocate_incoming_path(self, original_filename: str) -> Path:
        base = Path(original_filename or "package.qarchive.zip").name
        if base.lower().endswith(".qarchive.zip"):
            stem = _safe_filename_part(base[:-13], max_len=60)
            suffix = ".qarchive.zip"
        elif base.lower().endswith(".zip"):
            stem = _safe_filename_part(base[:-4], max_len=60)
            suffix = ".zip"
        else:
            stem = _safe_filename_part(base, max_len=60)
            suffix = ".qarchive.zip"
        ts = time.strftime("%Y%m%d_%H%M%S")
        uniq = uuid.uuid4().hex[:6]
        return self.incoming_dir / f"{stem}_{ts}_{uniq}{suffix}"

    # ── Job status queries ───────────────────────────────────────────────────

    def get_job(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise FileNotFoundError(f"Transfer job not found: {job_id}")
            return job.to_dict()

    def list_jobs(self) -> List[Dict[str, Any]]:
        with self._lock:
            items = sorted(self._jobs.values(), key=lambda j: j.started_at, reverse=True)
            return [j.to_dict() for j in items[:30]]

    def _update_job(
        self,
        job: TransferJobState,
        *,
        stage: Optional[str] = None,
        current: Optional[int] = None,
        total: Optional[int] = None,
        percent: Optional[float] = None,
        log: Optional[str] = None,
    ) -> None:
        with self._lock:
            if stage is not None:
                job.stage = stage
            if current is not None:
                job.current = current
            if total is not None:
                job.total = total
            if percent is not None:
                job.percent = max(0.0, min(100.0, percent))
            elif job.total > 0:
                job.percent = max(0.0, min(100.0, (job.current / job.total) * 100.0))
            if log:
                job.logs.append(log)

    # ── Export Archive ───────────────────────────────────────────────────────

    def start_export_job(
        self,
        archive_id: str,
        include_custom_avatars: bool = True,
        include_bookmarks: bool = True,
    ) -> Dict[str, Any]:
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        job = TransferJobState(
            job_id=uuid.uuid4().hex[:12],
            kind="export",
            status="running",
            stage="准备导出归档",
            started_at=time.time(),
        )
        with self._lock:
            self._jobs[job.job_id] = job

        def worker() -> None:
            t0 = time.time()
            tmp_zip: Optional[Path] = None
            try:
                self.exports_dir.mkdir(parents=True, exist_ok=True)
                self._update_job(job, stage="读取归档元数据", percent=2.0)

                db_info = _read_db_summary(arch_dir / "archive.db")
                group_id = db_info["group_id"]
                group_name = db_info["group_name"]
                ts_tag = time.strftime("%Y%m%d_%H%M%S")
                id_prefix = str(group_id) if group_id else _safe_filename_part(archive_id, 24)
                safe_name = _safe_filename_part(group_name, 40)
                zip_name = f"{id_prefix}_{safe_name}_{ts_tag}.qarchive.zip"
                final_zip = self.exports_dir / zip_name
                if final_zip.exists():
                    zip_name = f"{id_prefix}_{safe_name}_{ts_tag}_{uuid.uuid4().hex[:4]}.qarchive.zip"
                    final_zip = self.exports_dir / zip_name
                tmp_zip = self.exports_dir / f".{zip_name}.tmp"

                with tempfile.TemporaryDirectory(dir=self.exports_dir, prefix=".exp_") as tmpdir:
                    tmp_db = Path(tmpdir) / "archive.db"
                    self._update_job(
                        job,
                        stage="安全快照数据库",
                        percent=6.0,
                        log=f"开始备份数据库：{archive_id} ({db_info['total_messages']} 条消息)",
                    )

                    # SQLite online backup API — safe even while browsing concurrently
                    src_conn = sqlite3.connect(
                        f"file:{arch_dir / 'archive.db'}?mode=ro", uri=True, timeout=30.0
                    )
                    dst_conn = sqlite3.connect(str(tmp_db))
                    try:
                        src_conn.backup(dst_conn)
                    finally:
                        src_conn.close()

                    try:
                        if not include_bookmarks:
                            dst_conn.execute("DELETE FROM bookmarks")
                            dst_conn.execute("DELETE FROM collections")
                        if not include_custom_avatars:
                            dst_conn.execute(
                                """
                                UPDATE members SET
                                    custom_avatar_path = '',
                                    custom_avatar_source = '',
                                    custom_avatar_updated_at = 0,
                                    avatar_override_enabled = 1
                                """
                            )
                        dst_conn.commit()
                        # Switch to DELETE journal mode so no -wal/-shm files are required
                        dst_conn.execute("PRAGMA journal_mode = DELETE;")
                    finally:
                        dst_conn.close()

                    # Collect media/** and avatars/** (skip cache/ and optional custom avatars)
                    self._update_job(job, stage="扫描媒体与头像文件", percent=12.0)
                    files_to_pack: List[Tuple[Path, str]] = []
                    for subdir_name in ("media", "avatars"):
                        sub_root = arch_dir / subdir_name
                        if not sub_root.is_dir():
                            continue
                        for root, dirs, files in os.walk(sub_root):
                            root_p = Path(root)
                            # Prune cache directories and optional custom avatars
                            dirs[:] = [
                                d
                                for d in dirs
                                if d != "cache"
                                and not (
                                    not include_custom_avatars
                                    and subdir_name == "avatars"
                                    and root_p == sub_root
                                    and d == "custom"
                                )
                            ]
                            for fn in files:
                                fp = root_p / fn
                                rel = fp.relative_to(arch_dir).as_posix()
                                files_to_pack.append((fp, rel))

                    total_steps = len(files_to_pack) + 2
                    exported_at = time.strftime("%Y-%m-%d %H:%M:%S")
                    manifest = {
                        "format_version": 1,
                        "archive_id": archive_id,
                        "group_id": group_id,
                        "group_name": group_name,
                        "total_messages": db_info["total_messages"],
                        "members_count": db_info["members_count"],
                        "media_count": db_info["media_count"],
                        "first_ts": db_info["first_ts"],
                        "last_ts": db_info["last_ts"],
                        "exported_at": exported_at,
                        "include_custom_avatars": bool(include_custom_avatars),
                        "include_bookmarks": bool(include_bookmarks),
                    }

                    self._update_job(
                        job,
                        stage="打包归档数据库",
                        current=0,
                        total=total_steps,
                        percent=15.0,
                        log=f"待打包附件与头像：{len(files_to_pack)} 个文件",
                    )

                    with zipfile.ZipFile(tmp_zip, "w", allowZip64=True) as zf:
                        zf.writestr(
                            "manifest.json",
                            json.dumps(manifest, ensure_ascii=False, indent=2),
                            compress_type=zipfile.ZIP_DEFLATED,
                        )
                        zf.write(tmp_db, arcname="archive.db", compress_type=zipfile.ZIP_DEFLATED)

                        done = 2
                        self._update_job(
                            job,
                            stage="打包媒体与头像文件",
                            current=done,
                            total=total_steps,
                        )
                        update_every = max(1, min(50, len(files_to_pack) // 40 or 1))
                        for idx, (fp, rel) in enumerate(files_to_pack, start=1):
                            if fp.is_file():
                                zf.write(fp, arcname=rel, compress_type=zipfile.ZIP_STORED)
                            done += 1
                            if idx % update_every == 0 or idx == len(files_to_pack):
                                self._update_job(
                                    job,
                                    stage=f"打包媒体与头像 ({idx}/{len(files_to_pack)})",
                                    current=done,
                                    total=total_steps,
                                )

                # Atomic rename to final .qarchive.zip
                os.replace(tmp_zip, final_zip)
                tmp_zip = None
                size_bytes = final_zip.stat().st_size
                elapsed = round(time.time() - t0, 2)

                with self._lock:
                    job.status = "done"
                    job.stage = "导出完成"
                    job.current = total_steps
                    job.total = total_steps
                    job.percent = 100.0
                    job.finished_at = time.time()
                    job.logs.append(
                        f"导出完成：{final_zip.name} ({size_bytes:,} bytes, {elapsed}s)"
                    )
                    job.result = {
                        "file_name": final_zip.name,
                        "file_path": str(final_zip),
                        "size_bytes": size_bytes,
                        "created_at": int(final_zip.stat().st_mtime),
                        "exported_at": exported_at,
                        "archive_id": archive_id,
                        "group_id": group_id,
                        "group_name": group_name,
                        "total_messages": db_info["total_messages"],
                        "members_count": db_info["members_count"],
                        "media_count": db_info["media_count"],
                        "files_packed": len(files_to_pack) + 2,
                        "elapsed_sec": elapsed,
                        "download_url": f"/api/transfer/exports/{quote(final_zip.name)}/download",
                    }
            except Exception as exc:
                if tmp_zip is not None and tmp_zip.exists():
                    try:
                        tmp_zip.unlink()
                    except OSError:
                        pass
                with self._lock:
                    job.status = "failed"
                    job.stage = "导出失败"
                    job.error = str(exc)
                    job.finished_at = time.time()
                    job.logs.append(f"导出失败：{exc}")

        threading.Thread(target=worker, daemon=True).start()
        return job.to_dict()

    # ── List / Resolve / Delete Exports ──────────────────────────────────────

    def list_exports(self) -> List[Dict[str, Any]]:
        if not self.exports_dir.is_dir():
            return []
        entries: List[Tuple[float, Dict[str, Any]]] = []
        for fp in self.exports_dir.iterdir():
            if not fp.is_file() or not fp.name.endswith(".qarchive.zip"):
                continue
            try:
                st = fp.stat()
            except OSError:
                continue
            manifest: Dict[str, Any] = {}
            cache_key = str(fp)
            with self._lock:
                cached = self._manifest_cache.get(cache_key)
            if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
                manifest = cached[2]
            else:
                try:
                    with zipfile.ZipFile(fp, "r") as zf:
                        try:
                            m_info = zf.getinfo("manifest.json")
                            manifest = json.loads(zf.read(m_info).decode("utf-8"))
                        except KeyError:
                            manifest = {}
                except Exception:
                    manifest = {}
                with self._lock:
                    self._manifest_cache[cache_key] = (st.st_mtime_ns, st.st_size, manifest)

            entries.append(
                (
                    st.st_mtime,
                    {
                        "file_name": fp.name,
                        "file_path": str(fp),
                        "size_bytes": st.st_size,
                        "created_at": int(st.st_mtime),
                        "exported_at": str(
                            manifest.get("exported_at")
                            or time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime))
                        ),
                        "archive_id": str(manifest.get("archive_id") or ""),
                        "group_id": int(manifest.get("group_id") or 0),
                        "group_name": str(manifest.get("group_name") or fp.name[:-13]),
                        "total_messages": int(manifest.get("total_messages") or 0),
                        "members_count": int(manifest.get("members_count") or 0),
                        "media_count": int(manifest.get("media_count") or 0),
                        "download_url": f"/api/transfer/exports/{quote(fp.name)}/download",
                    },
                )
            )
        entries.sort(key=lambda pair: pair[0], reverse=True)
        return [item for _, item in entries]

    def resolve_export_file(self, file_name: str) -> Path:
        if (
            not file_name
            or "/" in file_name
            or "\\" in file_name
            or ".." in file_name
            or "\x00" in file_name
        ):
            raise ValueError("Invalid export file name")
        target = (self.exports_dir / file_name).resolve()
        if target.parent != self.exports_dir.resolve() or not target.is_file():
            raise FileNotFoundError(f"Export file not found: {file_name}")
        return target

    def delete_export_file(self, file_name: str) -> bool:
        target = self.resolve_export_file(file_name)
        target.unlink()
        return True

    # ── Inspect Package ──────────────────────────────────────────────────────

    def inspect_package(self, package_path: str) -> Dict[str, Any]:
        cleaned = (package_path or "").strip().strip('"').strip("'")
        if not cleaned:
            raise ValueError("Package path is empty")
        pkg = Path(cleaned).expanduser()
        if not pkg.is_file():
            raise FileNotFoundError(f"Package file not found: {cleaned}")
        if not zipfile.is_zipfile(pkg):
            raise ValueError("Selected file is not a valid ZIP archive package")

        manifest: Dict[str, Any] = {}
        with zipfile.ZipFile(pkg, "r") as zf:
            _validate_zip_members(zf)
            try:
                m_info = zf.getinfo("manifest.json")
                manifest = json.loads(zf.read(m_info).decode("utf-8"))
            except Exception:
                manifest = {}

            if not manifest or not (manifest.get("archive_id") or manifest.get("group_id")):
                with tempfile.TemporaryDirectory(dir=self.exports_dir, prefix=".inspect_") as tmpd:
                    db_info = zf.getinfo("archive.db")
                    extracted_db = _safe_extract_entry(zf, db_info, Path(tmpd))
                    _verify_sqlite_db(extracted_db)
                    db_meta = _read_db_summary(extracted_db)
                    for k, v in db_meta.items():
                        manifest.setdefault(k, v)

        group_id = int(manifest.get("group_id") or 0)
        raw_archive_id = str(manifest.get("archive_id") or (str(group_id) if group_id else pkg.stem))
        archive_id = _validate_archive_id(raw_archive_id)
        group_name = str(manifest.get("group_name") or archive_id)

        already_exists = False
        existing_total_messages = 0
        local_db = self.archives.archives_dir / archive_id / "archive.db"
        if local_db.is_file():
            already_exists = True
            try:
                existing_total_messages = _read_db_summary(local_db)["total_messages"]
            except Exception:
                existing_total_messages = 0

        return {
            "package_path": str(pkg.resolve()),
            "file_name": pkg.name,
            "size_bytes": pkg.stat().st_size,
            "archive_id": archive_id,
            "group_id": group_id,
            "group_name": group_name,
            "total_messages": int(manifest.get("total_messages") or 0),
            "members_count": int(manifest.get("members_count") or 0),
            "media_count": int(manifest.get("media_count") or 0),
            "first_ts": int(manifest.get("first_ts") or 0),
            "last_ts": int(manifest.get("last_ts") or 0),
            "exported_at": str(manifest.get("exported_at") or ""),
            "already_exists": already_exists,
            "existing_total_messages": existing_total_messages,
            "mode": "merge" if already_exists else "create",
        }

    # ── Import / Smart Merge ─────────────────────────────────────────────────

    def start_import_package_job(
        self,
        package_path: str,
        target_archive_id: str = "",
    ) -> Dict[str, Any]:
        info = self.inspect_package(package_path)
        archive_id = _validate_archive_id(target_archive_id or info["archive_id"])
        pkg = Path(info["package_path"])
        target_dir = (self.archives.archives_dir / archive_id).resolve()
        if target_dir.parent != self.archives.archives_dir.resolve():
            raise ValueError(f"Invalid target archive_id: {archive_id}")

        job = TransferJobState(
            job_id=uuid.uuid4().hex[:12],
            kind="import_package",
            status="running",
            stage="校验归档包",
            started_at=time.time(),
        )
        with self._lock:
            self._jobs[job.job_id] = job

        def worker() -> None:
            t0 = time.time()
            try:
                exists_locally = (target_dir / "archive.db").is_file()
                if not exists_locally:
                    res = self._import_create(pkg, archive_id, target_dir, info, job, t0)
                else:
                    res = self._import_merge(pkg, archive_id, target_dir, info, job, t0)

                with self._lock:
                    job.status = "done"
                    job.stage = "导入完成"
                    job.percent = 100.0
                    job.finished_at = time.time()
                    job.result = res
            except Exception as exc:
                with self._lock:
                    job.status = "failed"
                    job.stage = "导入失败"
                    job.error = str(exc)
                    job.finished_at = time.time()
                    job.logs.append(f"导入失败：{exc}")

        threading.Thread(target=worker, daemon=True).start()
        return job.to_dict()

    def _import_create(
        self,
        pkg: Path,
        archive_id: str,
        target_dir: Path,
        info: Dict[str, Any],
        job: TransferJobState,
        t0: float,
    ) -> Dict[str, Any]:
        staging_dir = self.archives.archives_dir / f".staging_{archive_id}_{job.job_id}"
        staging_dir.mkdir(parents=True, exist_ok=True)
        try:
            with zipfile.ZipFile(pkg, "r") as zf:
                safe_infos = _validate_zip_members(zf)
                extract_list = [
                    zi
                    for zi in safe_infos
                    if not zi.is_dir()
                    and (
                        zi.filename.replace("\\", "/") == "archive.db"
                        or zi.filename.replace("\\", "/").startswith("media/")
                        or zi.filename.replace("\\", "/").startswith("avatars/")
                    )
                    and not zi.filename.replace("\\", "/").startswith("cache/")
                ]
                total = max(1, len(extract_list))
                self._update_job(
                    job,
                    stage="解压新建归档",
                    current=0,
                    total=total,
                    log=f"新建归档 {archive_id}：待解压 {len(extract_list)} 个文件",
                )
                media_files = 0
                avatar_files = 0
                update_every = max(1, min(50, len(extract_list) // 40 or 1))
                for idx, zi in enumerate(extract_list, start=1):
                    _safe_extract_entry(zf, zi, staging_dir)
                    norm = zi.filename.replace("\\", "/")
                    if norm.startswith("media/"):
                        media_files += 1
                    elif norm.startswith("avatars/"):
                        avatar_files += 1
                    if idx % update_every == 0 or idx == len(extract_list):
                        self._update_job(
                            job,
                            stage=f"解压文件 ({idx}/{len(extract_list)})",
                            current=idx,
                            total=total,
                        )

            self._update_job(job, stage="校验数据库完整性", percent=96.0)
            _verify_sqlite_db(staging_dir / "archive.db")

            for sub in ("media", "avatars/custom", "avatars/cached", "cache"):
                (staging_dir / sub).mkdir(parents=True, exist_ok=True)

            if target_dir.exists():
                raise FileExistsError(f"Target archive directory already exists: {archive_id}")
            staging_dir.rename(target_dir)
            self.archives.invalidate_cache(archive_id)

            db_summary = _read_db_summary(target_dir / "archive.db")
            elapsed = round(time.time() - t0, 2)
            self._update_job(
                job,
                log=f"归档 {archive_id} 创建完成：{db_summary['total_messages']:,} 条消息 ({elapsed}s)",
            )
            return {
                "mode": "create",
                "archive_id": archive_id,
                "group_id": db_summary["group_id"],
                "group_name": db_summary["group_name"],
                "inserted_messages": db_summary["total_messages"],
                "skipped_duplicates": 0,
                "upgraded_media": 0,
                "copied_media": media_files,
                "media_files_copied": media_files,
                "avatars_copied": avatar_files,
                "bookmarks_merged": 0,
                "total_messages": db_summary["total_messages"],
                "elapsed_sec": elapsed,
            }
        except Exception:
            if staging_dir.exists():
                shutil.rmtree(staging_dir, ignore_errors=True)
            raise

    def _import_merge(
        self,
        pkg: Path,
        archive_id: str,
        target_dir: Path,
        info: Dict[str, Any],
        job: TransferJobState,
        t0: float,
    ) -> Dict[str, Any]:
        with tempfile.TemporaryDirectory(dir=self.exports_dir, prefix=".imp_") as tmpd:
            tmp_root = Path(tmpd)
            # 1. Validate ZIP and extract ONLY archive.db first (avoids 2x disk copy on 10GB+ media!)
            self._update_job(
                job,
                stage="校验归档包并读取数据库",
                percent=2.0,
                log=f"开始智能去重合并至现有归档 {archive_id}",
            )
            with zipfile.ZipFile(pkg, "r") as zf:
                safe_infos = _validate_zip_members(zf)
                db_zi = zf.getinfo("archive.db")
                inc_db = _safe_extract_entry(zf, db_zi, tmp_root)
                _verify_sqlite_db(inc_db)

                # Read local custom avatar UINs before streaming avatars so local custom avatars are never overwritten
                local_db_path = target_dir / "archive.db"
                pre_conn = sqlite3.connect(f"file:{local_db_path}?mode=ro", uri=True, timeout=30.0)
                try:
                    local_custom_uins: Set[int] = {
                        int(r[0])
                        for r in pre_conn.execute(
                            "SELECT uin FROM members WHERE COALESCE(TRIM(custom_avatar_path), '') != ''"
                        ).fetchall()
                    }
                    local_msg_count = int(pre_conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
                finally:
                    pre_conn.close()

                # 2. Stream missing media/** and avatars/** directly from ZIP -> target_dir (zero temp copy!)
                asset_infos = [
                    zi
                    for zi in safe_infos
                    if not zi.is_dir()
                    and (
                        zi.filename.replace("\\", "/").startswith("media/")
                        or zi.filename.replace("\\", "/").startswith("avatars/")
                    )
                    and not zi.filename.replace("\\", "/").startswith("cache/")
                ]
                total_assets = max(1, len(asset_infos))
                self._update_job(
                    job,
                    stage=f"补齐缺失媒体与头像 (0/{len(asset_infos)})",
                    current=0,
                    total=total_assets,
                    percent=6.0,
                )
                media_files_copied = 0
                avatars_copied = 0
                update_every = max(1, min(100, len(asset_infos) // 30 or 1))
                for idx, zi in enumerate(asset_infos, start=1):
                    norm = zi.filename.replace("\\", "/").lstrip("/")
                    if norm.startswith("avatars/custom/"):
                        stem = Path(norm).stem
                        if stem.isdigit() and int(stem) in local_custom_uins:
                            continue
                    dst_fp = target_dir / norm
                    if not dst_fp.exists():
                        _safe_extract_entry(zf, zi, target_dir)
                        if norm.startswith("media/"):
                            media_files_copied += 1
                        elif norm.startswith("avatars/"):
                            avatars_copied += 1
                    if idx % update_every == 0 or idx == len(asset_infos):
                        self._update_job(
                            job,
                            stage=f"补齐媒体与头像 ({idx}/{len(asset_infos)})",
                            current=idx,
                            total=total_assets,
                            percent=6.0 + (idx / total_assets) * 32.0,
                        )

            inc_check_conn = sqlite3.connect(f"file:{inc_db}?mode=ro", uri=True, timeout=30.0)
            try:
                total_inc_msgs = int(inc_check_conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
            finally:
                inc_check_conn.close()

            # Fast-swap optimization: when incoming DB is vastly larger than local DB
            # (e.g., merging 1.5M friend messages into 88 local messages), merge the small local DB
            # onto the already-FTS-indexed incoming DB while strictly preserving local custom priority!
            if total_inc_msgs >= 1000 and local_msg_count < total_inc_msgs // 4 and local_msg_count <= 20000:
                res = self._import_merge_fast_swap(
                    inc_db=inc_db,
                    local_db_path=local_db_path,
                    pkg=pkg,
                    archive_id=archive_id,
                    target_dir=target_dir,
                    info=info,
                    job=job,
                    t0=t0,
                    media_files_copied=media_files_copied,
                    avatars_copied=avatars_copied,
                    local_msg_count=local_msg_count,
                    total_inc_msgs=total_inc_msgs,
                )
                self.archives.invalidate_cache(archive_id)
                return res

            # 3. Standard merge: merge incoming DB into existing local DB
            dst_conn = sqlite3.connect(str(local_db_path), timeout=30.0)
            dst_conn.row_factory = sqlite3.Row
            dst_conn.execute("PRAGMA foreign_keys = ON;")
            dst_conn.execute("PRAGMA journal_mode = WAL;")
            dst_conn.execute("PRAGMA synchronous = NORMAL;")
            dst_conn.execute("PRAGMA cache_size = -131072;")
            dst_conn.execute("PRAGMA temp_store = MEMORY;")
            src_conn = sqlite3.connect(f"file:{inc_db}?mode=ro", uri=True, timeout=30.0)
            src_conn.row_factory = sqlite3.Row

            try:
                local_members_map: Dict[int, sqlite3.Row] = {
                    int(r["uin"]): r
                    for r in dst_conn.execute("SELECT * FROM members").fetchall()
                }
                has_inc_bookmarks = (
                    src_conn.execute("SELECT 1 FROM bookmarks LIMIT 1").fetchone() is not None
                )

                # 4. Merge members, messages, media_assets, FTS5, aliases, bookmarks inside transaction
                inserted_messages = 0
                skipped_duplicates = 0
                upgraded_media = 0
                bookmarks_merged = 0
                src_id_to_dst_id: Dict[int, int] = {}
                new_alias_counts: Dict[Tuple[int, str], int] = {}

                with dst_conn:
                    # 4a. Merge members (preserving local custom alias/tags/custom avatar!)
                    self._update_job(job, stage="合并群成员档案", percent=40.0)
                    for sm in src_conn.execute("SELECT * FROM members").fetchall():
                        uin = int(sm["uin"])
                        lm = local_members_map.get(uin)
                        inc_custom_path = (sm["custom_avatar_path"] or "").strip()
                        inc_cached_path = (sm["cached_avatar_path"] or "").strip()
                        has_inc_custom_file = bool(
                            inc_custom_path and (target_dir / inc_custom_path).is_file()
                        )
                        has_inc_cached_file = bool(
                            inc_cached_path and (target_dir / inc_cached_path).is_file()
                        )

                        if lm is None:
                            dst_conn.execute(
                                """
                                INSERT INTO members (
                                    uin, uid, latest_nick, latest_card, role, level,
                                    custom_alias, custom_tags_json,
                                    custom_avatar_path, custom_avatar_source, custom_avatar_updated_at,
                                    cached_avatar_path, cached_avatar_source, cached_avatar_updated_at,
                                    avatar_override_enabled, msg_count, media_count,
                                    first_seen_ts, last_seen_ts
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    uin,
                                    sm["uid"],
                                    sm["latest_nick"],
                                    sm["latest_card"],
                                    int(sm["role"]),
                                    int(sm["level"]),
                                    sm["custom_alias"],
                                    sm["custom_tags_json"],
                                    inc_custom_path if has_inc_custom_file else "",
                                    sm["custom_avatar_source"] if has_inc_custom_file else "",
                                    int(sm["custom_avatar_updated_at"]) if has_inc_custom_file else 0,
                                    inc_cached_path if has_inc_cached_file else "",
                                    sm["cached_avatar_source"] if has_inc_cached_file else "",
                                    int(sm["cached_avatar_updated_at"]) if has_inc_cached_file else 0,
                                    int(sm["avatar_override_enabled"]),
                                    0,
                                    0,
                                    int(sm["first_seen_ts"]),
                                    int(sm["last_seen_ts"]),
                                ),
                            )
                        else:
                            inc_newer = int(sm["last_seen_ts"]) >= int(lm["last_seen_ts"])
                            uid_v = (
                                sm["uid"]
                                if (sm["uid"] and (not lm["uid"] or inc_newer))
                                else lm["uid"]
                            )
                            nick_v = (
                                sm["latest_nick"]
                                if (sm["latest_nick"] and (not lm["latest_nick"] or inc_newer))
                                else lm["latest_nick"]
                            )
                            card_v = (
                                sm["latest_card"]
                                if (sm["latest_card"] and (not lm["latest_card"] or inc_newer))
                                else lm["latest_card"]
                            )
                            role_v = max(int(lm["role"]), int(sm["role"]))
                            level_v = max(int(lm["level"]), int(sm["level"]))

                            # Never clobber local custom_alias, custom_tags_json, or custom_avatar_*
                            alias_v = lm["custom_alias"] or sm["custom_alias"]
                            local_tags = (lm["custom_tags_json"] or "").strip()
                            tags_v = (
                                lm["custom_tags_json"]
                                if (local_tags and local_tags != "[]")
                                else sm["custom_tags_json"]
                            )

                            if (lm["custom_avatar_path"] or "").strip():
                                c_path = lm["custom_avatar_path"]
                                c_src = lm["custom_avatar_source"]
                                c_upd = int(lm["custom_avatar_updated_at"])
                                ov_en = int(lm["avatar_override_enabled"])
                            elif has_inc_custom_file:
                                c_path = inc_custom_path
                                c_src = sm["custom_avatar_source"]
                                c_upd = int(sm["custom_avatar_updated_at"])
                                ov_en = int(sm["avatar_override_enabled"])
                            else:
                                c_path = ""
                                c_src = ""
                                c_upd = 0
                                ov_en = int(lm["avatar_override_enabled"])

                            if (lm["cached_avatar_path"] or "").strip():
                                ca_path = lm["cached_avatar_path"]
                                ca_src = lm["cached_avatar_source"]
                                ca_upd = int(lm["cached_avatar_updated_at"])
                            elif has_inc_cached_file:
                                ca_path = inc_cached_path
                                ca_src = sm["cached_avatar_source"]
                                ca_upd = int(sm["cached_avatar_updated_at"])
                            else:
                                ca_path = ""
                                ca_src = ""
                                ca_upd = 0

                            f1, f2 = int(lm["first_seen_ts"]), int(sm["first_seen_ts"])
                            first_v = min(x for x in (f1, f2) if x > 0) if (f1 > 0 or f2 > 0) else 0
                            last_v = max(int(lm["last_seen_ts"]), int(sm["last_seen_ts"]))

                            dst_conn.execute(
                                """
                                UPDATE members SET
                                    uid = ?, latest_nick = ?, latest_card = ?, role = ?, level = ?,
                                    custom_alias = ?, custom_tags_json = ?,
                                    custom_avatar_path = ?, custom_avatar_source = ?, custom_avatar_updated_at = ?,
                                    cached_avatar_path = ?, cached_avatar_source = ?, cached_avatar_updated_at = ?,
                                    avatar_override_enabled = ?,
                                    first_seen_ts = ?, last_seen_ts = ?
                                WHERE uin = ?
                                """,
                                (
                                    uid_v,
                                    nick_v,
                                    card_v,
                                    role_v,
                                    level_v,
                                    alias_v,
                                    tags_v,
                                    c_path,
                                    c_src,
                                    c_upd,
                                    ca_path,
                                    ca_src,
                                    ca_upd,
                                    ov_en,
                                    first_v,
                                    last_v,
                                    uin,
                                ),
                            )

                    # 4b. Merge messages by dedup_key (stream in batches to keep RAM low)
                    existing_keys: Dict[str, int] = {
                        r[0]: int(r[1])
                        for r in dst_conn.execute("SELECT dedup_key, id FROM messages").fetchall()
                    }
                    total_inc_msgs = int(
                        src_conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
                    )
                    self._update_job(
                        job,
                        stage=f"去重合并消息 (0/{total_inc_msgs})",
                        current=0,
                        total=max(1, total_inc_msgs),
                        percent=45.0,
                    )

                    batch_size = 5000
                    last_src_id = 0
                    processed = 0

                    while True:
                        batch = src_conn.execute(
                            "SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?",
                            (last_src_id, batch_size),
                        ).fetchall()
                        if not batch:
                            break
                        b_min = int(batch[0]["id"])
                        b_max = int(batch[-1]["id"])
                        last_src_id = b_max

                        # Pre-load incoming media_assets for this batch
                        inc_media_by_msg: Dict[int, List[sqlite3.Row]] = {}
                        for ma in src_conn.execute(
                            "SELECT * FROM media_assets WHERE msg_id BETWEEN ? AND ? ORDER BY id ASC",
                            (b_min, b_max),
                        ).fetchall():
                            inc_media_by_msg.setdefault(int(ma["msg_id"]), []).append(ma)

                        fts_batch: List[Tuple[int, str]] = []
                        media_batch: List[Tuple[Any, ...]] = []
                        for msg in batch:
                            processed += 1
                            src_id = int(msg["id"])
                            dk = msg["dedup_key"]
                            inc_assets = inc_media_by_msg.get(src_id, [])

                            if dk in existing_keys:
                                dst_msg_id = existing_keys[dk]
                                if has_inc_bookmarks:
                                    src_id_to_dst_id[src_id] = dst_msg_id
                                skipped_duplicates += 1

                                # Upgrade locally missing media assets if incoming has non-missing!
                                non_missing_inc = [a for a in inc_assets if not a["is_missing"]]
                                if non_missing_inc:
                                    local_missing_rows = dst_conn.execute(
                                        "SELECT id, segment_index FROM media_assets WHERE msg_id = ? AND is_missing = 1",
                                        (dst_msg_id,),
                                    ).fetchall()
                                    if local_missing_rows:
                                        local_missing_by_seg = {
                                            int(r["segment_index"]): int(r["id"])
                                            for r in local_missing_rows
                                        }
                                        seg_patches: Dict[int, Tuple[str, str]] = {}
                                        for ia in non_missing_inc:
                                            s_idx = int(ia["segment_index"])
                                            if s_idx not in local_missing_by_seg:
                                                continue
                                            rel_p = ia["orig_rel_path"] or ""
                                            thumb_p = ia["thumb_rel_path"] or ""
                                            if rel_p and not (target_dir / rel_p).is_file():
                                                continue
                                            cur_u = dst_conn.execute(
                                                """
                                                UPDATE media_assets
                                                SET orig_rel_path = ?, thumb_rel_path = ?,
                                                    file_size = CASE WHEN ? > 0 THEN ? ELSE file_size END,
                                                    width = CASE WHEN ? > 0 THEN ? ELSE width END,
                                                    height = CASE WHEN ? > 0 THEN ? ELSE height END,
                                                    is_missing = 0
                                                WHERE id = ? AND is_missing = 1
                                                """,
                                                (
                                                    rel_p,
                                                    thumb_p,
                                                    int(ia["file_size"]),
                                                    int(ia["file_size"]),
                                                    int(ia["width"]),
                                                    int(ia["width"]),
                                                    int(ia["height"]),
                                                    int(ia["height"]),
                                                    local_missing_by_seg[s_idx],
                                                ),
                                            )
                                            if cur_u.rowcount > 0:
                                                upgraded_media += 1
                                                seg_patches[s_idx] = (rel_p, thumb_p)

                                        if seg_patches:
                                            row_seg = dst_conn.execute(
                                                "SELECT segments_json FROM messages WHERE id = ?",
                                                (dst_msg_id,),
                                            ).fetchone()
                                            try:
                                                segs = json.loads(row_seg["segments_json"]) if row_seg else []
                                            except Exception:
                                                segs = []
                                            if isinstance(segs, list):
                                                changed = False
                                                for s_idx, (rp, tp) in seg_patches.items():
                                                    if 0 <= s_idx < len(segs) and isinstance(segs[s_idx], dict):
                                                        segs[s_idx]["rel_path"] = rp
                                                        if tp:
                                                            segs[s_idx]["thumb_rel_path"] = tp
                                                        changed = True
                                                if changed:
                                                    dst_conn.execute(
                                                        "UPDATE messages SET segments_json = ? WHERE id = ?",
                                                        (
                                                            json.dumps(
                                                                segs,
                                                                ensure_ascii=False,
                                                                separators=(",", ":"),
                                                            ),
                                                            dst_msg_id,
                                                        ),
                                                    )
                                continue

                            # Insert new message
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
                                    dk,
                                    int(msg["group_id"]),
                                    int(msg["msg_seq"]),
                                    int(msg["msg_random"]),
                                    int(msg["timestamp"]),
                                    msg["date_day"],
                                    int(msg["sender_uin"]),
                                    msg["sender_uid"],
                                    msg["sender_name_snapshot"],
                                    msg["msg_type"],
                                    msg["plain_text"],
                                    msg["segments_json"],
                                    int(msg["reply_to_seq"]),
                                    msg["reply_preview_json"],
                                    msg["reactions_json"],
                                    int(msg["has_media"]),
                                    msg["source_tag"],
                                ),
                            )
                            new_id = int(cur_ins.lastrowid)
                            existing_keys[dk] = new_id
                            if has_inc_bookmarks:
                                src_id_to_dst_id[src_id] = new_id
                            inserted_messages += 1

                            uin_i = int(msg["sender_uin"] or 0)
                            snap_s = (msg["sender_name_snapshot"] or "").strip()
                            if uin_i > 0 and snap_s:
                                new_alias_counts[(uin_i, snap_s)] = (
                                    new_alias_counts.get((uin_i, snap_s), 0) + 1
                                )

                            # Queue FTS5 & media_assets for fast batch insert
                            seg_text = segment_for_fts(msg["plain_text"])
                            if seg_text:
                                fts_batch.append((new_id, seg_text))

                            for ia in inc_assets:
                                media_batch.append(
                                    (
                                        new_id,
                                        int(ia["segment_index"]),
                                        int(ia["sender_uin"]),
                                        int(ia["timestamp"]),
                                        ia["date_day"],
                                        ia["media_type"],
                                        ia["md5"],
                                        ia["file_name"],
                                        ia["orig_rel_path"],
                                        ia["thumb_rel_path"],
                                        int(ia["file_size"]),
                                        int(ia["duration_sec"]),
                                        int(ia["width"]),
                                        int(ia["height"]),
                                        int(ia["is_missing"]),
                                    )
                                )

                        if fts_batch:
                            dst_conn.executemany(
                                "INSERT INTO messages_fts(rowid, content_segmented) VALUES (?, ?)",
                                fts_batch,
                            )
                        if media_batch:
                            dst_conn.executemany(
                                """
                                INSERT INTO media_assets (
                                    msg_id, segment_index, sender_uin, timestamp, date_day,
                                    media_type, md5, file_name, orig_rel_path, thumb_rel_path,
                                    file_size, duration_sec, width, height, is_missing
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                media_batch,
                            )

                        self._update_job(
                            job,
                            stage=f"去重合并消息 ({processed}/{total_inc_msgs})",
                            current=processed,
                            total=max(1, total_inc_msgs),
                            percent=45.0 + (processed / max(1, total_inc_msgs)) * 40.0,
                        )

                    # 4c. Merge member_aliases (min first_ts, max last_ts, accurate use_count)
                    self._update_job(job, stage="合并历史群名片", percent=87.0)
                    existing_aliases = {
                        (int(r["uin"]), r["alias_name"]): (
                            int(r["first_ts"]),
                            int(r["last_ts"]),
                            int(r["use_count"]),
                        )
                        for r in dst_conn.execute(
                            "SELECT uin, alias_name, first_ts, last_ts, use_count FROM member_aliases"
                        ).fetchall()
                    }
                    for sa in src_conn.execute(
                        "SELECT uin, alias_name, first_ts, last_ts, use_count FROM member_aliases"
                    ).fetchall():
                        key = (int(sa["uin"]), sa["alias_name"])
                        s_fts = int(sa["first_ts"])
                        s_lts = int(sa["last_ts"])
                        s_cnt = int(sa["use_count"])
                        if key not in existing_aliases:
                            dst_conn.execute(
                                """
                                INSERT INTO member_aliases (uin, alias_name, first_ts, last_ts, use_count)
                                VALUES (?, ?, ?, ?, ?)
                                """,
                                (key[0], key[1], s_fts, s_lts, s_cnt),
                            )
                            existing_aliases[key] = (s_fts, s_lts, s_cnt)
                        else:
                            e_fts, e_lts, e_cnt = existing_aliases[key]
                            m_fts = (
                                min(x for x in (e_fts, s_fts) if x > 0)
                                if (e_fts > 0 or s_fts > 0)
                                else 0
                            )
                            m_lts = max(e_lts, s_lts)
                            added = new_alias_counts.get(key, 0)
                            new_cnt = max(e_cnt + added, s_cnt)
                            dst_conn.execute(
                                """
                                UPDATE member_aliases
                                SET first_ts = ?, last_ts = ?, use_count = ?
                                WHERE uin = ? AND alias_name = ?
                                """,
                                (m_fts, m_lts, new_cnt, key[0], key[1]),
                            )

                    # 4d. Merge collections (by name) & bookmarks (dedup by start/end/title)
                    self._update_job(job, stage="合并收藏与合集", percent=90.0)
                    local_cols: Dict[str, int] = {
                        r["name"]: int(r["id"])
                        for r in dst_conn.execute("SELECT id, name FROM collections").fetchall()
                    }
                    col_id_map: Dict[int, int] = {}
                    for sc in src_conn.execute("SELECT * FROM collections").fetchall():
                        cname = sc["name"]
                        if cname in local_cols:
                            col_id_map[int(sc["id"])] = local_cols[cname]
                        else:
                            cur_c = dst_conn.execute(
                                "INSERT INTO collections (name, description, color, created_at) VALUES (?, ?, ?, ?)",
                                (cname, sc["description"], sc["color"], int(sc["created_at"])),
                            )
                            new_cid = int(cur_c.lastrowid)
                            local_cols[cname] = new_cid
                            col_id_map[int(sc["id"])] = new_cid

                    existing_bms: Set[Tuple[int, int, str]] = {
                        (int(r["start_msg_id"]), int(r["end_msg_id"]), r["title"])
                        for r in dst_conn.execute(
                            "SELECT start_msg_id, end_msg_id, title FROM bookmarks"
                        ).fetchall()
                    }
                    for sb in src_conn.execute("SELECT * FROM bookmarks").fetchall():
                        new_start = src_id_to_dst_id.get(int(sb["start_msg_id"]))
                        new_end = src_id_to_dst_id.get(int(sb["end_msg_id"]))
                        if new_start is None or new_end is None:
                            continue
                        bm_key = (new_start, new_end, sb["title"])
                        if bm_key in existing_bms:
                            continue
                        new_col = (
                            col_id_map.get(int(sb["collection_id"]))
                            if sb["collection_id"] is not None
                            else None
                        )
                        dst_conn.execute(
                            """
                            INSERT INTO bookmarks (
                                collection_id, start_msg_id, end_msg_id,
                                title, note, tags_json, created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                new_col,
                                new_start,
                                new_end,
                                sb["title"],
                                sb["note"],
                                sb["tags_json"],
                                int(sb["created_at"]),
                            ),
                        )
                        existing_bms.add(bm_key)
                        bookmarks_merged += 1

                    # 4e. Recompute daily_stats, members counts & archive_meta
                    self._update_job(job, stage="重算统计与元数据", percent=94.0)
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

                    total_msgs, min_ts, max_ts = dst_conn.execute(
                        "SELECT COUNT(*), COALESCE(MIN(CASE WHEN timestamp>0 THEN timestamp END), 0), COALESCE(MAX(timestamp), 0) FROM messages"
                    ).fetchone()
                    existing_meta = dict(
                        dst_conn.execute("SELECT key, value FROM archive_meta").fetchall()
                    )
                    try:
                        sources = json.loads(existing_meta.get("sources_json") or "[]")
                        if not isinstance(sources, list):
                            sources = []
                    except Exception:
                        sources = []
                    now_str = time.strftime("%Y-%m-%d %H:%M:%S")
                    sources.append(
                        {
                            "source_tag": f"pkg:{pkg.name}",
                            "imported_at": now_str,
                            "inserted": inserted_messages,
                            "duplicates": skipped_duplicates,
                        }
                    )
                    dst_conn.executemany(
                        "INSERT OR REPLACE INTO archive_meta(key, value) VALUES (?, ?)",
                        [
                            ("total_messages", str(int(total_msgs))),
                            ("first_ts", str(int(min_ts))),
                            ("last_ts", str(int(max_ts))),
                            ("updated_at", now_str),
                            ("sources_json", json.dumps(sources, ensure_ascii=False)),
                        ],
                    )
                    group_id = int(existing_meta.get("group_id") or info["group_id"] or 0)
                    group_name = existing_meta.get("group_name") or info["group_name"] or archive_id

                elapsed = round(time.time() - t0, 2)
                self._update_job(
                    job,
                    log=(
                        f"合并完成：新增 {inserted_messages:,} 条，跳过重复 {skipped_duplicates:,} 条，"
                        f"补齐媒体 {upgraded_media:,} 个，合并收藏 {bookmarks_merged:,} 条 ({elapsed}s)"
                    ),
                )
                self.archives.invalidate_cache(archive_id)
                return {
                    "mode": "merge",
                    "archive_id": archive_id,
                    "group_id": group_id,
                    "group_name": group_name,
                    "inserted_messages": inserted_messages,
                    "skipped_duplicates": skipped_duplicates,
                    "upgraded_media": upgraded_media,
                    "copied_media": media_files_copied,
                    "media_files_copied": media_files_copied,
                    "avatars_copied": avatars_copied,
                    "bookmarks_merged": bookmarks_merged,
                    "total_messages": int(total_msgs),
                    "elapsed_sec": elapsed,
                }
            finally:
                src_conn.close()
                dst_conn.close()

    def _import_merge_fast_swap(
        self,
        *,
        inc_db: Path,
        local_db_path: Path,
        pkg: Path,
        archive_id: str,
        target_dir: Path,
        info: Dict[str, Any],
        job: TransferJobState,
        t0: float,
        media_files_copied: int,
        avatars_copied: int,
        local_msg_count: int,
        total_inc_msgs: int,
    ) -> Dict[str, Any]:
        """Fast-path merge: use the huge already-indexed incoming DB as base and fold tiny local DB onto it.

        Preserves 100% of local custom avatars, custom aliases/tags, bookmarks, collections & unique messages,
        while avoiding re-running jieba FTS5 tokenization on 1M+ incoming rows!
        """
        self._update_job(
            job,
            stage=f"启用大归档极速合并模式（导入 {total_inc_msgs:,} 条，本地 {local_msg_count:,} 条）",
            percent=42.0,
            log=f"检测到超大归档包（{total_inc_msgs:,} 条 vs 本地 {local_msg_count:,} 条），自动启用极速合并以保留已有全文索引",
        )
        base_conn = sqlite3.connect(str(inc_db), timeout=30.0)
        base_conn.row_factory = sqlite3.Row
        base_conn.execute("PRAGMA foreign_keys = ON;")
        base_conn.execute("PRAGMA journal_mode = WAL;")
        base_conn.execute("PRAGMA synchronous = NORMAL;")
        base_conn.execute("PRAGMA cache_size = -131072;")
        base_conn.execute("PRAGMA temp_store = MEMORY;")

        loc_conn = sqlite3.connect(f"file:{local_db_path}?mode=ro", uri=True, timeout=30.0)
        loc_conn.row_factory = sqlite3.Row

        local_only_inserted = 0
        overlap_count = 0
        upgraded_media = 0
        bookmarks_merged = 0
        local_id_to_base_id: Dict[int, int] = {}
        new_alias_counts: Dict[Tuple[int, str], int] = {}

        try:
            # Snapshot incoming bookmarks count before merging local bookmarks
            inc_bookmarks_count = int(base_conn.execute("SELECT COUNT(*) FROM bookmarks").fetchone()[0])
            base_members_map: Dict[int, sqlite3.Row] = {
                int(r["uin"]): r for r in base_conn.execute("SELECT * FROM members").fetchall()
            }

            with base_conn:
                # 1. Fold local members onto base_conn (LOCAL custom alias/tags/avatars strictly WIN!)
                self._update_job(job, stage="合并群成员与自定义头像设置", percent=48.0)
                for lm in loc_conn.execute("SELECT * FROM members").fetchall():
                    uin = int(lm["uin"])
                    bm = base_members_map.get(uin)
                    loc_c_path = (lm["custom_avatar_path"] or "").strip()
                    loc_ca_path = (lm["cached_avatar_path"] or "").strip()
                    has_loc_c = bool(loc_c_path and (target_dir / loc_c_path).is_file())
                    has_loc_ca = bool(loc_ca_path and (target_dir / loc_ca_path).is_file())

                    if bm is None:
                        base_conn.execute(
                            """
                            INSERT INTO members (
                                uin, uid, latest_nick, latest_card, role, level,
                                custom_alias, custom_tags_json,
                                custom_avatar_path, custom_avatar_source, custom_avatar_updated_at,
                                cached_avatar_path, cached_avatar_source, cached_avatar_updated_at,
                                avatar_override_enabled, msg_count, media_count,
                                first_seen_ts, last_seen_ts
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                uin,
                                lm["uid"],
                                lm["latest_nick"],
                                lm["latest_card"],
                                int(lm["role"]),
                                int(lm["level"]),
                                lm["custom_alias"],
                                lm["custom_tags_json"],
                                loc_c_path if has_loc_c else "",
                                lm["custom_avatar_source"] if has_loc_c else "",
                                int(lm["custom_avatar_updated_at"]) if has_loc_c else 0,
                                loc_ca_path if has_loc_ca else "",
                                lm["cached_avatar_source"] if has_loc_ca else "",
                                int(lm["cached_avatar_updated_at"]) if has_loc_ca else 0,
                                int(lm["avatar_override_enabled"]),
                                0,
                                0,
                                int(lm["first_seen_ts"]),
                                int(lm["last_seen_ts"]),
                            ),
                        )
                    else:
                        inc_newer = int(bm["last_seen_ts"]) >= int(lm["last_seen_ts"])
                        uid_v = bm["uid"] if (bm["uid"] and (not lm["uid"] or inc_newer)) else lm["uid"]
                        nick_v = bm["latest_nick"] if (bm["latest_nick"] and (not lm["latest_nick"] or inc_newer)) else lm["latest_nick"]
                        card_v = bm["latest_card"] if (bm["latest_card"] and (not lm["latest_card"] or inc_newer)) else lm["latest_card"]
                        role_v = max(int(lm["role"]), int(bm["role"]))
                        level_v = max(int(lm["level"]), int(bm["level"]))

                        alias_v = lm["custom_alias"] or bm["custom_alias"]
                        local_tags = (lm["custom_tags_json"] or "").strip()
                        tags_v = lm["custom_tags_json"] if (local_tags and local_tags != "[]") else bm["custom_tags_json"]

                        bm_c_path = (bm["custom_avatar_path"] or "").strip()
                        has_bm_c = bool(bm_c_path and (target_dir / bm_c_path).is_file())
                        if has_loc_c:
                            c_path, c_src, c_upd, ov_en = (
                                loc_c_path,
                                lm["custom_avatar_source"],
                                int(lm["custom_avatar_updated_at"]),
                                int(lm["avatar_override_enabled"]),
                            )
                        elif has_bm_c:
                            c_path, c_src, c_upd, ov_en = (
                                bm_c_path,
                                bm["custom_avatar_source"],
                                int(bm["custom_avatar_updated_at"]),
                                int(bm["avatar_override_enabled"]),
                            )
                        else:
                            c_path, c_src, c_upd, ov_en = "", "", 0, int(lm["avatar_override_enabled"])

                        bm_ca_path = (bm["cached_avatar_path"] or "").strip()
                        has_bm_ca = bool(bm_ca_path and (target_dir / bm_ca_path).is_file())
                        if has_loc_ca:
                            ca_path, ca_src, ca_upd = loc_ca_path, lm["cached_avatar_source"], int(lm["cached_avatar_updated_at"])
                        elif has_bm_ca:
                            ca_path, ca_src, ca_upd = bm_ca_path, bm["cached_avatar_source"], int(bm["cached_avatar_updated_at"])
                        else:
                            ca_path, ca_src, ca_upd = "", "", 0

                        f1, f2 = int(lm["first_seen_ts"]), int(bm["first_seen_ts"])
                        first_v = min(x for x in (f1, f2) if x > 0) if (f1 > 0 or f2 > 0) else 0
                        last_v = max(int(lm["last_seen_ts"]), int(bm["last_seen_ts"]))

                        base_conn.execute(
                            """
                            UPDATE members SET
                                uid = ?, latest_nick = ?, latest_card = ?, role = ?, level = ?,
                                custom_alias = ?, custom_tags_json = ?,
                                custom_avatar_path = ?, custom_avatar_source = ?, custom_avatar_updated_at = ?,
                                cached_avatar_path = ?, cached_avatar_source = ?, cached_avatar_updated_at = ?,
                                avatar_override_enabled = ?,
                                first_seen_ts = ?, last_seen_ts = ?
                            WHERE uin = ?
                            """,
                            (
                                uid_v, nick_v, card_v, role_v, level_v,
                                alias_v, tags_v,
                                c_path, c_src, c_upd,
                                ca_path, ca_src, ca_upd,
                                ov_en, first_v, last_v, uin,
                            ),
                        )

                # 2. Fold local messages onto base_conn using indexed dedup_key lookups (only ~local_msg_count lookups!)
                self._update_job(job, stage=f"合并本地 {local_msg_count:,} 条记录至完整归档", percent=60.0)
                loc_media_by_msg: Dict[int, List[sqlite3.Row]] = {}
                for ma in loc_conn.execute("SELECT * FROM media_assets ORDER BY id ASC").fetchall():
                    loc_media_by_msg.setdefault(int(ma["msg_id"]), []).append(ma)

                fts_batch: List[Tuple[int, str]] = []
                media_batch: List[Tuple[Any, ...]] = []
                for msg in loc_conn.execute("SELECT * FROM messages ORDER BY id ASC").fetchall():
                    loc_id = int(msg["id"])
                    dk = msg["dedup_key"]
                    loc_assets = loc_media_by_msg.get(loc_id, [])
                    hit = base_conn.execute("SELECT id FROM messages WHERE dedup_key = ?", (dk,)).fetchone()
                    if hit is not None:
                        base_msg_id = int(hit["id"])
                        local_id_to_base_id[loc_id] = base_msg_id
                        overlap_count += 1
                        # Upgrade any missing media in incoming DB using local non-missing media (and count reverse upgrades)
                        base_assets = base_conn.execute(
                            "SELECT id, segment_index, is_missing FROM media_assets WHERE msg_id = ?",
                            (base_msg_id,),
                        ).fetchall()
                        base_missing_by_seg = {
                            int(r["segment_index"]): int(r["id"])
                            for r in base_assets
                            if r["is_missing"]
                        }
                        base_present_segs = {
                            int(r["segment_index"]) for r in base_assets if not r["is_missing"]
                        }
                        for la in loc_assets:
                            s_idx = int(la["segment_index"])
                            if la["is_missing"] and s_idx in base_present_segs:
                                upgraded_media += 1
                        seg_patches: Dict[int, Tuple[str, str]] = {}
                        for la in loc_assets:
                            if la["is_missing"]:
                                continue
                            s_idx = int(la["segment_index"])
                            if s_idx not in base_missing_by_seg:
                                continue
                            rel_p = la["orig_rel_path"] or ""
                            thumb_p = la["thumb_rel_path"] or ""
                            if rel_p and not (target_dir / rel_p).is_file():
                                continue
                            cur_u = base_conn.execute(
                                """
                                UPDATE media_assets
                                SET orig_rel_path = ?, thumb_rel_path = ?,
                                    file_size = CASE WHEN ? > 0 THEN ? ELSE file_size END,
                                    width = CASE WHEN ? > 0 THEN ? ELSE width END,
                                    height = CASE WHEN ? > 0 THEN ? ELSE height END,
                                    is_missing = 0
                                WHERE id = ? AND is_missing = 1
                                """,
                                (
                                    rel_p, thumb_p,
                                    int(la["file_size"]), int(la["file_size"]),
                                    int(la["width"]), int(la["width"]),
                                    int(la["height"]), int(la["height"]),
                                    base_missing_by_seg[s_idx],
                                ),
                            )
                            if cur_u.rowcount > 0:
                                seg_patches[s_idx] = (rel_p, thumb_p)
                        if seg_patches:
                            row_seg = base_conn.execute(
                                "SELECT segments_json FROM messages WHERE id = ?", (base_msg_id,)
                            ).fetchone()
                            try:
                                segs = json.loads(row_seg["segments_json"]) if row_seg else []
                            except Exception:
                                segs = []
                            if isinstance(segs, list):
                                changed = False
                                for s_idx, (rp, tp) in seg_patches.items():
                                    if 0 <= s_idx < len(segs) and isinstance(segs[s_idx], dict):
                                        segs[s_idx]["rel_path"] = rp
                                        if tp:
                                            segs[s_idx]["thumb_rel_path"] = tp
                                        changed = True
                                if changed:
                                    base_conn.execute(
                                        "UPDATE messages SET segments_json = ? WHERE id = ?",
                                        (json.dumps(segs, ensure_ascii=False, separators=(",", ":")), base_msg_id),
                                    )
                        continue

                    cur_ins = base_conn.execute(
                        """
                        INSERT INTO messages (
                            dedup_key, group_id, msg_seq, msg_random, timestamp, date_day,
                            sender_uin, sender_uid, sender_name_snapshot, msg_type,
                            plain_text, segments_json, reply_to_seq, reply_preview_json,
                            reactions_json, has_media, source_tag
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            dk, int(msg["group_id"]), int(msg["msg_seq"]), int(msg["msg_random"]),
                            int(msg["timestamp"]), msg["date_day"], int(msg["sender_uin"]),
                            msg["sender_uid"], msg["sender_name_snapshot"], msg["msg_type"],
                            msg["plain_text"], msg["segments_json"], int(msg["reply_to_seq"]),
                            msg["reply_preview_json"], msg["reactions_json"],
                            int(msg["has_media"]), msg["source_tag"],
                        ),
                    )
                    new_id = int(cur_ins.lastrowid)
                    local_id_to_base_id[loc_id] = new_id
                    local_only_inserted += 1

                    uin_i = int(msg["sender_uin"] or 0)
                    snap_s = (msg["sender_name_snapshot"] or "").strip()
                    if uin_i > 0 and snap_s:
                        new_alias_counts[(uin_i, snap_s)] = new_alias_counts.get((uin_i, snap_s), 0) + 1

                    seg_text = segment_for_fts(msg["plain_text"])
                    if seg_text:
                        fts_batch.append((new_id, seg_text))
                    for la in loc_assets:
                        media_batch.append(
                            (
                                new_id, int(la["segment_index"]), int(la["sender_uin"]),
                                int(la["timestamp"]), la["date_day"], la["media_type"],
                                la["md5"], la["file_name"], la["orig_rel_path"], la["thumb_rel_path"],
                                int(la["file_size"]), int(la["duration_sec"]),
                                int(la["width"]), int(la["height"]), int(la["is_missing"]),
                            )
                        )

                if fts_batch:
                    base_conn.executemany(
                        "INSERT INTO messages_fts(rowid, content_segmented) VALUES (?, ?)", fts_batch
                    )
                if media_batch:
                    base_conn.executemany(
                        """
                        INSERT INTO media_assets (
                            msg_id, segment_index, sender_uin, timestamp, date_day,
                            media_type, md5, file_name, orig_rel_path, thumb_rel_path,
                            file_size, duration_sec, width, height, is_missing
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        media_batch,
                    )

                # 3. Merge member_aliases
                self._update_job(job, stage="合并历史群名片与收藏", percent=78.0)
                base_aliases = {
                    (int(r["uin"]), r["alias_name"]): (int(r["first_ts"]), int(r["last_ts"]), int(r["use_count"]))
                    for r in base_conn.execute(
                        "SELECT uin, alias_name, first_ts, last_ts, use_count FROM member_aliases"
                    ).fetchall()
                }
                for la in loc_conn.execute(
                    "SELECT uin, alias_name, first_ts, last_ts, use_count FROM member_aliases"
                ).fetchall():
                    key = (int(la["uin"]), la["alias_name"])
                    l_fts, l_lts, l_cnt = int(la["first_ts"]), int(la["last_ts"]), int(la["use_count"])
                    if key not in base_aliases:
                        base_conn.execute(
                            "INSERT INTO member_aliases (uin, alias_name, first_ts, last_ts, use_count) VALUES (?, ?, ?, ?, ?)",
                            (key[0], key[1], l_fts, l_lts, l_cnt),
                        )
                        base_aliases[key] = (l_fts, l_lts, l_cnt)
                    else:
                        b_fts, b_lts, b_cnt = base_aliases[key]
                        m_fts = min(x for x in (b_fts, l_fts) if x > 0) if (b_fts > 0 or l_fts > 0) else 0
                        m_lts = max(b_lts, l_lts)
                        new_cnt = max(b_cnt + new_alias_counts.get(key, 0), l_cnt)
                        base_conn.execute(
                            "UPDATE member_aliases SET first_ts = ?, last_ts = ?, use_count = ? WHERE uin = ? AND alias_name = ?",
                            (m_fts, m_lts, new_cnt, key[0], key[1]),
                        )

                # 4. Merge local collections & bookmarks onto base_conn
                base_cols = {r["name"]: int(r["id"]) for r in base_conn.execute("SELECT id, name FROM collections").fetchall()}
                col_id_map: Dict[int, int] = {}
                for lc in loc_conn.execute("SELECT * FROM collections").fetchall():
                    cname = lc["name"]
                    if cname in base_cols:
                        col_id_map[int(lc["id"])] = base_cols[cname]
                    else:
                        cur_c = base_conn.execute(
                            "INSERT INTO collections (name, description, color, created_at) VALUES (?, ?, ?, ?)",
                            (cname, lc["description"], lc["color"], int(lc["created_at"])),
                        )
                        new_cid = int(cur_c.lastrowid)
                        base_cols[cname] = new_cid
                        col_id_map[int(lc["id"])] = new_cid

                base_bms: Set[Tuple[int, int, str]] = {
                    (int(r["start_msg_id"]), int(r["end_msg_id"]), r["title"])
                    for r in base_conn.execute("SELECT start_msg_id, end_msg_id, title FROM bookmarks").fetchall()
                }
                dup_local_bms = 0
                for lb in loc_conn.execute("SELECT * FROM bookmarks").fetchall():
                    new_start = local_id_to_base_id.get(int(lb["start_msg_id"]))
                    new_end = local_id_to_base_id.get(int(lb["end_msg_id"]))
                    if new_start is None or new_end is None:
                        continue
                    bm_key = (new_start, new_end, lb["title"])
                    if bm_key in base_bms:
                        dup_local_bms += 1
                        continue
                    new_col = col_id_map.get(int(lb["collection_id"])) if lb["collection_id"] is not None else None
                    base_conn.execute(
                        """
                        INSERT INTO bookmarks (
                            collection_id, start_msg_id, end_msg_id,
                            title, note, tags_json, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (new_col, new_start, new_end, lb["title"], lb["note"], lb["tags_json"], int(lb["created_at"])),
                    )
                    base_bms.add(bm_key)
                bookmarks_merged = max(0, inc_bookmarks_count - dup_local_bms)

                # 5. Recompute stats only if local added unique messages; otherwise update metadata directly!
                self._update_job(job, stage="更新归档统计与元数据", percent=88.0)
                if local_only_inserted > 0:
                    base_conn.execute(
                        """
                        UPDATE members SET
                            msg_count = COALESCE((SELECT COUNT(*) FROM messages WHERE sender_uin = members.uin), 0),
                            media_count = COALESCE((SELECT COUNT(*) FROM media_assets WHERE sender_uin = members.uin), 0),
                            first_seen_ts = COALESCE((SELECT MIN(timestamp) FROM messages WHERE sender_uin = members.uin AND timestamp > 0), 0),
                            last_seen_ts = COALESCE((SELECT MAX(timestamp) FROM messages WHERE sender_uin = members.uin), 0)
                        """
                    )
                    base_conn.execute("DELETE FROM daily_stats")
                    base_conn.execute(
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

                total_msgs, min_ts, max_ts = base_conn.execute(
                    "SELECT COUNT(*), COALESCE(MIN(CASE WHEN timestamp>0 THEN timestamp END), 0), COALESCE(MAX(timestamp), 0) FROM messages"
                ).fetchone()
                local_meta = dict(loc_conn.execute("SELECT key, value FROM archive_meta").fetchall())
                base_meta = dict(base_conn.execute("SELECT key, value FROM archive_meta").fetchall())
                try:
                    sources = json.loads(local_meta.get("sources_json") or "[]")
                    if not isinstance(sources, list):
                        sources = []
                except Exception:
                    sources = []
                now_str = time.strftime("%Y-%m-%d %H:%M:%S")
                inserted_from_pkg = max(0, total_inc_msgs - overlap_count)
                sources.append(
                    {
                        "source_tag": f"pkg:{pkg.name}",
                        "imported_at": now_str,
                        "inserted": inserted_from_pkg,
                        "duplicates": overlap_count,
                    }
                )
                group_id = int(local_meta.get("group_id") or base_meta.get("group_id") or info["group_id"] or 0)
                group_name = local_meta.get("group_name") or base_meta.get("group_name") or info["group_name"] or archive_id
                base_conn.executemany(
                    "INSERT OR REPLACE INTO archive_meta(key, value) VALUES (?, ?)",
                    [
                        ("group_id", str(group_id)),
                        ("group_name", group_name),
                        ("total_messages", str(int(total_msgs))),
                        ("first_ts", str(int(min_ts))),
                        ("last_ts", str(int(max_ts))),
                        ("updated_at", now_str),
                        ("sources_json", json.dumps(sources, ensure_ascii=False)),
                    ],
                )
                if local_meta.get("created_at"):
                    base_conn.execute(
                        "INSERT OR REPLACE INTO archive_meta(key, value) VALUES ('created_at', ?)",
                        (local_meta["created_at"],),
                    )

            # Flush WAL into single clean file before atomic swap
            base_conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            base_conn.execute("PRAGMA journal_mode = DELETE;")
        finally:
            loc_conn.close()
            base_conn.close()

        # Atomically replace local archive.db with the merged DB (cleaning old -wal/-shm sidecars)
        self._update_job(job, stage="原子切换合并后数据库", percent=96.0)
        for suffix in ("-wal", "-shm"):
            inc_sc = inc_db.with_name(inc_db.name + suffix)
            if inc_sc.exists():
                try:
                    inc_sc.unlink()
                except OSError:
                    pass

        swapped = False
        for _ in range(5):
            try:
                for suffix in ("-wal", "-shm"):
                    sc = local_db_path.with_name(local_db_path.name + suffix)
                    if sc.exists():
                        sc.unlink()
                os.replace(inc_db, local_db_path)
                swapped = True
                break
            except OSError:
                time.sleep(0.15)

        if not swapped:
            # Safe transactional fallback if another reader temporarily holds local_db_path or cross-drive
            src_b = sqlite3.connect(f"file:{inc_db}?mode=ro", uri=True, timeout=30.0)
            dst_b = sqlite3.connect(str(local_db_path), timeout=30.0)
            try:
                src_b.backup(dst_b)
            finally:
                src_b.close()
                dst_b.close()

        elapsed = round(time.time() - t0, 2)
        self._update_job(
            job,
            log=(
                f"极速合并完成：新增 {inserted_from_pkg:,} 条，跳过重复 {overlap_count:,} 条，"
                f"补齐媒体 {upgraded_media:,} 个，合并收藏 {bookmarks_merged:,} 条 ({elapsed}s)"
            ),
        )
        return {
            "mode": "merge",
            "archive_id": archive_id,
            "group_id": group_id,
            "group_name": group_name,
            "inserted_messages": inserted_from_pkg,
            "skipped_duplicates": overlap_count,
            "upgraded_media": upgraded_media,
            "copied_media": media_files_copied,
            "media_files_copied": media_files_copied,
            "avatars_copied": avatars_copied,
            "bookmarks_merged": bookmarks_merged,
            "total_messages": int(total_msgs),
            "elapsed_sec": elapsed,
        }
