"""QArchive local FastAPI application (binds to 127.0.0.1 by default)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from qarchive import __version__
from qarchive.config import get_bundle_root
from qarchive.services import (
    ArchiveService,
    AvatarService,
    ImportJobManager,
    MediaService,
    TransferService,
)


# ── Pydantic Request Models ──────────────────────────────────────────────────

class DecryptRequest(BaseModel):
    db_dir: str
    account_label: str = ""
    out_dir: str = ""
    key_map_path: str = ""


class BuildImportRequest(BaseModel):
    decrypted_dir: str
    group_ids: List[int] = Field(min_length=1)
    nt_data_dir: str = ""
    source_tag: str = "default"


class UpdateMemberRequest(BaseModel):
    custom_alias: Optional[str] = None
    custom_tags: Optional[List[str]] = None


class AvatarOverrideRequest(BaseModel):
    enabled: bool


class AvatarBatchPreviewRequest(BaseModel):
    folder: str


class AvatarBatchExecuteRequest(BaseModel):
    folder: str
    conflict_policy: str = "skip"  # skip | overwrite


class AvatarCacheStartRequest(BaseModel):
    refresh_existing_cache: bool = False
    concurrency: int = 6


class CreateCollectionRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    color: str = "#3b82f6"


class CreateBookmarkRequest(BaseModel):
    start_msg_id: int
    end_msg_id: Optional[int] = None
    collection_id: Optional[int] = None
    title: str = ""
    note: str = ""
    tags: List[str] = Field(default_factory=list)


class ExportArchiveRequest(BaseModel):
    include_custom_avatars: bool = True
    include_bookmarks: bool = True


class InspectPackageRequest(BaseModel):
    package_path: str = Field(min_length=1)


class ExecutePackageImportRequest(BaseModel):
    package_path: str = Field(min_length=1)
    target_archive_id: str = ""


class PickPathRequest(BaseModel):
    mode: str = "folder"  # "folder" | "file"
    title: str = ""
    initial_dir: str = ""
    file_filter: str = ""  # e.g. "qarchive" -> *.qarchive.zip;*.zip


_TK_PICKER_SCRIPT = r"""
import json, os, sys
cfg = json.loads(sys.stdin.read())
if os.name == "nt":
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass
import tkinter as tk
from tkinter import filedialog
root = tk.Tk()
root.withdraw()
try:
    root.attributes("-topmost", True)
except Exception:
    pass
root.lift()
root.focus_force()
mode = cfg.get("mode", "folder")
title = cfg.get("title") or ("选择文件夹" if mode == "folder" else "选择文件")
init_dir = cfg.get("initial_dir") or None
if mode == "folder":
    sel = filedialog.askdirectory(parent=root, title=title, initialdir=init_dir)
else:
    flt = (cfg.get("file_filter") or "").strip().lower()
    if flt == "qarchive":
        filetypes = [("QArchive 归档包", "*.qarchive.zip *.zip"), ("所有文件", "*.*")]
    elif flt:
        filetypes = [(flt, flt), ("所有文件", "*.*")]
    else:
        filetypes = [("所有文件", "*.*")]
    sel = filedialog.askopenfilename(parent=root, title=title, initialdir=init_dir, filetypes=filetypes)
