"""Non-conflicting 3-layer avatar service:
  Layer 1: avatars/custom/<uin>.webp   (single upload or batch folder import - highest priority)
  Layer 2: avatars/cached/<uin>.jpg    (local nt_data or one-click qlogo offline cache)
  Layer 3: deterministic SVG initials  (zero external requests, pure offline fallback)
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from PIL import Image

from .archive_service import ArchiveService

_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
_PALETTE = [
    "#3b82f6", "#8b5cf6", "#ec4899", "#f97316",
    "#10b981", "#06b6d4", "#6366f1", "#ef4444",
    "#14b8a6", "#f59e0b", "#84cc16", "#a855f7",
]


@dataclass
class BatchCacheState:
    running: bool = False
    total: int = 0
    done: int = 0
    fetched: int = 0
    skipped_cached: int = 0
    failed: int = 0
    finished_at: float = 0.0
    error: str = ""


def _convert_to_square_webp(raw_bytes: bytes, size: int = 256) -> bytes:
    with Image.open(io.BytesIO(raw_bytes)) as img:
        img = img.convert("RGBA")
        w, h = img.size
        side = min(w, h)
        left = (w - side) // 2
        top = (h - side) // 2
        img = img.crop((left, top, left + side, top + side))
        if side > size:
            img = img.resize((size, size), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        img.save(out, format="WEBP", quality=88)
        return out.getvalue()


def render_fallback_svg(uin: int, name: str = "") -> bytes:
    label = (name.strip()[:1] if name and name.strip() else str(uin)[-2:]) or "?"
    idx = int(hashlib.md5(str(uin).encode("utf-8")).hexdigest()[:8], 16) % len(_PALETTE)
    bg = _PALETTE[idx]
    safe_label = (
        label.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    )
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">'
        f'<rect width="128" height="128" rx="64" fill="{bg}"/>'
        f'<text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" '
        f'fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" '
        f'font-size="52" font-weight="600">{safe_label}</text></svg>'
    )
    return svg.encode("utf-8")


class AvatarService:
    """Manages physically isolated custom vs cached avatars with strict anti-conflict rules."""

    def __init__(self, archive_service: ArchiveService) -> None:
        self.archives = archive_service
        self._cache_tasks: Dict[str, BatchCacheState] = {}

    def resolve_avatar_file(
        self, archive_id: str, uin: int
    ) -> Tuple[Optional[Path], Optional[bytes], str]:
        """Return (file_path, inline_bytes, media_type) following strict L1 > L2 > L3 priority."""
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        with self.archives.connect(archive_id, readonly=True) as conn:
            row = conn.execute(
                """
                SELECT latest_card, latest_nick, custom_alias,
                       custom_avatar_path, cached_avatar_path, avatar_override_enabled
                FROM members WHERE uin = ?
                """,
                (uin,),
            ).fetchone()

        if row is not None:
            # Layer 1: custom avatar (upload or batch import) — highest priority
            if row["avatar_override_enabled"] and row["custom_avatar_path"]:
                p = (arch_dir / row["custom_avatar_path"]).resolve()
                if p.is_file() and str(p).startswith(str(arch_dir)):
                    return p, None, "image/webp"

            # Layer 2: offline cached avatar
            if row["cached_avatar_path"]:
                p = (arch_dir / row["cached_avatar_path"]).resolve()
                if p.is_file() and str(p).startswith(str(arch_dir)):
                    ext = p.suffix.lower()
                    mime = {
                        ".png": "image/png",
                        ".webp": "image/webp",
                        ".gif": "image/gif",
                    }.get(ext, "image/jpeg")
                    return p, None, mime

            name = row["custom_alias"] or row["latest_card"] or row["latest_nick"] or ""
        else:
            name = ""

        # Layer 3: deterministic SVG fallback
        return None, render_fallback_svg(uin, name), "image/svg+xml"

    def upload_custom_avatar(
        self,
        archive_id: str,
        uin: int,
        image_bytes: bytes,
        source: str = "upload",
    ) -> Dict[str, Any]:
        """Save custom avatar exclusively into avatars/custom/ (never touches avatars/cached/)."""
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        webp_data = _convert_to_square_webp(image_bytes)

        custom_dir = arch_dir / "avatars" / "custom"
        custom_dir.mkdir(parents=True, exist_ok=True)
        dst = custom_dir / f"{uin}.webp"
        dst.write_bytes(webp_data)

        rel_path = f"avatars/custom/{uin}.webp"
        now = int(time.time())
        with self.archives.connect(archive_id, readonly=False) as conn:
            cur = conn.execute(
                """
                UPDATE members
                SET custom_avatar_path = ?,
                    custom_avatar_source = ?,
                    custom_avatar_updated_at = ?,
                    avatar_override_enabled = 1
                WHERE uin = ?
                """,
                (rel_path, source, now, uin),
            )
            if cur.rowcount == 0:
                raise FileNotFoundError(f"Member {uin} not found in archive")
            conn.commit()

        return {
            "uin": uin,
            "custom_avatar_path": rel_path,
            "source": source,
            "avatar_url": f"/api/archives/{archive_id}/avatars/{uin}?v={now}",
        }

    def set_override_enabled(self, archive_id: str, uin: int, enabled: bool) -> Dict[str, Any]:
        """Toggle custom avatar on/off to seamlessly fall back to cached layer without re-fetching."""
        with self.archives.connect(archive_id, readonly=False) as conn:
            cur = conn.execute(
                "UPDATE members SET avatar_override_enabled = ? WHERE uin = ?",
                (1 if enabled else 0, uin),
            )
            if cur.rowcount == 0:
                raise FileNotFoundError(f"Member {uin} not found")
            conn.commit()
        return self.archives.get_member_profile(archive_id, uin)

    def clear_custom_avatar(self, archive_id: str, uin: int) -> Dict[str, Any]:
        """Remove custom avatar file & metadata; cached layer stays intact."""
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        with self.archives.connect(archive_id, readonly=False) as conn:
            row = conn.execute(
                "SELECT custom_avatar_path FROM members WHERE uin = ?", (uin,)
            ).fetchone()
            if not row:
                raise FileNotFoundError(f"Member {uin} not found")
            if row["custom_avatar_path"]:
                p = (arch_dir / row["custom_avatar_path"]).resolve()
                if p.is_file() and str(p).startswith(str(arch_dir)):
                    p.unlink(missing_ok=True)
            conn.execute(
                """
                UPDATE members
                SET custom_avatar_path = '', custom_avatar_source = '', custom_avatar_updated_at = 0
                WHERE uin = ?
                """,
                (uin,),
            )
            conn.commit()
        return self.archives.get_member_profile(archive_id, uin)

    # ── Batch Folder Import (Two-step: Preview + Conflict-Safe Execute) ──────

    def _scan_batch_folder(
        self, archive_id: str, folder_path: Path
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[str]]:
        if not folder_path.is_dir():
            raise FileNotFoundError(f"Folder not found: {folder_path}")

        with self.archives.connect(archive_id, readonly=True) as conn:
            rows = conn.execute(
                "SELECT uin, uid, latest_card, latest_nick, custom_alias, custom_avatar_path, custom_avatar_source FROM members"
            ).fetchall()

        by_uin: Dict[str, sqlite3.Row] = {str(r["uin"]): r for r in rows}
        by_uid: Dict[str, sqlite3.Row] = {r["uid"].lower(): r for r in rows if r["uid"]}

        matched_new: List[Dict[str, Any]] = []
        matched_conflict: List[Dict[str, Any]] = []
        unmatched: List[str] = []

        for fp in sorted(folder_path.iterdir()):
            if not fp.is_file() or fp.suffix.lower() not in _IMAGE_EXTS:
                continue
            stem = fp.stem.strip()
            member = by_uin.get(stem) or by_uid.get(stem.lower())
            if member is None:
                unmatched.append(fp.name)
                continue
            item = {
                "file_name": fp.name,
                "file_path": str(fp),
                "uin": int(member["uin"]),
                "display_name": member["custom_alias"] or member["latest_card"] or member["latest_nick"] or str(member["uin"]),
                "existing_custom_source": member["custom_avatar_source"],
            }
            if member["custom_avatar_path"]:
                matched_conflict.append(item)
            else:
                matched_new.append(item)

        return matched_new, matched_conflict, unmatched

    def preview_batch_import(self, archive_id: str, folder: str) -> Dict[str, Any]:
        new_items, conflict_items, unmatched = self._scan_batch_folder(archive_id, Path(folder))
        return {
            "folder": folder,
            "matched_new_count": len(new_items),
            "matched_conflict_count": len(conflict_items),
            "unmatched_count": len(unmatched),
            "matched_new": new_items[:100],
            "matched_conflicts": conflict_items[:100],
            "unmatched_files": unmatched[:100],
        }

    def execute_batch_import(
        self, archive_id: str, folder: str, conflict_policy: str = "skip"
    ) -> Dict[str, Any]:
        """Execute batch folder import into avatars/custom/ respecting conflict_policy ('skip' | 'overwrite')."""
        if conflict_policy not in ("skip", "overwrite"):
            raise ValueError("conflict_policy must be 'skip' or 'overwrite'")

        new_items, conflict_items, unmatched = self._scan_batch_folder(archive_id, Path(folder))
        targets = list(new_items)
        skipped_conflicts = 0
        if conflict_policy == "overwrite":
            targets.extend(conflict_items)
        else:
            skipped_conflicts = len(conflict_items)

        imported = 0
        failed: List[Dict[str, str]] = []
        for item in targets:
            try:
                raw = Path(item["file_path"]).read_bytes()
                self.upload_custom_avatar(archive_id, item["uin"], raw, source="batch")
                imported += 1
            except Exception as exc:
                failed.append({"file_name": item["file_name"], "error": str(exc)})

        return {
            "imported": imported,
            "skipped_conflicts": skipped_conflicts,
            "unmatched_count": len(unmatched),
            "failed_count": len(failed),
            "failed": failed[:20],
        }

    # ── One-Click Offline QQ Avatar Cache (Strictly Never Touches Custom) ────

    def get_cache_status(self, archive_id: str) -> Dict[str, Any]:
        st = self._cache_tasks.get(archive_id)
        if not st:
            return {"running": False, "total": 0, "done": 0, "fetched": 0, "skipped_cached": 0, "failed": 0}
        return {
            "running": st.running,
            "total": st.total,
            "done": st.done,
            "fetched": st.fetched,
            "skipped_cached": st.skipped_cached,
            "failed": st.failed,
            "error": st.error,
        }

    def start_offline_cache_job(
        self, archive_id: str, refresh_existing_cache: bool = False, concurrency: int = 6
    ) -> Dict[str, Any]:
        """Start background task to cache QQ public avatars into avatars/cached/ ONLY.

        Strictly never modifies avatars/custom/ or custom_avatar_* columns.
        """
        existing = self._cache_tasks.get(archive_id)
        if existing and existing.running:
            return self.get_cache_status(archive_id)

        arch_dir = self.archives.resolve_archive_dir(archive_id)
        state = BatchCacheState(running=True)
        self._cache_tasks[archive_id] = state

        asyncio.create_task(
            self._run_cache_job(archive_id, arch_dir, state, refresh_existing_cache, concurrency)
        )
        return self.get_cache_status(archive_id)

    async def _run_cache_job(
        self,
        archive_id: str,
        arch_dir: Path,
        state: BatchCacheState,
        refresh_existing_cache: bool,
        concurrency: int,
    ) -> None:
        try:
            with self.archives.connect(archive_id, readonly=True) as conn:
                rows = conn.execute(
                    "SELECT uin, cached_avatar_path FROM members ORDER BY msg_count DESC"
                ).fetchall()

            cached_dir = arch_dir / "avatars" / "cached"
            cached_dir.mkdir(parents=True, exist_ok=True)
            state.total = len(rows)

            todo_uins: List[int] = []
            for r in rows:
                uin = int(r["uin"])
                has_file = bool(r["cached_avatar_path"]) and (arch_dir / r["cached_avatar_path"]).is_file()
                if has_file and not refresh_existing_cache:
                    state.skipped_cached += 1
                    state.done += 1
                else:
                    todo_uins.append(uin)

            sem = asyncio.Semaphore(max(1, min(concurrency, 10)))
            updates: List[Tuple[str, str, int, int]] = []

            async with httpx.AsyncClient(
                timeout=10.0,
                follow_redirects=True,
                headers={"User-Agent": "Mozilla/5.0"},
            ) as client:

                async def fetch_one(uin: int) -> None:
                    async with sem:
                        url = f"https://q1.qlogo.cn/g?b=qq&nk={uin}&s=100"
                        try:
                            resp = await client.get(url)
                            if resp.status_code == 200 and len(resp.content) > 200:
                                dst = cached_dir / f"{uin}.jpg"
                                dst.write_bytes(resp.content)
                                updates.append((f"avatars/cached/{uin}.jpg", "qlogo", int(time.time()), uin))
                                state.fetched += 1
                            else:
                                state.failed += 1
                        except Exception:
                            state.failed += 1
                        finally:
                            state.done += 1
                            await asyncio.sleep(0.05)  # gentle rate limit

                # Process in chunks to periodically flush DB updates
                chunk_size = 40
                for i in range(0, len(todo_uins), chunk_size):
                    chunk = todo_uins[i : i + chunk_size]
                    await asyncio.gather(*(fetch_one(u) for u in chunk))
                    if updates:
                        batch = updates[:]
                        updates.clear()
                        with self.archives.connect(archive_id, readonly=False) as conn:
                            conn.executemany(
                                """
                                UPDATE members
                                SET cached_avatar_path = ?, cached_avatar_source = ?, cached_avatar_updated_at = ?
                                WHERE uin = ?
                                """,
                                batch,
                            )
                            conn.commit()
        except Exception as exc:
            state.error = str(exc)
        finally:
            state.running = False
            state.finished_at = time.time()
