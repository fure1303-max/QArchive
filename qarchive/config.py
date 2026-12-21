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
_BARE_DRIVE_RE = re.compile(r"^[A-Za-z]:$")

_SKIP_SCAN_DIR_NAMES = frozenset(
    {
        "$recycle.bin",
        "system volume information",
        "windows",
        "program files",
        "program files (x86)",
        "programdata",
        "perflogs",
        "recovery",
        "msocache",
        "config.msi",
        "boot",
        "efi",
        "windowsapps",
        "wpSystem".lower(),
        "node_modules",
        ".git",
        ".venv",
        "venv",
        "__pycache__",
        "appdata",
    }
)


def normalize_user_path(raw: str | Path) -> Path:
    """Normalize a user/INI path, fixing Windows bare drive letters like 'D:' -> 'D:\\'."""
    text = str(raw).strip().strip('"').strip("'")
    if not text:
        return Path("")
    text = os.path.expandvars(text).strip()
    if os.name == "nt" and _BARE_DRIVE_RE.match(text):
        text = text + "\\"
    return Path(text).expanduser()


def _safe_is_dir(p: Path) -> bool:
    try:
        return p.is_dir()
    except OSError:
        return False


def _safe_is_file(p: Path) -> bool:
    try:
        return p.is_file()
    except OSError:
        return False


def _safe_iterdir(p: Path) -> List[Path]:
    try:
        return sorted(p.iterdir())
    except OSError:
        return []


def parse_qq_userdata_info_ini(ini_path: Path) -> List[Path]:
    """Parse Tencent's UserDataInfo.ini and extract custom UserDataSavePath candidates."""
    if not _safe_is_file(ini_path):
        return []
    try:
        raw_bytes = ini_path.read_bytes()
    except OSError:
        return []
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

    out: List[Path] = []
    seen: set[str] = set()
    for key in ("userdatasavepath", "oldverdatapath"):
        save_path = kv.get(key, "")
        if not save_path:
            continue
        base = normalize_user_path(save_path)
        if not str(base):
            continue
        for cand in (
            [base]
            if base.name.lower() == "tencent files"
            else [base, base / "Tencent Files"]
        ):
            norm_k = str(cand).lower()
            if norm_k not in seen:
                seen.add(norm_k)
                out.append(cand)
    return out


