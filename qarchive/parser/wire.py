"""Zero-dependency, clean-room Protobuf wire format decoder."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple


@dataclass(frozen=True, slots=True)
class WireField:
    number: int
    wire_type: int
    value: int | bytes


def parse_wire(buf: bytes | memoryview) -> List[WireField]:
    """Decode raw Protobuf wire bytes into a list of WireField entries.

    Stops gracefully on truncated or malformed trailing bytes without raising.
    """
    mv = memoryview(buf)
    n = len(mv)
    i = 0
    fields: List[WireField] = []

    while i < n:
        # Decode field tag varint
        tag = 0
        shift = 0
        while i < n:
            b = mv[i]
            i += 1
            tag |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
            if shift > 63:
                return fields
        else:
            break

        fnum = tag >> 3
        wtype = tag & 7
        if fnum == 0:
            break

        if wtype == 0:  # varint
            val = 0
            shift = 0
            while i < n:
                b = mv[i]
                i += 1
                val |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
                if shift > 70:
                    return fields
            fields.append(WireField(fnum, 0, val))
        elif wtype == 1:  # 64-bit fixed
            if i + 8 > n:
                break
            fields.append(WireField(fnum, 1, bytes(mv[i : i + 8])))
            i += 8
        elif wtype == 2:  # length-delimited
            length = 0
            shift = 0
            while i < n:
                b = mv[i]
                i += 1
                length |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
                if shift > 35:
                    return fields
            if length < 0 or i + length > n:
                break
            fields.append(WireField(fnum, 2, bytes(mv[i : i + length])))
            i += length
        elif wtype == 5:  # 32-bit fixed
            if i + 4 > n:
                break
            fields.append(WireField(fnum, 5, bytes(mv[i : i + 4])))
            i += 4
        else:
            break

    return fields


def to_first_map(fields: List[WireField]) -> Dict[int, WireField]:
    out: Dict[int, WireField] = {}
    for f in fields:
        if f.number not in out:
            out[f.number] = f
    return out


def get_int(fmap: Dict[int, WireField], num: int, default: int = 0) -> int:
    f = fmap.get(num)
    if f is not None and f.wire_type == 0 and isinstance(f.value, int):
        return f.value
    return default


def get_bytes(fmap: Dict[int, WireField], num: int) -> bytes:
    f = fmap.get(num)
    if f is not None and f.wire_type == 2 and isinstance(f.value, bytes):
        return f.value
    return b""


def get_str(fmap: Dict[int, WireField], num: int, default: str = "") -> str:
    raw = get_bytes(fmap, num)
    if not raw:
        return default
    return raw.decode("utf-8", errors="replace")


def extract_printable_strings(buf: bytes, max_depth: int = 3) -> List[Tuple[int, str]]:
    """Fallback extractor for unknown nested Protobuf payloads."""
    out: List[Tuple[int, str]] = []
    if max_depth <= 0 or not buf:
        return out
    for f in parse_wire(buf):
        if f.wire_type == 2 and isinstance(f.value, bytes) and f.value:
            try:
                s = f.value.decode("utf-8")
                if s and all(c.isprintable() or c in "\r\n\t" for c in s):
                    out.append((f.number, s))
                    continue
            except UnicodeDecodeError:
                pass
            out.extend(extract_printable_strings(f.value, max_depth - 1))
    return out
