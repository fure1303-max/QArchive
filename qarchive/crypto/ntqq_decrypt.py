"""Clean-room read-only NTQQ SQLCipher key extractor and streaming decryptor."""

from __future__ import annotations

import ctypes
import hashlib
import hmac as hmac_mod
import json
import os
import sqlite3
import struct
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

EXT_HEADER = 1024
PAGE_SIZE = 4096
SALT_SIZE = 16
KEY_SIZE = 32
IV_SIZE = 16
HMAC_SIZE = 20
RESERVE = 48  # SQLCipher tail: 16B IV + 20B HMAC-SHA1 + 12B pad
HMAC_MASK = 0x3A
FAST_ITER = 2
HEX_CHARS = set(b"0123456789abcdefABCDEF")

DEFAULT_TARGET_DBS = ("nt_msg.db", "group_info.db", "profile_info.db")

ProgressCallback = Callable[[str, int, int], None]


@dataclass
class DecryptResult:
    db_name: str
    output_path: Path
    ok: bool
    tables: int = 0
    bad_hmac_pages: int = 0
    wal_frames_replayed: int = 0
    integrity_ok: bool = True
    elapsed_sec: float = 0.0
    error: str = ""


def derive_hmac_key(enc_key_bytes: bytes, salt: bytes) -> bytes:
    hmac_salt = bytes(b ^ HMAC_MASK for b in salt)
    return hashlib.pbkdf2_hmac("sha512", enc_key_bytes, hmac_salt, FAST_ITER, KEY_SIZE)


def verify_page_hmac(page_data: bytes, hmac_key: bytes, pgno: int) -> bool:
    skip = SALT_SIZE if pgno == 1 else 0
    data_end = PAGE_SIZE - RESERVE
    content = page_data[skip:data_end]
    iv = page_data[data_end : data_end + IV_SIZE]
    stored = page_data[data_end + IV_SIZE : data_end + IV_SIZE + HMAC_SIZE]
    computed = hmac_mod.new(
        hmac_key, content + iv + struct.pack("<I", pgno), hashlib.sha1
    ).digest()
    return hmac_mod.compare_digest(computed, stored)


def verify_key_hmac(page1_data: bytes, enc_key_bytes: bytes) -> bool:
    salt = page1_data[:SALT_SIZE]
    return verify_page_hmac(page1_data, derive_hmac_key(enc_key_bytes, salt), 1)


def decrypt_page(page_data: bytes, enc_key: bytes, skip_salt: int = 0) -> bytes:
    data = page_data[skip_salt:]
    encrypted = data[: len(data) - RESERVE]
    iv = data[len(data) - RESERVE : len(data) - RESERVE + IV_SIZE]
    cipher = Cipher(algorithms.AES(enc_key), modes.CBC(iv))
    dec = cipher.decryptor()
    return dec.update(encrypted) + dec.finalize()


def collect_db_salts(
    db_dir: Path, only_names: Optional[Iterable[str]] = None
) -> Dict[str, List[Tuple[Path, bytes]]]:
    only_set = set(only_names) if only_names else None
    salt_map: Dict[str, List[Tuple[Path, bytes]]] = {}
    for p in sorted(db_dir.glob("*.db")):
        if only_set and p.name not in only_set:
            continue
        try:
            with open(p, "rb") as f:
                hdr = f.read(EXT_HEADER + PAGE_SIZE)
            if len(hdr) < EXT_HEADER + PAGE_SIZE or hdr[:16] != b"SQLite header 3\x00":
                continue
            page1 = hdr[EXT_HEADER : EXT_HEADER + PAGE_SIZE]
            salt_map.setdefault(page1[:SALT_SIZE].hex(), []).append((p, page1))
        except OSError:
            continue
    return salt_map