def _discover_running_qq_dirs() -> List[Path]:
    """Locate install directories of any currently running QQ.exe processes (read-only)."""
    if os.name != "nt":
        return []
    try:
        import ctypes.wintypes as wt
        from ctypes import byref, create_unicode_buffer, sizeof, windll

        TH32CS_SNAPPROCESS = 0x00000002
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

        class PE32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wt.DWORD),
                ("cntUsage", wt.DWORD),
                ("th32ProcessID", wt.DWORD),
                ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
                ("th32ModuleID", wt.DWORD),
                ("cntThreads", wt.DWORD),
                ("th32ParentProcessID", wt.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wt.DWORD),
                ("szExeFile", wt.WCHAR * 260),
            ]

        snap = windll.kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap in (ctypes.c_void_p(-1).value, -1, 0):
            return []

        dirs: List[Path] = []
        seen: set[Path] = set()
        try:
            pe = PE32W()
            pe.dwSize = sizeof(PE32W)
            if windll.kernel32.Process32FirstW(snap, byref(pe)):
                while True:
                    if pe.szExeFile.lower() == "qq.exe":
                        hproc = windll.kernel32.OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION, False, pe.th32ProcessID
                        )
                        if hproc:
                            try:
                                buf = create_unicode_buffer(1024)
                                sz = wt.DWORD(len(buf))
                                if windll.kernel32.QueryFullProcessImageNameW(
                                    hproc, 0, buf, byref(sz)
                                ):
                                    exe_dir = Path(buf.value).parent
                                    try:
                                        res = exe_dir.resolve()
                                    except OSError:
                                        res = exe_dir
                                    if res not in seen and _safe_is_dir(res):
                                        seen.add(res)
                                        dirs.append(res)
                            finally:
                                windll.kernel32.CloseHandle(hproc)
                    if not windll.kernel32.Process32NextW(snap, byref(pe)):
                        break
        finally:
            windll.kernel32.CloseHandle(snap)
        return dirs
    except Exception:
        return []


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
    """Auto-discover candidate NTQQ data roots across drives, registry, running QQ & INI."""
    candidates: List[Path] = []
    if extra_roots:
        for r in extra_roots:
            nr = normalize_user_path(r)
            if str(nr):
                candidates.append(nr)

    if os.name == "nt":
        qq_proc_dirs = _discover_running_qq_dirs()

        # 1. Tencent's official UserDataInfo.ini (highest priority after explicit extra_roots)
        ini_candidates = [
            Path(os.path.expandvars("%PUBLIC%")) / "Documents" / "Tencent" / "QQ" / "UserDataInfo.ini",
            Path(r"C:\Users\Public\Documents\Tencent\QQ\UserDataInfo.ini"),
            Path(os.path.expandvars("%APPDATA%")) / "Tencent" / "QQ" / "UserDataInfo.ini",
            Path(os.path.expandvars("%APPDATA%")) / "Tencent" / "QQNT" / "UserDataInfo.ini",
            Path(os.path.expandvars("%USERPROFILE%")) / "Documents" / "Tencent" / "QQ" / "UserDataInfo.ini",
        ]
        for qd in qq_proc_dirs:
            ini_candidates.append(qd / "UserDataInfo.ini")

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
                            p_base = normalize_user_path(str(personal))
                            candidates.append(p_base / "Tencent Files")
                            candidates.append(p_base)
                except OSError:
                    pass
        except ImportError:
            pass

        # 3. Running QQ.exe install directories (handles QQ installed directly on D:\, etc.)
        for qd in qq_proc_dirs:
            candidates.append(qd)
            candidates.append(qd / "Tencent Files")

        # 4. User profile Documents + all mounted fixed drives (including drive roots directly!)
        user_profile = Path(os.path.expandvars("%USERPROFILE%"))
        candidates.append(user_profile / "Documents" / "Tencent Files")
        candidates.append(user_profile / "Documents")
        for drive in _enumerate_fixed_drives():
            candidates.append(Path(f"{drive}:/Tencent Files"))
            candidates.append(Path(f"{drive}:/Documents/Tencent Files"))
            candidates.append(Path(f"{drive}:/QQ/Tencent Files"))
            candidates.append(Path(f"{drive}:/QQ"))
            candidates.append(Path(f"{drive}:/QQNT"))
            candidates.append(Path(f"{drive}:/QQNT/Tencent Files"))
            candidates.append(Path(f"{drive}:/Tencent/Tencent Files"))
            candidates.append(Path(f"{drive}:/Tencent"))
            # Directly scan drive root (e.g. when QQ NT '聊天消息默认保存到' is set to D:\)
            candidates.append(Path(f"{drive}:/"))

    seen: set[Path] = set()
    existing: List[Path] = []
    for p in candidates:
        try:
            resolved = normalize_user_path(p).resolve()
        except OSError:
            continue
        if resolved not in seen and _safe_is_dir(resolved):
            seen.add(resolved)
            existing.append(resolved)
    return existing


