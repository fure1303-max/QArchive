"""Fast NTQQ nt_data media indexer and Option-A MD5 content-addressed collector."""

from __future__ import annotations

import hashlib
import os
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional, Tuple

from .ntqq_message import MediaRef

_TYPE_DIR_MAP = {
    "image": "pic",
    "emoji": "emoji",
    "voice": "ptt",
    "video": "video",
    "file": "file",
}


@dataclass
class ResolvedMedia:
    rel_path: str = ""
    thumb_rel_path: str = ""
    file_size: int = 0
    is_missing: bool = True
    copied: bool = False


def _detect_ext_from_header(path: Path, fallback_ext: str) -> str:
    ext = path.suffix.lower()
    if ext and len(ext) <= 6:
        return ext
    try:
        with open(path, "rb") as f:
            hdr = f.read(16)
    except OSError:
        return fallback_ext
    if hdr.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if hdr.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if hdr.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    if hdr[:4] == b"RIFF" and hdr[8:12] == b"WEBP":
        return ".webp"
    if hdr[4:8] == b"ftyp":
        return ".mp4"
    if b"#!SILK_V3" in hdr:
        return ".amr"
    return fallback_ext


class NtDataIndex:
    """In-memory index over an NTQQ nt_data directory for O(1) media resolution."""

    def __init__(self, nt_data_dir: Optional[Path]) -> None:
        self.nt_data_dir = nt_data_dir
        self.ori_by_md5: Dict[str, Path] = {}
        self.thumb_by_md5: Dict[str, Path] = {}
        self.by_filename: Dict[str, Path] = {}
        self.marketface: Dict[Tuple[int, str], Path] = {}
        self.user_avatars: Dict[str, Path] = {}
        self.total_files = 0
        if nt_data_dir and nt_data_dir.is_dir():
            self._build(nt_data_dir)

    def _build(self, root_dir: Path) -> None:
        target_subdirs = ("Pic", "Emoji", "Video", "Ptt", "File", "avatar")
        for sub in target_subdirs:
            base = root_dir / sub
            if not base.is_dir():
                continue
            for dirpath, _, filenames in os.walk(base):
                dp = Path(dirpath)
                dp_lower = dirpath.lower()
                is_thumb = "\\thumb" in dp_lower or "/thumb" in dp_lower
                is_marketface = "marketface" in dp_lower
                is_avatar_user = sub == "avatar" and ("\\user" in dp_lower or "/user" in dp_lower)

                pkg_id = 0
                if is_marketface and dp.name.isdigit():
                    pkg_id = int(dp.name)

                for fn in filenames:
                    self.total_files += 1
                    fp = dp / fn
                    fn_lower = fn.lower()

                    if is_avatar_user:
                        stem = fn_lower.rsplit(".", 1)[0]
                        if stem:
                            self.user_avatars.setdefault(stem, fp)
                        continue

                    if is_marketface and pkg_id:
                        eid = fn_lower.split("_")[0].rsplit(".", 1)[0]
                        if eid:
                            key = (pkg_id, eid)
                            # Prefer _aio.png / image with extension over extensionless blob
                            if key not in self.marketface or fn_lower.endswith(("_aio.png", ".gif", ".png", ".webp")):
                                self.marketface[key] = fp
                        continue

                    self.by_filename.setdefault(fn_lower, fp)
                    stem = fn_lower.rsplit(".", 1)[0].split("_")[0]
                    if len(stem) == 32:
                        if is_thumb:
                            self.thumb_by_md5.setdefault(stem, fp)
                        else:
                            self.ori_by_md5.setdefault(stem, fp)

    def locate(self, ref: MediaRef) -> Tuple[Optional[Path], Optional[Path]]:
        ori: Optional[Path] = None
        thumb: Optional[Path] = None

        # 1. Marketface exact match
        if ref.package_id and ref.emoji_id:
            ori = self.marketface.get((ref.package_id, ref.emoji_id.lower()))
            if ori:
                return ori, None

        # 2. Direct path from DB (if on same machine & still exists)
        if ref.raw_path:
            p = Path(ref.raw_path)
            if p.is_file():
                ori = p
        if ref.thumb_path:
            tp = Path(ref.thumb_path)
            if tp.is_file():
                thumb = tp

        # 3. MD5 index lookup (works across machines even when raw_path drive/user differs!)
        md5 = ref.md5.lower()
        if md5:
            if ori is None:
                ori = self.ori_by_md5.get(md5)
            if thumb is None:
                thumb = self.thumb_by_md5.get(md5)

        # 4. Exact filename fallback
        if ori is None and ref.file_name:
            ori = self.by_filename.get(ref.file_name.lower())
        if thumb is None and ref.thumb_name:
            thumb = self.by_filename.get(ref.thumb_name.lower())

        # If only thumb exists, still surface it cleanly
        if ori is None and thumb is not None:
            ori = thumb
            thumb = None

        return ori, thumb


class MediaCollector:
    """Copies referenced media into self-contained archive/media/ with MD5 dedup."""

    def __init__(self, archive_dir: Path, nt_index: NtDataIndex) -> None:
        self.archive_dir = archive_dir
        self.media_dir = archive_dir / "media"
        self.nt_index = nt_index
        self._copied_cache: Dict[str, Tuple[str, int]] = {}
        self.stats_copied = 0
        self.stats_deduped = 0
        self.stats_missing = 0

    def _copy_dedup(self, src: Path, bucket: str, md5_hint: str, fallback_ext: str) -> Tuple[str, int, bool]:
        cache_key = f"{bucket}:{src}"
        if cache_key in self._copied_cache:
            rel, sz = self._copied_cache[cache_key]
            self.stats_deduped += 1
            return rel, sz, False

        key_hash = md5_hint.lower() if len(md5_hint) >= 16 else hashlib.md5(str(src).encode("utf-8")).hexdigest()
        ext = _detect_ext_from_header(src, fallback_ext)
        sub_dir = self.media_dir / bucket / key_hash[:2]
        dst = sub_dir / f"{key_hash}{ext}"
        rel_posix = f"media/{bucket}/{key_hash[:2]}/{key_hash}{ext}"

        copied = False
        if not dst.exists():
            sub_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied = True
            self.stats_copied += 1
        else:
            self.stats_deduped += 1

        size = dst.stat().st_size
        self._copied_cache[cache_key] = (rel_posix, size)
        return rel_posix, size, copied

    def collect(self, ref: MediaRef) -> ResolvedMedia:
        ori, thumb = self.nt_index.locate(ref)
        if ori is None and thumb is None:
            self.stats_missing += 1
            return ResolvedMedia(is_missing=True)

        bucket = _TYPE_DIR_MAP.get(ref.media_type, "other")
        fallback_ext = {
            "image": ".png",
            "emoji": ".png",
            "voice": ".amr",
            "video": ".mp4",
            "file": ".bin",
        }.get(ref.media_type, ".bin")

        rel_path = ""
        thumb_rel_path = ""
        file_size = ref.file_size
        copied_any = False

        if ori is not None:
            rel_path, sz, c1 = self._copy_dedup(ori, bucket, ref.md5 or ref.emoji_id, fallback_ext)
            file_size = sz
            copied_any = copied_any or c1
        if thumb is not None and thumb != ori:
            thumb_rel_path, _, c2 = self._copy_dedup(thumb, f"{bucket}_thumb", ref.md5 or ref.emoji_id, ".png")
            copied_any = copied_any or c2

        return ResolvedMedia(
            rel_path=rel_path,
            thumb_rel_path=thumb_rel_path,
            file_size=file_size,
            is_missing=False,
            copied=copied_any,
        )
