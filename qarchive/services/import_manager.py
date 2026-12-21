"""Universal background job manager for Web Import Wizard (any PC, any account, any group)."""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from qarchive.config import (
    discover_ntqq_accounts,
    get_archives_dir,
    get_decrypted_dir,
    normalize_user_path,
)
from qarchive.crypto import decrypt_directory
from qarchive.storage import build_or_merge_archive, list_available_groups

from .archive_service import ArchiveService


@dataclass
class JobState:
    job_id: str
    kind: str  # decrypt | import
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
            "logs": self.logs[-30:],
        }


class ImportJobManager:
    """Thread-safe manager powering the universal Web Import Wizard."""

    def __init__(self, archive_service: ArchiveService) -> None:
        self.archives = archive_service
        self._lock = threading.Lock()
        self._jobs: Dict[str, JobState] = {}

    def get_job(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise FileNotFoundError(f"Job not found: {job_id}")
            return job.to_dict()

    def list_jobs(self) -> List[Dict[str, Any]]:
        with self._lock:
            items = sorted(self._jobs.values(), key=lambda j: j.started_at, reverse=True)
            return [j.to_dict() for j in items[:30]]

    def discover_sources(self, extra_roots: Optional[List[str]] = None) -> Dict[str, Any]:
        roots = [normalize_user_path(r) for r in extra_roots if r and r.strip()] if extra_roots else None
        accounts = discover_ntqq_accounts(roots)
        dec_root = get_decrypted_dir()
        decrypted_dirs = []
        if dec_root.is_dir():
            for child in sorted(dec_root.iterdir()):
                if child.is_dir() and (child / "nt_msg.db").is_file():
                    decrypted_dirs.append(
                        {
                            "name": child.name,
                            "path": str(child),
                            "has_key_map": (child / "key_map.json").is_file(),
                            "nt_msg_size_bytes": (child / "nt_msg.db").stat().st_size,
                        }
                    )
        return {
            "ntqq_accounts": [
                {
                    "qq_number": a.qq_number,
                    "root_dir": str(a.root_dir),
                    "nt_db_dir": str(a.nt_db_dir),
                    "nt_data_dir": str(a.nt_data_dir) if a.nt_data_dir else "",
                    "nt_msg_size_bytes": a.nt_msg_size_bytes,
                }
                for a in accounts
            ],
            "decrypted_dirs": decrypted_dirs,
        }

    def scan_groups(self, decrypted_dir: str) -> List[Dict[str, Any]]:
        groups = list_available_groups(Path(decrypted_dir))
        existing_map = {a["archive_id"]: a for a in self.archives.list_archives()}
        out = []
        for g in groups:
            ex = existing_map.get(str(g.group_id))
            out.append(
                {
                    "group_id": g.group_id,
                    "group_name": g.group_name,
                    "msg_count": g.msg_count,
                    "sender_count": g.sender_count,
                    "first_ts": g.first_ts,
                    "last_ts": g.last_ts,
                    "already_archived": ex is not None,
                    "existing_total_messages": ex["total_messages"] if ex else 0,
                }
            )
        return out

    def start_decrypt_job(
        self,
        db_dir: str,
        account_label: str = "",
        out_dir: str = "",
        key_map_path: str = "",
    ) -> Dict[str, Any]:
        db_path = Path(db_dir)
        if not db_path.is_dir():
            raise FileNotFoundError(f"nt_db directory not found: {db_dir}")

        label = account_label.strip() or db_path.parent.parent.name or "account"
        target_out = Path(out_dir) if out_dir.strip() else (get_decrypted_dir() / label)
        key_file = Path(key_map_path) if key_map_path.strip() else None

        job = JobState(
            job_id=uuid.uuid4().hex[:12],
            kind="decrypt",
            status="running",
            stage="Initializing decryptor",
            started_at=time.time(),
        )
        with self._lock:
            self._jobs[job.job_id] = job

        def worker() -> None:
            def cb(stage: str, cur: int, total: int) -> None:
                with self._lock:
                    job.stage = stage
                    job.current = cur
                    job.total = total
                    job.percent = (cur / total * 100.0) if total > 0 else 0.0

            try:
                results = decrypt_directory(db_path, target_out, key_file=key_file, progress_cb=cb)
                res_dicts = [
                    {
                        "db_name": r.db_name,
                        "output_path": str(r.output_path),
                        "ok": r.ok,
                        "tables": r.tables,
                        "elapsed_sec": round(r.elapsed_sec, 2),
                        "error": r.error,
                    }
                    for r in results
                ]
                with self._lock:
                    job.status = "done" if any(r.ok for r in results) else "failed"
                    job.stage = "Completed"
                    job.percent = 100.0
                    job.finished_at = time.time()
                    job.result = {"decrypted_dir": str(target_out), "files": res_dicts}
                    if job.status == "failed":
                        job.error = "; ".join(r.error for r in results if r.error) or "Decryption failed"
            except Exception as exc:
                with self._lock:
                    job.status = "failed"
                    job.error = str(exc)
                    job.finished_at = time.time()

        threading.Thread(target=worker, daemon=True).start()
        return job.to_dict()

    def start_import_job(
        self,
        decrypted_dir: str,
        group_ids: List[int],
        nt_data_dir: str = "",
        source_tag: str = "default",
    ) -> Dict[str, Any]:
        if not group_ids:
            raise ValueError("At least one group_id must be selected")
        dec_path = Path(decrypted_dir)
        if not (dec_path / "nt_msg.db").is_file():
            raise FileNotFoundError(f"nt_msg.db not found in {decrypted_dir}")

        nt_data = Path(nt_data_dir) if nt_data_dir.strip() else None

        job = JobState(
            job_id=uuid.uuid4().hex[:12],
            kind="import",
            status="running",
            stage="Preparing archive build",
            started_at=time.time(),
        )
        with self._lock:
            self._jobs[job.job_id] = job

        def worker() -> None:
            reports = []
            n_groups = len(group_ids)
            try:
                for idx, gid in enumerate(group_ids):
                    arch_dir = self.archives.archives_dir / str(gid)

                    def cb(stage: str, cur: int, total: int, _idx=idx, _gid=gid) -> None:
                        with self._lock:
                            job.stage = f"[{_idx + 1}/{n_groups}] 群 {_gid}: {stage}"
                            job.current = cur
                            job.total = total
                            grp_pct = (cur / total) if total > 0 else 0.0
                            job.percent = ((_idx + grp_pct) / n_groups) * 100.0

                    rep = build_or_merge_archive(
                        decrypted_dir=dec_path,
                        group_id=int(gid),
                        archive_dir=arch_dir,
                        nt_data_dir=nt_data,
                        source_tag=source_tag.strip() or "default",
                        progress_cb=cb,
                    )
                    rep_dict = asdict(rep)
                    rep_dict["archive_dir"] = str(rep.archive_dir)
                    reports.append(rep_dict)
                    with self._lock:
                        job.logs.append(
                            f"Group {gid} ({rep.group_name}): +{rep.inserted_messages:,} msgs, "
                            f"copied={rep.media_copied:,}, deduped={rep.media_deduped:,} ({rep.elapsed_sec:.1f}s)"
                        )

                with self._lock:
                    job.status = "done"
                    job.stage = "Completed"
                    job.percent = 100.0
                    job.finished_at = time.time()
                    job.result = {"reports": reports}
            except Exception as exc:
                with self._lock:
                    job.status = "failed"
                    job.error = str(exc)
                    job.finished_at = time.time()

        threading.Thread(target=worker, daemon=True).start()
        return job.to_dict()