def _infer_qq_and_root(nt_db_dir: Path) -> tuple[str, Path, Optional[Path]]:
    """Infer (qq_number, root_dir, nt_data_dir) from an nt_db directory path."""
    parent = nt_db_dir.parent
    nt_data = parent / "nt_data"
    nt_data_dir: Optional[Path] = nt_data if _safe_is_dir(nt_data) else None

    parent_low = parent.name.lower()
    if nt_db_dir.name.lower() == "nt_db" and (parent_low == "nt_qq" or parent_low.startswith("nt_qq_")):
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
    *,
    max_depth: int = 2,
) -> None:
    """Beginner-proof inspection supporting drive roots, Tencent Files, custom folders, <qq>, nt_qq, or nt_db."""
    try:
        cand = normalize_user_path(candidate).resolve()
    except OSError:
        return
    if not _safe_is_dir(cand):
        return

    def _add_nt_db(nt_db: Path) -> None:
        nt_msg = nt_db / "nt_msg.db"
        if not _safe_is_file(nt_msg):
            return
        try:
            nt_db_res = nt_db.resolve()
            size_bytes = nt_msg.stat().st_size
        except OSError:
            return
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
                nt_msg_size_bytes=size_bytes,
            )
        )

    def _check_account_dir(acc_dir: Path) -> bool:
        """Check if acc_dir directly holds nt_qq/nt_db/nt_msg.db (or nt_qq_*/nt_db/nt_msg.db)."""
        direct = acc_dir / "nt_qq" / "nt_db"
        if _safe_is_file(direct / "nt_msg.db"):
            _add_nt_db(direct)
            return True
        return False

    # Case 1: candidate IS nt_db (contains nt_msg.db directly)
    if _safe_is_file(cand / "nt_msg.db"):
        _add_nt_db(cand)
        return

    # Case 2: candidate IS nt_qq (contains nt_db/nt_msg.db)
    if _safe_is_file(cand / "nt_db" / "nt_msg.db"):
        _add_nt_db(cand / "nt_db")
        return

    # Case 3: candidate IS <qq> account dir (contains nt_qq/nt_db/nt_msg.db)
    if _check_account_dir(cand):
        return

    # Case 4+: bounded safe breadth-first walk (depth 1..max_depth) for <qq>/nt_qq/nt_db/nt_msg.db
    # Handles:
    #   - D:\<qq>\nt_qq\nt_db\nt_msg.db (depth 1, e.g. 聊天消息默认保存到 D:\)
    #   - D:\Tencent Files\<qq>\nt_qq\nt_db\nt_msg.db (depth 1 from Tencent Files, depth 2 from D:\)
    #   - D:\QQ缓存\<qq>\nt_qq\nt_db\nt_msg.db (depth 2 from D:\)
    #   - D:\自定义目录\Tencent Files\<qq>\nt_qq\nt_db\nt_msg.db (depth 3 when explicit extra_root)
    is_drive_root = cand.parent == cand

    def _walk(dir_path: Path, depth: int) -> None:
        for child in _safe_iterdir(dir_path):
            if not _safe_is_dir(child):
                continue
            cname_low = child.name.lower()
            if cname_low in _SKIP_SCAN_DIR_NAMES:
                continue
            if is_drive_root and depth == 1 and cname_low == "users":
                # Avoid walking C:\Users\* redundantly (already covered via %USERPROFILE%/Registry)
                continue
            if cname_low == "nt_qq" or cname_low.startswith("nt_qq_"):
                if _safe_is_file(child / "nt_db" / "nt_msg.db"):
                    _add_nt_db(child / "nt_db")
                continue
            if _check_account_dir(child):
                continue
            if cname_low == "tencent files":
                _walk(child, depth)
            elif depth < max_depth:
                # For drive-root depth-2 scans, descend into custom folders to find <qq>/nt_qq or Tencent Files/<qq>/nt_qq
                _walk(child, depth + 1)

    _walk(cand, 1)


def discover_ntqq_accounts(extra_roots: List[Path] | None = None) -> List[DetectedAccount]:
    """Scan discovered NTQQ data directories and explicit extra_roots for NTQQ accounts."""
    accounts: List[DetectedAccount] = []
    seen_db_dirs: set[Path] = set()
    explicit_resolved: set[Path] = set()
    if extra_roots:
        for r in extra_roots:
            try:
                explicit_resolved.add(normalize_user_path(r).resolve())
            except OSError:
                pass
    for root in discover_tencent_files_roots(extra_roots):
        depth = 3 if root in explicit_resolved else 2
        _collect_accounts_from_dir(root, seen_db_dirs, accounts, max_depth=depth)
    return accounts