def _scan_windows_qq_memory(
    salt_hexes: List[str],
    progress_cb: Optional[ProgressCallback] = None,
) -> Dict[str, Tuple[int, str]]:
    if os.name != "nt":
        raise RuntimeError("Live memory key scanning is only supported on Windows.")

    import ctypes.wintypes as wt
    from ctypes import byref, create_string_buffer, sizeof, windll

    PROCESS_VM_READ = 0x0010
    PROCESS_QUERY_INFORMATION = 0x0400
    TH32CS_SNAPPROCESS = 0x00000002
    TH32CS_SNAPMODULE = 0x00000008
    TH32CS_SNAPMODULE32 = 0x00000010
    MEM_COMMIT = 0x1000
    READABLE_PROTS = {0x02, 0x04, 0x06, 0x08, 0x20, 0x40, 0x60, 0x80}
    MAX_REGION = 256 * 1024 * 1024

    class MBI(ctypes.Structure):
        _fields_ = [
            ("BaseAddress", ctypes.c_void_p),
            ("AllocationBase", ctypes.c_void_p),
            ("AllocationProtect", wt.DWORD),
            ("RegionSize", ctypes.c_size_t),
            ("State", wt.DWORD),
            ("Protect", wt.DWORD),
            ("Type", wt.DWORD),
        ]

    class PE32(ctypes.Structure):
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
            ("szExeFile", ctypes.c_char * 260),
        ]

    class ME32(ctypes.Structure):
        _fields_ = [
            ("dwSize", wt.DWORD),
            ("th32ModuleID", wt.DWORD),
            ("th32ProcessID", wt.DWORD),
            ("GlblcntUsage", wt.DWORD),
            ("ProccntUsage", wt.DWORD),
            ("modBaseAddr", ctypes.POINTER(ctypes.c_byte)),
            ("modBaseSize", wt.DWORD),
            ("hModule", wt.HMODULE),
            ("szModule", ctypes.c_char * 256),
            ("szExePath", ctypes.c_char * 260),
        ]

    def find_pids() -> List[int]:
        snap = windll.kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap in (ctypes.c_void_p(-1).value, -1):
            return []
        pe = PE32()
        pe.dwSize = sizeof(PE32)
        out: List[int] = []
        if windll.kernel32.Process32First(snap, byref(pe)):
            while True:
                if pe.szExeFile.decode("utf-8", errors="replace").lower() == "qq.exe":
                    out.append(pe.th32ProcessID)
                if not windll.kernel32.Process32Next(snap, byref(pe)):
                    break
        windll.kernel32.CloseHandle(snap)
        return out

    def has_wrapper(pid: int) -> bool:
        snap = windll.kernel32.CreateToolhelp32Snapshot(
            TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid
        )
        if snap in (ctypes.c_void_p(-1).value, -1, 0):
            return False
        me = ME32()
        me.dwSize = sizeof(ME32)
        found = False
        if windll.kernel32.Module32First(snap, byref(me)):
            while True:
                if me.szModule.decode("utf-8", errors="replace").lower() == "wrapper.node":
                    found = True
                    break
                if not windll.kernel32.Module32Next(snap, byref(me)):
                    break
        windll.kernel32.CloseHandle(snap)
        return found

    pids = find_pids()
    if not pids:
        raise RuntimeError("No running QQ.exe process found. Please launch & sign into QQ first.")

    ordered = sorted(pids, key=lambda p: (0 if has_wrapper(p) else 1, p))
    remaining = set(salt_hexes)
    hits: Dict[str, Tuple[int, str]] = {}
    opened_any = False

    for idx_pid, pid in enumerate(ordered):
        if not remaining:
            break
        if progress_cb:
            progress_cb(f"Scanning QQ.exe (PID {pid})", idx_pid, len(ordered))
        handle = windll.kernel32.OpenProcess(
            PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, False, pid
        )
        if not handle:
            continue
        opened_any = True

        needles = [(sh.encode("ascii"), sh) for sh in remaining]
        mbi = MBI()
        addr = 0
        while True:
            if windll.kernel32.VirtualQueryEx(handle, ctypes.c_void_p(addr), byref(mbi), sizeof(mbi)) == 0:
                break
            base = mbi.BaseAddress or 0
            size = mbi.RegionSize
            if (
                mbi.State == MEM_COMMIT
                and (mbi.Protect & 0xFF) in READABLE_PROTS
                and 0 < size <= MAX_REGION
            ):
                buf = create_string_buffer(size)
                n_read = ctypes.c_size_t(0)
                if windll.kernel32.ReadProcessMemory(
                    handle, ctypes.c_void_p(base), buf, size, byref(n_read)
                ):
                    data = buf.raw[: n_read.value]
                    for needle, sh in needles:
                        if sh in hits:
                            continue
                        off = 0
                        while True:
                            pos = data.find(needle, off)
                            if pos == -1:
                                break
                            if (
                                pos >= 66
                                and pos + 33 <= len(data)
                                and data[pos - 66 : pos - 64] == b"x'"
                                and data[pos + 32 : pos + 33] == b"'"
                                and all(c in HEX_CHARS for c in data[pos - 64 : pos])
                            ):
                                kh = data[pos - 64 : pos].decode("ascii").lower()
                                hits[sh] = (base + pos - 66, kh)
                                remaining.discard(sh)
                                break
                            off = pos + 1
            nxt = base + size
            if nxt <= addr or nxt >= 0x7FFFFFFFFFFF:
                break
            addr = nxt
        windll.kernel32.CloseHandle(handle)

    if ordered and not opened_any:
        raise PermissionError(
            "检测到 QQ 正在运行，但当前权限不足以读取其进程内存（可能 QQ 正以管理员身份运行）。"
            "请右键点击 QArchive.exe 选择「以管理员身份运行」后重试。"
        )

    return hits


