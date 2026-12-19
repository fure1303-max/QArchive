"""Safe local media serving, on-demand SILK v3 -> WAV voice transcoding, and thumbnail cache."""

from __future__ import annotations

import hashlib
import mimetypes
from pathlib import Path
from typing import Tuple

import pysilk
from PIL import Image

from .archive_service import ArchiveService


class MediaService:
    def __init__(self, archive_service: ArchiveService) -> None:
        self.archives = archive_service

    def resolve_media_file(self, archive_id: str, rel_path: str) -> Tuple[Path, str]:
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        media_root = (arch_dir / "media").resolve()

        clean = rel_path.lstrip("/").replace("\\", "/")
        if clean.startswith("media/"):
            candidate = (arch_dir / clean).resolve()
        else:
            candidate = (media_root / clean).resolve()

        if not candidate.is_relative_to(media_root) or not candidate.is_file():
            raise FileNotFoundError(f"Media file not found: {rel_path}")

        mime, _ = mimetypes.guess_type(str(candidate))
        return candidate, mime or "application/octet-stream"

    def resolve_voice_wav(self, archive_id: str, rel_path: str) -> Path:
        """Decode SILK v3 (.amr) voice message to cached WAV on demand."""
        src, _ = self.resolve_media_file(archive_id, rel_path)
        arch_dir = self.archives.resolve_archive_dir(archive_id)
        cache_dir = arch_dir / "cache" / "audio"
        cache_dir.mkdir(parents=True, exist_ok=True)

        key = hashlib.md5(str(src.relative_to(arch_dir)).encode("utf-8")).hexdigest()
        wav_path = cache_dir / f"{key}.wav"
        if wav_path.is_file() and wav_path.stat().st_size > 44:
            return wav_path

        raw = src.read_bytes()
        if b"#!SILK_V3" in raw[:16]:
            wav_bytes = pysilk.decode(raw, to_wav=True, sample_rate=24000)
            tmp_path = cache_dir / f"{key}.wav.tmp"
            tmp_path.write_bytes(wav_bytes)
            tmp_path.replace(wav_path)
            return wav_path

        # If already a standard audio file (mp3/wav/ogg), return directly
        return src

    def resolve_thumbnail(self, archive_id: str, rel_path: str, max_dim: int = 360) -> Tuple[Path, str]:
        """Return a cached lightweight WebP thumbnail for large static images (passes GIFs through)."""
        src, mime = self.resolve_media_file(archive_id, rel_path)
        if src.suffix.lower() == ".gif" or not mime.startswith("image/"):
            return src, mime

        # Tiny files don't need thumbnailing
        if src.stat().st_size < 45 * 1024:
            return src, mime

        arch_dir = self.archives.resolve_archive_dir(archive_id)
        thumb_dir = arch_dir / "cache" / "thumbs"
        thumb_dir.mkdir(parents=True, exist_ok=True)
        key = hashlib.md5(f"{src.relative_to(arch_dir)}:{max_dim}".encode("utf-8")).hexdigest()
        thumb_path = thumb_dir / f"{key}.webp"
        if thumb_path.is_file():
            return thumb_path, "image/webp"

        try:
            with Image.open(src) as img:
                # Preserve animated webp/apng
                if getattr(img, "is_animated", False):
                    return src, mime
                img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                tmp = thumb_dir / f"{key}.webp.tmp"
                img.save(tmp, format="WEBP", quality=82)
                tmp.replace(thumb_path)
            return thumb_path, "image/webp"
        except Exception:
            return src, mime