root.destroy()
print(json.dumps({"path": sel or ""}, ensure_ascii=False))
"""


def run_tk_picker_from_stdin() -> None:
    """Run native tkinter folder/file dialog reading JSON config from stdin (used by frozen EXE)."""
    raw = sys.stdin.read()
    cfg = json.loads(raw) if raw.strip() else {}
    if os.name == "nt":
        try:
            import ctypes

            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:
            pass
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
    except Exception:
        pass
    root.lift()
    root.focus_force()
    mode = cfg.get("mode", "folder")
    title = cfg.get("title") or ("选择文件夹" if mode == "folder" else "选择文件")
    init_dir = cfg.get("initial_dir") or None
    if mode == "folder":
        sel = filedialog.askdirectory(parent=root, title=title, initialdir=init_dir)
    else:
        flt = (cfg.get("file_filter") or "").strip().lower()
        if flt == "qarchive":
            filetypes = [("QArchive 归档包", "*.qarchive.zip *.zip"), ("所有文件", "*.*")]
        elif flt:
            filetypes = [(flt, flt), ("所有文件", "*.*")]
        else:
            filetypes = [("所有文件", "*.*")]
        sel = filedialog.askopenfilename(
            parent=root, title=title, initialdir=init_dir, filetypes=filetypes
        )
    root.destroy()
    print(json.dumps({"path": sel or ""}, ensure_ascii=False))


def _pick_native_path(
    mode: str,
    title: str = "",
    initial_dir: str = "",
    file_filter: str = "",
) -> str:
    """Open a native OS folder/file picker in a short isolated subprocess."""
    resolved_init = ""
    if initial_dir and initial_dir.strip():
        try:
            p = Path(initial_dir.strip().strip('"').strip("'")).expanduser()
            if p.is_file():
                p = p.parent
            if p.is_dir():
                resolved_init = str(p.resolve())
        except OSError:
            resolved_init = ""

    payload = json.dumps(
        {
            "mode": mode,
            "title": title,
            "initial_dir": resolved_init,
            "file_filter": file_filter,
        },
        ensure_ascii=False,
    )
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    cmd = (
        [sys.executable, "--internal-pick-path"]
        if getattr(sys, "frozen", False)
        else [sys.executable, "-c", _TK_PICKER_SCRIPT]
    )

    try:
        proc = subprocess.run(
            cmd,
            input=payload,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=300,
            creationflags=creationflags,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            data = json.loads(proc.stdout.strip().splitlines()[-1])
            sel = str(data.get("path") or "").strip()
            return str(Path(sel)) if sel else ""
    except Exception:
        pass

    # Windows PowerShell STA fallback if tkinter is unavailable
    if os.name == "nt":
        ps_title = (title or ("选择文件夹" if mode == "folder" else "选择文件")).replace("'", "''")
        ps_init = resolved_init.replace("'", "''")
        if mode == "folder":
            ps_cmd = (
                "Add-Type -AssemblyName System.Windows.Forms; "
                "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                f"$d.Description = '{ps_title}'; "
                + (f"$d.SelectedPath = '{ps_init}'; " if ps_init else "")
                + "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }"
            )
        else:
            flt_str = (
                "QArchive 归档包 (*.qarchive.zip;*.zip)|*.qarchive.zip;*.zip|所有文件 (*.*)|*.*"
                if file_filter.strip().lower() == "qarchive"
                else "所有文件 (*.*)|*.*"
            )
            ps_cmd = (
                "Add-Type -AssemblyName System.Windows.Forms; "
                "$d = New-Object System.Windows.Forms.OpenFileDialog; "
                f"$d.Title = '{ps_title}'; $d.Filter = '{flt_str}'; "
                + (f"$d.InitialDirectory = '{ps_init}'; " if ps_init else "")
                + "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.FileName }"
            )
        try:
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-STA", "-Command", ps_cmd],
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=300,
                creationflags=creationflags,
            )
            if proc.returncode == 0:
                sel = proc.stdout.strip()
                return str(Path(sel)) if sel else ""
        except Exception:
            pass

    raise RuntimeError("无法打开系统文件选择对话框")


def _parse_csv_ints(raw: str) -> List[int]:
    out: List[int] = []
    for part in raw.split(","):
        p = part.strip()
        if p.isdigit():
            out.append(int(p))
    return out


def _parse_csv_strs(raw: str) -> List[str]:
    return [p.strip() for p in raw.split(",") if p.strip()]


def create_app(
    archives_dir: Optional[Path] = None,
    web_dist_dir: Optional[Path] = None,
    exports_dir: Optional[Path] = None,
) -> FastAPI:
    app = FastAPI(title="QArchive Local Server", version=__version__)

    # Allow local Vite dev server & dynamic localhost ports
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    archive_svc = ArchiveService(archives_dir=archives_dir)
    avatar_svc = AvatarService(archive_svc)
    media_svc = MediaService(archive_svc)
    import_mgr = ImportJobManager(archive_svc)
    transfer_svc = TransferService(archive_svc, exports_dir=exports_dir)

    # ── Health & System Utilities ────────────────────────────────────────────

    @app.get("/api/health")
    def health():
        return {"status": "ok", "version": __version__}

    @app.post("/api/system/pick-path")
    def system_pick_path(req: PickPathRequest):
        mode = (req.mode or "").strip().lower()
        if mode not in ("folder", "file"):
            raise HTTPException(status_code=400, detail="mode must be 'folder' or 'file'")
        try:
            selected = _pick_native_path(
                mode=mode,
                title=req.title,
                initial_dir=req.initial_dir,
                file_filter=req.file_filter,
            )
            return {"path": selected, "cancelled": not bool(selected)}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    # ── Universal Import Wizard ──────────────────────────────────────────────

    @app.get("/api/import/discover")
    def import_discover(extra_root: Optional[str] = Query(default=None)):
        extra = [extra_root] if extra_root else None
        return import_mgr.discover_sources(extra)

    @app.post("/api/import/decrypt")
    def import_decrypt(req: DecryptRequest):
        try:
            return import_mgr.start_decrypt_job(
                db_dir=req.db_dir,
                account_label=req.account_label,
                out_dir=req.out_dir,
                key_map_path=req.key_map_path,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/import/groups")
    def import_scan_groups(decrypted_dir: str = Query(...)):
        try:
            return {"groups": import_mgr.scan_groups(decrypted_dir)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/import/build")
    def import_build(req: BuildImportRequest):
        try:
            return import_mgr.start_import_job(
                decrypted_dir=req.decrypted_dir,
                group_ids=req.group_ids,
                nt_data_dir=req.nt_data_dir,
                source_tag=req.source_tag,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/import/jobs")
    def import_list_jobs():
        return {"jobs": import_mgr.list_jobs()}

    @app.get("/api/import/jobs/{job_id}")
    def import_get_job(job_id: str):
        try:
            return import_mgr.get_job(job_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    # ── Archives, Timeline, Context & Multi-Condition Search ─────────────────

    @app.get("/api/archives")
    def list_archives():
        return {"archives": archive_svc.list_archives()}

    @app.delete("/api/archives/{archive_id}")
    def delete_archive(archive_id: str):
        try:
            archive_svc.delete_archive(archive_id)
            return {"deleted": True, "archive_id": archive_id}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"删除归档失败: {exc}")

    @app.get("/api/archives/{archive_id}/timeline")
    def get_timeline(
        archive_id: str,
        before_id: Optional[int] = Query(default=None),
        after_id: Optional[int] = Query(default=None),
        date_day: Optional[str] = Query(default=None),
        limit: int = Query(default=60, ge=1, le=200),
    ):
        try:
            return archive_svc.get_timeline(
                archive_id, before_id=before_id, after_id=after_id, date_day=date_day, limit=limit
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/context")
    def get_context(
        archive_id: str,
        msg_id: Optional[int] = Query(default=None),
        msg_seq: Optional[int] = Query(default=None),
        before: int = Query(default=30, ge=0, le=150),
        after: int = Query(default=30, ge=0, le=150),
    ):
        if msg_id is None and msg_seq is None:
            raise HTTPException(status_code=400, detail="Provide msg_id or msg_seq")
        try:
            return archive_svc.get_context(
                archive_id, msg_id=msg_id, msg_seq=msg_seq, before=before, after=after
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/search")
    def search_messages(
        archive_id: str,
        q: str = Query(default=""),
        regex: bool = Query(default=False),
        sender_uins: str = Query(default=""),
        date_from: str = Query(default=""),
        date_to: str = Query(default=""),
        msg_types: str = Query(default=""),
        media_types: str = Query(default=""),
        only_has_media: bool = Query(default=False),
        sort: str = Query(default="desc"),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=50, ge=1, le=200),
    ):
        try:
            return archive_svc.search_messages(
                archive_id=archive_id,
                q=q,
                regex_mode=regex,
                sender_uins=_parse_csv_ints(sender_uins) if sender_uins else None,
                date_from=date_from,
                date_to=date_to,
                msg_types=_parse_csv_strs(msg_types) if msg_types else None,
                media_types=_parse_csv_strs(media_types) if media_types else None,
                only_has_media=only_has_media,
                sort=sort,
                page=page,
                page_size=page_size,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # ── Members & Three-Layer Non-Conflicting Avatars ────────────────────────

    @app.get("/api/archives/{archive_id}/members")
    def list_members(
        archive_id: str,
        q: str = Query(default=""),
        sort: str = Query(default="msg_count"),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=60, ge=1, le=200),
    ):
        try:
            return archive_svc.list_members(archive_id, q=q, sort=sort, page=page, page_size=page_size)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/members/{uin}")
    def get_member_profile(archive_id: str, uin: int):
        try:
            return archive_svc.get_member_profile(archive_id, uin)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.patch("/api/archives/{archive_id}/members/{uin}")
    def update_member_meta(archive_id: str, uin: int, req: UpdateMemberRequest):
        try:
            return archive_svc.update_member_meta(
                archive_id, uin, custom_alias=req.custom_alias, custom_tags=req.custom_tags
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/avatars/{uin}")
    def get_avatar(archive_id: str, uin: int):
        try:
            fp, inline_bytes, mime = avatar_svc.resolve_avatar_file(archive_id, uin)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        headers = {"Cache-Control": "public, max-age=3600"}
        if fp is not None:
            return FileResponse(fp, media_type=mime, headers=headers)
        return Response(content=inline_bytes or b"", media_type=mime, headers=headers)

    @app.post("/api/archives/{archive_id}/avatars/{uin}")
    async def upload_avatar(archive_id: str, uin: int, file: UploadFile = File(...)):
        raw = await file.read()
        if not raw or len(raw) > 15 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Image must be between 1 byte and 15 MB")
        try:
            return avatar_svc.upload_custom_avatar(archive_id, uin, raw, source="upload")
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid image: {exc}")

    @app.patch("/api/archives/{archive_id}/avatars/{uin}/override")
    def toggle_avatar_override(archive_id: str, uin: int, req: AvatarOverrideRequest):
        try:
            return avatar_svc.set_override_enabled(archive_id, uin, req.enabled)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.delete("/api/archives/{archive_id}/avatars/{uin}/custom")
    def delete_custom_avatar(archive_id: str, uin: int):
        try:
            return avatar_svc.clear_custom_avatar(archive_id, uin)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/archives/{archive_id}/avatars/batch/preview")
    def preview_batch_avatars(archive_id: str, req: AvatarBatchPreviewRequest):
        try:
            return avatar_svc.preview_batch_import(archive_id, req.folder)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/archives/{archive_id}/avatars/batch/execute")
    def execute_batch_avatars(archive_id: str, req: AvatarBatchExecuteRequest):
        try:
            return avatar_svc.execute_batch_import(
                archive_id, req.folder, conflict_policy=req.conflict_policy
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/archives/{archive_id}/avatars/cache/start")
    async def start_avatar_cache(archive_id: str, req: AvatarCacheStartRequest):
        try:
            return avatar_svc.start_offline_cache_job(
                archive_id,
                refresh_existing_cache=req.refresh_existing_cache,
                concurrency=req.concurrency,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/avatars/cache/status")
    def get_avatar_cache_status(archive_id: str):
        return avatar_svc.get_cache_status(archive_id)

    # ── Media Gallery & On-Demand Transcode / Range Streaming ────────────────

    @app.get("/api/archives/{archive_id}/gallery")
    def get_gallery(
        archive_id: str,
        media_type: str = Query(default="image"),
        sender_uin: Optional[int] = Query(default=None),
        month: str = Query(default=""),
        include_missing: bool = Query(default=False),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=60, ge=1, le=200),
    ):
        try:
            return archive_svc.get_media_gallery(
                archive_id,
                media_type=media_type,
                sender_uin=sender_uin,
                month=month,
                include_missing=include_missing,
                page=page,
                page_size=page_size,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/media/{rel_path:path}")
    def serve_media(
        archive_id: str,
        rel_path: str,
        thumb: bool = Query(default=False),
        transcode: str = Query(default=""),
    ):
        try:
            if transcode.lower() == "wav":
                wav_path = media_svc.resolve_voice_wav(archive_id, rel_path)
                return FileResponse(
                    wav_path,
                    media_type="audio/wav",
                    headers={"Cache-Control": "public, max-age=86400"},
                )
            if thumb:
                fp, mime = media_svc.resolve_thumbnail(archive_id, rel_path)
            else:
                fp, mime = media_svc.resolve_media_file(archive_id, rel_path)
            # Starlette FileResponse natively handles HTTP 206 Range requests for video playback!
            return FileResponse(
                fp,
                media_type=mime,
                headers={"Cache-Control": "public, max-age=86400"},
            )
        except FileNotFoundError:
            raise HTTPException(status_code=404, detail="Media not found")

    # ── Analytics & Bookmarks ────────────────────────────────────────────────

    @app.get("/api/archives/{archive_id}/analytics")
    def get_analytics(archive_id: str):
        try:
            return archive_svc.get_analytics(archive_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.get("/api/archives/{archive_id}/collections")
    def list_collections(archive_id: str):
        try:
            return {"collections": archive_svc.list_collections(archive_id)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/archives/{archive_id}/collections")
    def create_collection(archive_id: str, req: CreateCollectionRequest):
        try:
            return archive_svc.create_collection(
                archive_id, name=req.name, description=req.description, color=req.color
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/archives/{archive_id}/bookmarks")
    def list_bookmarks(archive_id: str, collection_id: Optional[int] = Query(default=None)):
        try:
            return {"bookmarks": archive_svc.list_bookmarks(archive_id, collection_id=collection_id)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/archives/{archive_id}/bookmarks")
    def create_bookmark(archive_id: str, req: CreateBookmarkRequest):
        try:
            return archive_svc.create_bookmark(
                archive_id,
                start_msg_id=req.start_msg_id,
                end_msg_id=req.end_msg_id,
                collection_id=req.collection_id,
                title=req.title,
                note=req.note,
                tags=req.tags,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.delete("/api/archives/{archive_id}/bookmarks/{bookmark_id}")
    def delete_bookmark(archive_id: str, bookmark_id: int):
        try:
            deleted = archive_svc.delete_bookmark(archive_id, bookmark_id)
            if not deleted:
                raise HTTPException(status_code=404, detail="Bookmark not found")
            return {"deleted": True}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    # ── Cross-PC Portable Archive Export & Smart-Merge Import ────────────────

    @app.post("/api/archives/{archive_id}/export")
    def export_archive(archive_id: str, req: Optional[ExportArchiveRequest] = None):
        opts = req or ExportArchiveRequest()
        try:
            return transfer_svc.start_export_job(
                archive_id,
                include_custom_avatars=opts.include_custom_avatars,
                include_bookmarks=opts.include_bookmarks,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/transfer/exports")
    def transfer_list_exports():
        return {"exports": transfer_svc.list_exports()}

    @app.get("/api/transfer/exports/{file_name}/download")
    def transfer_download_export(file_name: str):
        try:
            fp = transfer_svc.resolve_export_file(file_name)
            return FileResponse(fp, media_type="application/zip", filename=fp.name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.delete("/api/transfer/exports/{file_name}")
    def transfer_delete_export(file_name: str):
        try:
            return {"deleted": transfer_svc.delete_export_file(file_name)}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/transfer/import/inspect")
    def transfer_inspect_package(req: InspectPackageRequest):
        try:
            return transfer_svc.inspect_package(req.package_path)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/transfer/import/upload-inspect")
    async def transfer_upload_inspect(file: UploadFile = File(...)):
        target = transfer_svc.allocate_incoming_path(file.filename or "package.qarchive.zip")
        written = 0
        try:
            with open(target, "wb") as out:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    written += len(chunk)
            if written == 0:
                raise ValueError("Uploaded file is empty")
            return transfer_svc.inspect_package(str(target))
        except FileNotFoundError as exc:
            target.unlink(missing_ok=True)
            raise HTTPException(status_code=404, detail=str(exc))
        except Exception as exc:
            target.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=str(exc))
        finally:
            await file.close()

    @app.post("/api/transfer/import/execute")
    def transfer_execute_import(req: ExecutePackageImportRequest):
        try:
            return transfer_svc.start_import_package_job(
                req.package_path, target_archive_id=req.target_archive_id
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/transfer/jobs")
    def transfer_list_jobs():
        return {"jobs": transfer_svc.list_jobs()}

    @app.get("/api/transfer/jobs/{job_id}")
    def transfer_get_job(job_id: str):
        try:
            return transfer_svc.get_job(job_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    # ── Static Frontend Hosting (when web/dist is built) ─────────────────────

    dist = web_dist_dir or (get_bundle_root() / "web" / "dist")
    if dist.is_dir() and (dist / "index.html").is_file():
        assets_dir = dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")

        @app.get("/{full_path:path}")
        def spa_fallback(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="API endpoint not found")
            target = (dist / full_path).resolve()
            if full_path and target.is_file() and target.is_relative_to(dist.resolve()):
                return FileResponse(target)
            return FileResponse(dist / "index.html")

    return app
