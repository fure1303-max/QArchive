"""Configuration and zero-hardcoding path discovery for QArchive."""

from __future__ import annotations

import ctypes
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional


def is_frozen() -> bool:
    """Return True when running inside a PyInstaller portable executable."""
    return bool(getattr(sys, "frozen", False))


def get_project_root() -> Path:
    return Path(__file__).resolve().parent.parent


def get_bundle_root() -> Path:
    """Directory holding bundled read-only assets (e.g. web/dist)."""
    meipass = getattr(sys, "_MEIPASS", None)
    if is_frozen() and meipass:
        return Path(meipass).resolve()
    return get_project_root()


def get_app_dir() -> Path:
    """Writable application root (next to QArchive.exe when packaged, repo root in dev)."""
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return get_project_root()


def get_data_dir() -> Path:
    env_dir = os.environ.get("QARCHIVE_DATA_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return get_app_dir() / "data"


def get_archives_dir() -> Path:
    d = get_data_dir() / "archives"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_decrypted_dir() -> Path:
    d = get_data_dir() / "decrypted"
    d.mkdir(parents=True, exist_ok=True)
    return d


@dataclass(frozen=True)
class DetectedAccount:
    qq_number: str
    root_dir: Path
    nt_db_dir: Path
    nt_data_dir: Path | None
    nt_msg_size_bytes: int


_USERDATA_LINE_RE = re.compile(r"^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$")


def parse_qq_userdata_info_ini(ini_path: Path) -> List[Path]:
    """Parse Tencent's UserDataInfo.ini and extract custom UserDataSavePath candidates."""
    if not ini_path.is_file():
        return []
    raw_bytes = ini_path.read_bytes()
    text = ""
    for enc in ("utf-8-sig", "utf-16", "gb18030", "latin-1"):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        return []

    kv: dict[str, str] = {}
    for line in text.splitlines():
        m = _USERDATA_LINE_RE.match(line)
        if m:
            kv[m.group(1).strip().lower()] = m.group(2).strip().strip('"').strip("'")

    save_path = kv.get("userdatasavepath", "")
    if not save_path:
        return []

    expanded = os.path.expandvars(save_path).strip()
    if not expanded:
        return []

    base = Path(expanded).expanduser()
    out: List[Path] = [base]
    if base.name.lower() != "tencent files":
        out.append(base / "Tencent Files")
    return out


def _enumerate_fixed_drives() -> List[str]:
    """Enumerate all mounted DRIVE_FIXED drive letters on Windows."""
    if os.name != "nt":
        return []
    try:
        kernel32 = ctypes.windll.kernel32
        mask = int(kernel32.GetLogicalDrives())
        drives: List[str] = []
        for idx in range(26):
            if mask & (1 << idx):
                letter = chr(ord("A") + idx)
                drive_type = int(kernel32.GetDriveTypeW(f"{letter}:\\"))
                if drive_type == 3:  # DRIVE_FIXED
                    drives.append(letter)
        if drives:
            return drives
    except Exception:
        pass
    return ["C", "D", "E", "F"]


def discover_tencent_files_roots(extra_roots: List[Path] | None = None) -> List[Path]:
    """Auto-discover candidate 'Tencent Files' directories across drives, registry & QQ INI."""
    candidates: List[Path] = []
    if extra_roots:
        candidates.extend(extra_roots)

    if os.name == "nt":
        # 1. Tencent's official UserDataInfo.ini (highest priority after explicit extra_roots)
        ini_candidates = [
            Path(os.path.expandvars("%PUBLIC%")) / "Documents" / "Tencent" / "QQ" / "UserDataInfo.ini",
            Path(r"C:\Users\Public\Documents\Tencent\QQ\UserDataInfo.ini"),
            Path(os.path.expandvars("%APPDATA%")) / "Tencent" / "QQ" / "UserDataInfo.ini",
        ]
        seen_inis: set[Path] = set()
        for ini_p in ini_candidates:
            try:
                rp = ini_p.expanduser().resolve()
            except OSError:
                continue
            if rp not in seen_inis:
                seen_inis.add(rp)
                candidates.extend(parse_qq_userdata_info_ini(rp))

        # 2. Windows Registry Personal Documents folder (User Shell Folders + Shell Folders)
        try:
            import winreg

            for subkey in (
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders",
            ):
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, subkey) as k:
                        personal, _ = winreg.QueryValueEx(k, "Personal")
                        if personal:
                            expanded = os.path.expandvars(str(personal))
                            candidates.append(Path(expanded) / "Tencent Files")
                except OSError:
                    pass
        except ImportError:
            pass

        # 3. User profile Documents + all mounted fixed drives
        user_profile = Path(os.path.expandvars("%USERPROFILE%"))
        candidates.append(user_profile / "Documents" / "Tencent Files")
        for drive in _enumerate_fixed_drives():
            candidates.append(Path(f"{drive}:/Tencent Files"))
            candidates.append(Path(f"{drive}:/Documents/Tencent Files"))
            candidates.append(Path(f"{drive}:/QQ/Tencent Files"))

    seen: set[Path] = set()
    existing: List[Path] = []
    for p in candidates:
        try:
            resolved = p.expanduser().resolve()
        except OSError:
            continue
        if resolved not in seen and resolved.is_dir():
            seen.add(resolved)
            existing.append(resolved)
    return existing