def extract_keys(
    db_dir: Path,
    out_key_file: Path,
    only_names: Optional[Iterable[str]] = DEFAULT_TARGET_DBS,
    progress_cb: Optional[ProgressCallback] = None,
) -> Dict[str, str]:
    salt_map = collect_db_salts(db_dir, only_names)
    if not salt_map:
        raise FileNotFoundError(f"No NTQQ encrypted databases found in {db_dir}")

    hits = _scan_windows_qq_memory(list(salt_map.keys()), progress_cb=progress_cb)
    verified: Dict[str, str] = {}
    for sh, (_, kh) in hits.items():
        if verify_key_hmac(salt_map[sh][0][1], bytes.fromhex(kh)):
            verified[sh] = kh

    existing: Dict[str, str] = {}
    if out_key_file.is_file():
        try:
            existing = dict(json.loads(out_key_file.read_text(encoding="utf-8")).get("key_map", {}))
        except Exception:
            existing = {}
    merged = {**existing, **verified}

    if merged:
        out_key_file.parent.mkdir(parents=True, exist_ok=True)
        out_key_file.write_text(
            json.dumps(
                {
                    "db_dir": str(db_dir),
                    "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "key_map": merged,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    return merged


def _wal_checksum(
    data: bytes, s0: int = 0, s1: int = 0, big_endian: bool = False
) -> Tuple[int, int]:
    """Compute SQLite WAL cumulative checksum over an 8-byte-aligned buffer."""
    fmt = ">2I" if big_endian else "<2I"
    for x0, x1 in struct.iter_unpack(fmt, data):
        s0 = (s0 + x0 + s1) & 0xFFFFFFFF
        s1 = (s1 + x1 + s0) & 0xFFFFFFFF
    return s0, s1


def _read_wal_header_sig(wal_path: Path) -> Optional[Tuple[int, int, int]]:
    """Return (checkpoint_seq, salt1, salt2) if wal_path has a valid SQLite WAL header."""
    try:
        if not wal_path.is_file() or wal_path.stat().st_size < 32:
            return None
        with open(wal_path, "rb") as f:
            hdr = f.read(32)
        if len(hdr) < 32:
            return None
        magic, _ver, pg_sz, ckpt_seq, s1, s2, hc1, hc2 = struct.unpack(">8I", hdr)
        if magic not in (0x377F0682, 0x377F0683) or pg_sz != PAGE_SIZE:
            return None
        c1, c2 = _wal_checksum(hdr[:24], 0, 0, big_endian=(magic == 0x377F0683))
        if (c1, c2) != (hc1, hc2):
            return None
        return (ckpt_seq, s1, s2)
    except OSError:
        return None


def _parse_committed_wal_pages(wal_path: Path) -> Tuple[Dict[int, bytes], int, int]:
    """Read and validate all committed SQLCipher frames from a live SQLite -wal file.

    Returns (committed_pages_by_pgno, final_db_pages, committed_frame_count).
    """
    try:
        if not wal_path.is_file() or wal_path.stat().st_size < 32:
            return {}, 0, 0
        wb = wal_path.read_bytes()
    except OSError:
        return {}, 0, 0

    if len(wb) < 32:
        return {}, 0, 0
    magic, _ver, pg_sz, _ckpt_seq, s1, s2, hc1, hc2 = struct.unpack(">8I", wb[:32])
    if magic not in (0x377F0682, 0x377F0683) or pg_sz != PAGE_SIZE:
        return {}, 0, 0

    big_endian = magic == 0x377F0683
    c1, c2 = _wal_checksum(wb[:24], 0, 0, big_endian=big_endian)
    if (c1, c2) != (hc1, hc2):
        return {}, 0, 0

    committed: Dict[int, bytes] = {}
    pending: List[Tuple[int, bytes]] = []
    committed_frames = 0
    final_db_pages = 0
    frame_size = 24 + PAGE_SIZE
    off = 32

    while off + frame_size <= len(wb):
        fhdr = wb[off : off + 24]
        pgno, db_sz, fs1, fs2, fc1, fc2 = struct.unpack(">6I", fhdr)
        if fs1 != s1 or fs2 != s2 or pgno == 0:
            break
        page_raw = wb[off + 24 : off + frame_size]
        c1, c2 = _wal_checksum(fhdr[:8], c1, c2, big_endian=big_endian)
        c1, c2 = _wal_checksum(page_raw, c1, c2, big_endian=big_endian)
        if (c1, c2) != (fc1, fc2):
            break
        pending.append((pgno, page_raw))
        if db_sz > 0:
            for p, data in pending:
                committed[p] = data
            committed_frames += len(pending)
            pending.clear()
            final_db_pages = db_sz
        off += frame_size

    return committed, final_db_pages, committed_frames


def _remove_sidecars(db_path: Path) -> None:
    for suffix in ("-wal", "-shm", "-journal"):
        sidecar = db_path.with_name(db_path.name + suffix)
        try:
            if sidecar.exists():
                sidecar.unlink()
        except OSError:
            pass


def _decrypt_db_once(
    input_path: Path,
    output_path: Path,
    enc_key_bytes: bytes,
    progress_cb: Optional[ProgressCallback] = None,
) -> Tuple[DecryptResult, bool]:
    t0 = time.time()
    file_size = input_path.stat().st_size
    if file_size < EXT_HEADER + PAGE_SIZE:
        return (
            DecryptResult(input_path.name, output_path, False, error="file too small"),
            False,
        )

    wal_path = input_path.with_name(input_path.name + "-wal")
    wal_sig_before = _read_wal_header_sig(wal_path)

    total_pages = (file_size - EXT_HEADER) // PAGE_SIZE
    bad_hmac = 0
    wal_replayed = 0
    zero_pad = b"\x00" * RESERVE
    output_path.parent.mkdir(parents=True, exist_ok=True)
    _remove_sidecars(output_path)

    with open(input_path, "rb") as fin, open(output_path, "w+b") as fout:
        fin.seek(EXT_HEADER)
        page1 = fin.read(PAGE_SIZE)
        salt = page1[:SALT_SIZE]
        hmac_key = derive_hmac_key(enc_key_bytes, salt)
        if not verify_page_hmac(page1, hmac_key, 1):
            # Retry page 1 once in case QQ.exe was mid-checkpoint
            time.sleep(0.05)
            fin.seek(EXT_HEADER)
            page1 = fin.read(PAGE_SIZE)
            salt = page1[:SALT_SIZE]
            hmac_key = derive_hmac_key(enc_key_bytes, salt)
            if not verify_page_hmac(page1, hmac_key, 1):
                return (
                    DecryptResult(
                        input_path.name, output_path, False, error="page 1 HMAC mismatch"
                    ),
                    False,
                )

        dec1 = decrypt_page(page1, enc_key_bytes, skip_salt=SALT_SIZE)
        # Preserve original reserved-bytes byte (byte 20, e.g. 80) so SQLite usable page size matches!
        full1 = bytearray(b"SQLite format 3\x00" + dec1 + zero_pad)
        fout.write(full1[:PAGE_SIZE])

        zero_page = b"\x00" * PAGE_SIZE
        for pgno in range(2, total_pages + 1):
            raw = fin.read(PAGE_SIZE)
            if len(raw) < PAGE_SIZE:
                break
            if raw == zero_page:
                # Preallocated/unused zero page — keep as zeros without wasting AES or flagging bad HMAC
                fout.write(zero_page)
                continue
            if not verify_page_hmac(raw, hmac_key, pgno):
                # Re-read this single page once in case QQ.exe was concurrently writing it
                fin.seek(EXT_HEADER + (pgno - 1) * PAGE_SIZE)
                retry_raw = fin.read(PAGE_SIZE)
                if len(retry_raw) == PAGE_SIZE and verify_page_hmac(retry_raw, hmac_key, pgno):
                    raw = retry_raw
                else:
                    bad_hmac += 1
            fout.write(decrypt_page(raw, enc_key_bytes, skip_salt=0))
            fout.write(zero_pad)
            if progress_cb and pgno % 10000 == 0:
                progress_cb(f"Decrypting {input_path.name}", pgno, total_pages)

        # Replay committed SQLCipher frames from live -wal so uncheckpointed writes are included!
        committed_wal, final_db_pages, _ = _parse_committed_wal_pages(wal_path)
        if committed_wal:
            for pgno in sorted(committed_wal.keys()):
                raw_wal_page = committed_wal[pgno]
                if not verify_page_hmac(raw_wal_page, hmac_key, pgno):
                    continue
                if pgno == 1:
                    wdec1 = decrypt_page(raw_wal_page, enc_key_bytes, skip_salt=SALT_SIZE)
                    wfull1 = bytearray(b"SQLite format 3\x00" + wdec1 + zero_pad)
                    fout.seek(0)
                    fout.write(wfull1[:PAGE_SIZE])
                else:
                    wdec = decrypt_page(raw_wal_page, enc_key_bytes, skip_salt=0)
                    fout.seek((pgno - 1) * PAGE_SIZE)
                    fout.write(wdec)
                    fout.write(zero_pad)
                wal_replayed += 1

        # Normalize final file size & header: switch from WAL (2,2) to standalone rollback mode (1,1)
        fout.flush()
        if final_db_pages > 0:
            fout.seek(0, os.SEEK_END)
            if fout.tell() > final_db_pages * PAGE_SIZE:
                fout.truncate(final_db_pages * PAGE_SIZE)
            fout.seek(28)
            fout.write(struct.pack(">I", final_db_pages))
        fout.seek(18)
        fout.write(b"\x01\x01")
        fout.flush()

    wal_sig_after = _read_wal_header_sig(wal_path)
    wal_sig_changed = wal_sig_before != wal_sig_after

    elapsed = time.time() - t0
    try:
        conn = sqlite3.connect(str(output_path))
        try:
            tables = len(
                conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            )
            qc = conn.execute("PRAGMA quick_check(1)").fetchall()
            integrity_ok = bool(qc and qc[0] and str(qc[0][0]).lower() == "ok")
        finally:
            conn.close()
        return (
            DecryptResult(
                db_name=input_path.name,
                output_path=output_path,
                ok=tables > 0,
                tables=tables,
                bad_hmac_pages=bad_hmac,
                wal_frames_replayed=wal_replayed,
                integrity_ok=integrity_ok,
                elapsed_sec=elapsed,
            ),
            wal_sig_changed,
        )
    except Exception as exc:
        return (
            DecryptResult(
                input_path.name,
                output_path,
                False,
                bad_hmac_pages=bad_hmac,
                wal_frames_replayed=wal_replayed,
                integrity_ok=False,
                error=str(exc),
                elapsed_sec=elapsed,
            ),
            wal_sig_changed,
        )


def decrypt_db_file(
    input_path: Path,
    output_path: Path,
    enc_key_bytes: bytes,
    progress_cb: Optional[ProgressCallback] = None,
) -> DecryptResult:
    res, wal_changed = _decrypt_db_once(input_path, output_path, enc_key_bytes, progress_cb)
    # If QQ.exe checkpointed mid-read or quick_check flagged a torn page, retry once into a fresh temp file
    if res.ok and (not res.integrity_ok or wal_changed):
        if progress_cb:
            progress_cb(f"Verifying consistent snapshot of {input_path.name}", 0, 1)
        time.sleep(0.35)
        tmp_out = output_path.with_name(output_path.name + ".retry")
        try:
            res2, _ = _decrypt_db_once(input_path, tmp_out, enc_key_bytes, progress_cb)
            better = (
                res2.ok
                and (
                    (res2.integrity_ok and not res.integrity_ok)
                    or (
                        res2.integrity_ok == res.integrity_ok
                        and res2.bad_hmac_pages <= res.bad_hmac_pages
                    )
                )
            )
            if better:
                _remove_sidecars(output_path)
                _remove_sidecars(tmp_out)
                tmp_out.replace(output_path)
                res2.output_path = output_path
                return res2
        finally:
            try:
                _remove_sidecars(tmp_out)
                if tmp_out.exists():
                    tmp_out.unlink()
            except OSError:
                pass
    return res


def decrypt_directory(
    db_dir: Path,
    out_dir: Path,
    key_map: Optional[Dict[str, str]] = None,
    key_file: Optional[Path] = None,
    only_names: Optional[Iterable[str]] = DEFAULT_TARGET_DBS,
    progress_cb: Optional[ProgressCallback] = None,
) -> List[DecryptResult]:
    out_dir.mkdir(parents=True, exist_ok=True)
    salt_map = collect_db_salts(db_dir, only_names)
    if key_map is None:
        kf = key_file or (out_dir / "key_map.json")
        cached: Dict[str, str] = {}
        if kf.is_file():
            try:
                cached = dict(json.loads(kf.read_text(encoding="utf-8")).get("key_map", {}))
            except Exception:
                cached = {}
        missing_salts = [sh for sh in salt_map if sh not in cached]
        if cached and not missing_salts:
            key_map = cached
        else:
            key_map = extract_keys(db_dir, kf, only_names=only_names, progress_cb=progress_cb)

    results: List[DecryptResult] = []
    for sh, entries in salt_map.items():
        kh = key_map.get(sh)
        if not kh:
            for src_path, _ in entries:
                results.append(DecryptResult(src_path.name, out_dir / src_path.name, False, error="missing key"))
            continue
        enc_key = bytes.fromhex(kh)
        for src_path, _ in entries:
            results.append(
                decrypt_db_file(src_path, out_dir / src_path.name, enc_key, progress_cb=progress_cb)
            )
    return results