def _infer_qq_and_root(nt_db_dir: Path) -> tuple[str, Path, Optional[Path]]:
    """Infer (qq_number, root_dir, nt_data_dir) from an nt_db directory path."""
    parent = nt_db_dir.parent
    nt_data = parent / "nt_data"
    nt_data_dir: Optional[Path] = nt_data if nt_data.is_dir() else None

    if nt_db_dir.name.lower() == "nt_db" and parent.name.lower() == "nt_qq":
        root_dir = parent.parent
    elif nt_db_dir.name.lower() == "nt_db":
        root_dir = parent
    else:
        root_dir = nt_db_dir

    # Prefer a numeric ancestor folder name as qq_number
    qq_number = ""
    for anc in (root_dir, parent, nt_db_dir):
        if anc.name.isdigit():
            qq_number = anc.name
            root_dir = anc
            break
    if not qq_number:
        qq_number = root_dir.name or "account"
    return qq_number, root_dir, nt_data_dir


def _collect_accounts_from_dir(
    candidate: Path,
    seen_db_dirs: set[Path],
    accounts: List[DetectedAccount],
) -> None:
    """Beginner-proof inspection supporting Tencent Files, <qq>, nt_qq, or nt_db directly."""
    try:
        cand = candidate.expanduser().resolve()
    except OSError:
        return
    if not cand.is_dir():
        return

    def _add_nt_db(nt_db: Path) -> None:
        nt_msg = nt_db / "nt_msg.db"
        if not nt_msg.is_file():
            return
        nt_db_res = nt_db.resolve()
        if nt_db_res in seen_db_dirs:
            return
        seen_db_dirs.add(nt_db_res)
        qq_num, root_dir, nt_data_dir = _infer_qq_and_root(nt_db_res)
        accounts.append(
            DetectedAccount(
                qq_number=qq_num,
                root_dir=root_dir,
                nt_db_dir=nt_db_res,
                nt_data_dir=nt_data_dir,
                nt_msg_size_bytes=nt_msg.stat().st_size,
            )
        )

    # Case 1: candidate IS nt_db (contains nt_msg.db directly)
    if (cand / "nt_msg.db").is_file():
        _add_nt_db(cand)
        return

    # Case 2: candidate IS nt_qq (contains nt_db/nt_msg.db)
    if (cand / "nt_db" / "nt_msg.db").is_file():
        _add_nt_db(cand / "nt_db")
        return

    # Case 3: candidate IS <qq> account dir (contains nt_qq/nt_db/nt_msg.db)
    if (cand / "nt_qq" / "nt_db" / "nt_msg.db").is_file():
        _add_nt_db(cand / "nt_qq" / "nt_db")
        return

    # Case 4: candidate IS Tencent Files (or parent dir containing <qq> folders)
    try:
        children = sorted(cand.iterdir())
    except OSError:
        return
    for child in children:
        if not child.is_dir():
            continue
        nt_db = child / "nt_qq" / "nt_db"
        if (nt_db / "nt_msg.db").is_file():
            _add_nt_db(nt_db)


def discover_ntqq_accounts(extra_roots: List[Path] | None = None) -> List[DetectedAccount]:
    """Scan discovered Tencent Files directories and explicit extra_roots for NTQQ accounts."""
    accounts: List[DetectedAccount] = []
    seen_db_dirs: set[Path] = set()
    for root in discover_tencent_files_roots(extra_roots):
        _collect_accounts_from_dir(root, seen_db_dirs, accounts)
    return accounts
