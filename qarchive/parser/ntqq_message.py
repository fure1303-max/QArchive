"""Clean-room parser for NTQQ group_msg_table Protobuf blobs (40800, 40900, 40062)."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .wire import (
    WireField,
    extract_printable_strings,
    get_bytes,
    get_int,
    get_str,
    parse_wire,
    to_first_map,
)

MEDIA_BIT_IMAGE = 1
MEDIA_BIT_EMOJI = 2
MEDIA_BIT_VOICE = 4
MEDIA_BIT_VIDEO = 8
MEDIA_BIT_FILE = 16

_NTOS_PREFIX = "::NTOSFull::"
_HTML_TAG_RE = re.compile(r"<[^>]+>")


@dataclass
class MediaRef:
    media_type: str  # image | emoji | voice | video | file
    md5: str = ""
    file_name: str = ""
    raw_path: str = ""
    thumb_path: str = ""
    thumb_name: str = ""
    file_size: int = 0
    duration_sec: int = 0
    width: int = 0
    height: int = 0
    package_id: int = 0
    emoji_id: str = ""
    segment_index: int = 0


@dataclass
class ParsedMessage:
    msg_type: str
    plain_text: str
    segments: List[Dict[str, Any]] = field(default_factory=list)
    media_refs: List[MediaRef] = field(default_factory=list)
    has_media: int = 0
    reply_to_seq: int = 0
    reply_preview: Optional[Dict[str, Any]] = None
    reactions: List[Dict[str, Any]] = field(default_factory=list)


def _strip_ntos(path_str: str) -> str:
    if path_str.startswith(_NTOS_PREFIX):
        return path_str[len(_NTOS_PREFIX) :]
    return path_str


def _md5_from_bytes_or_name(raw_md5: bytes, file_name: str) -> str:
    if len(raw_md5) == 16:
        return raw_md5.hex().lower()
    if file_name:
        stem = file_name.rsplit(".", 1)[0].split("_")[0]
        if len(stem) == 32 and all(c in "0123456789abcdefABCDEF" for c in stem):
            return stem.lower()
    return ""


def _parse_gtip_text(fields: List[WireField], fmap: Dict[int, WireField]) -> str:
    """Render NTQQ gray tips (recall, poke, check-in, join/leave, etc.) into readable text."""
    # Build uid -> display name lookup from repeated 48210 entries
    uid_names: Dict[str, str] = {}
    for f in fields:
        if f.number == 48210 and f.wire_type == 2 and isinstance(f.value, bytes):
            sub = to_first_map(parse_wire(f.value))
            u = get_str(sub, 1005)
            nm = get_str(sub, 1006)
            if u and nm:
                uid_names[u] = nm

    # 1. Recall / revoke gray tip (47703/47705/47706/47713)
    op_nick = get_str(fmap, 47706) or get_str(fmap, 47705) or get_str(fmap, 47715) or get_str(fmap, 47714)
    recall_wording = get_str(fmap, 47713)
    if op_nick or recall_wording:
        who = op_nick or "某群友"
        if recall_wording:
            return f"{who} 撤回了一条消息，{recall_wording}"
        return f"{who} 撤回了一条消息"

    # 2. JSON gray tip (48271)
    json_raw = get_str(fmap, 48271)
    if json_raw:
        try:
            obj = json.loads(json_raw)
            items = obj.get("items") or []
            parts: List[str] = []
            for it in items:
                tp = it.get("type")
                if tp == "qq":
                    uid = it.get("uid") or it.get("uin") or ""
                    parts.append(it.get("nm") or uid_names.get(uid) or uid)
                elif tp == "nor":
                    txt = it.get("txt") or ""
                    if txt:
                        parts.append(txt)
                elif tp == "img":
                    alt = it.get("alt") or ""
                    if alt:
                        parts.append(alt)
            rendered = "".join(parts).strip()
            if rendered:
                return rendered
        except (ValueError, TypeError):
            pass

    # 3. XML gray tip (48214: <gtip ...><qq uin="..." nm="..." />text</gtip>)
    xml_raw = get_str(fmap, 48214)
    if xml_raw:
        try:
            root = ET.fromstring(xml_raw)
            parts = []
            if root.text:
                parts.append(root.text)
            for child in root:
                tag = child.tag.lower()
                if tag == "qq":
                    nm = child.attrib.get("nm") or uid_names.get(child.attrib.get("uin", ""), "")
                    if nm:
                        parts.append(nm)
                elif tag == "nor":
                    txt = child.attrib.get("txt", "")
                    if txt:
                        parts.append(txt)
                if child.text:
                    parts.append(child.text)
                if child.tail:
                    parts.append(child.tail)
            rendered = " ".join("".join(parts).split())
            if rendered:
                return rendered
        except ET.ParseError:
            stripped = " ".join(_HTML_TAG_RE.sub(" ", xml_raw).split())
            if stripped:
                return stripped

    # 4. Fallback printable strings (skipping raw UIDs & URLs)
    fallback = [
        s for _, s in extract_printable_strings(b"".join(
            f.value for f in fields if f.wire_type == 2 and isinstance(f.value, bytes)
        ), max_depth=1)
        if not s.startswith(("u_", "http://", "https://", "nt_")) and len(s) <= 120
    ]
    return " ".join(fallback[:3]).strip() or "[系统提示]"


def _parse_ark_json(raw_json: str) -> Dict[str, Any]:
    try:
        obj = json.loads(raw_json)
    except ValueError:
        return {"type": "ark", "app": "", "title": "", "prompt": "[卡片消息]", "raw": raw_json[:500]}

    app = str(obj.get("app") or "")
    prompt = str(obj.get("prompt") or "")
    meta = obj.get("meta") if isinstance(obj.get("meta"), dict) else {}

    # Multi-forward chat history card
    if app == "com.tencent.multimsg":
        detail = meta.get("detail") if isinstance(meta.get("detail"), dict) else {}
        news = detail.get("news") if isinstance(detail.get("news"), list) else []
        preview_lines = [str(n.get("text", "")) for n in news if isinstance(n, dict) and n.get("text")]
        return {
            "type": "forward",
            "title": str(detail.get("source") or "聊天记录"),
            "summary": str(detail.get("summary") or ""),
            "preview_lines": preview_lines,
            "resid": str(detail.get("resid") or ""),
            "prompt": prompt or "[聊天记录]",
        }

    # Generic Ark card (Bilibili, music, mini-program, link share)
    title = ""
    desc = ""
    jump_url = ""
    source_name = ""
    for val in meta.values():
        if isinstance(val, dict):
            title = title or str(val.get("title") or val.get("tag") or "")
            desc = desc or str(val.get("desc") or val.get("summary") or "")
            jump_url = jump_url or str(
                val.get("qqdocurl") or val.get("jumpUrl") or val.get("musicUrl") or val.get("url") or ""
            )
            source_name = source_name or str(val.get("tag") or val.get("source") or "")

    return {
        "type": "ark",
        "app": app,
        "title": title,
        "desc": desc,
        "source": source_name,
        "jump_url": jump_url,
        "prompt": prompt or title or "[卡片消息]",
    }


def _parse_40900_reply_cache(blob: Optional[bytes]) -> Optional[Dict[str, Any]]:
    """Extract quoted message preview metadata from 40900 blob when available."""
    if not blob or len(blob) < 8:
        return None
    outer = parse_wire(blob)
    for f in outer:
        if f.number == 40900 and f.wire_type == 2 and isinstance(f.value, bytes):
            sub_fields = parse_wire(f.value)
            sub_map = to_first_map(sub_fields)
            seq = get_int(sub_map, 40003)
            ts = get_int(sub_map, 40050)
            sender_uin = get_int(sub_map, 40033)
            sender_uid = get_str(sub_map, 40020)
            sender_name = get_str(sub_map, 40090) or get_str(sub_map, 40093)
            inner_40800 = get_bytes(sub_map, 40800)
            snippet = ""
            if inner_40800:
                parsed_inner = parse_group_message_blobs(inner_40800, None, None, 0)
                snippet = parsed_inner.plain_text[:200]
            if seq or snippet or sender_name:
                return {
                    "seq": seq,
                    "timestamp": ts,
                    "sender_uin": sender_uin,
                    "sender_uid": sender_uid,
                    "sender_name": sender_name,
                    "snippet": snippet,
                }
    return None


def _parse_40062_reactions(blob: Optional[bytes]) -> List[Dict[str, Any]]:
    if not blob or len(blob) < 4:
        return []
    reactions: List[Dict[str, Any]] = []
    for f in parse_wire(blob):
        if f.number == 40062 and f.wire_type == 2 and isinstance(f.value, bytes):
            sub = to_first_map(parse_wire(f.value))
            eid = get_str(sub, 48301)
            etype = get_int(sub, 48302)
            cnt = get_int(sub, 48303)
            if eid and cnt > 0:
                reactions.append({"emoji_id": eid, "emoji_type": etype, "count": cnt})
    return reactions


def parse_group_message_blobs(
    blob_40800: Optional[bytes],
    blob_40900: Optional[bytes] = None,
    blob_40062: Optional[bytes] = None,
    col_40850_reply_seq: int = 0,
) -> ParsedMessage:
    """Parse all Protobuf columns of a group_msg_table row into normalized structured output."""
    segments: List[Dict[str, Any]] = []
    media_refs: List[MediaRef] = []
    text_parts: List[str] = []
    has_media = 0
    reply_to_seq = col_40850_reply_seq or 0
    reply_preview: Optional[Dict[str, Any]] = None

    if blob_40800:
        for outer in parse_wire(blob_40800):
            if outer.number != 40800 or outer.wire_type != 2 or not isinstance(outer.value, bytes):
                continue
            elem_fields = parse_wire(outer.value)
            fmap = to_first_map(elem_fields)
            etype = get_int(fmap, 45002)

            if etype == 1:  # Text / @Mention
                txt = get_str(fmap, 45101)
                at_type = get_int(fmap, 45102)
                if at_type != 0:
                    at_uin = get_int(fmap, 45104)
                    at_uid = get_str(fmap, 45105) or get_str(fmap, 45110)
                    segments.append(
                        {
                            "type": "at",
                            "at_type": at_type,
                            "uin": at_uin,
                            "uid": at_uid,
                            "text": txt or ("@全体成员" if at_type == 1 else "@某人"),
                        }
                    )
                    text_parts.append(txt or ("@全体成员" if at_type == 1 else "@某人"))
                elif txt:
                    segments.append({"type": "text", "text": txt})
                    text_parts.append(txt)

            elif etype == 2:  # Image / Custom sticker
                fname = get_str(fmap, 45402)
                raw_path = _strip_ntos(get_str(fmap, 45403))
                thumb_path = _strip_ntos(get_str(fmap, 45404) or get_str(fmap, 45954))
                fsize = get_int(fmap, 45405)
                md5 = _md5_from_bytes_or_name(get_bytes(fmap, 45406), fname)
                width = get_int(fmap, 45411)
                height = get_int(fmap, 45412)
                pic_sub_type = get_int(fmap, 45416)
                is_emoji = (pic_sub_type == 1) or ("emoji-recv" in raw_path.lower())
                kind = "emoji" if is_emoji else "image"
                seg_idx = len(segments)
                segments.append(
                    {
                        "type": kind,
                        "md5": md5,
                        "file_name": fname,
                        "size": fsize,
                        "width": width,
                        "height": height,
                        "rel_path": "",
                        "thumb_rel_path": "",
                    }
                )
                media_refs.append(
                    MediaRef(
                        media_type=kind,
                        md5=md5,
                        file_name=fname,
                        raw_path=raw_path,
                        thumb_path=thumb_path,
                        file_size=fsize,
                        width=width,
                        height=height,
                        segment_index=seg_idx,
                    )
                )
                has_media |= MEDIA_BIT_EMOJI if is_emoji else MEDIA_BIT_IMAGE
                text_parts.append("[动画表情]" if is_emoji else "[图片]")

            elif etype == 3:  # File
                fname = get_str(fmap, 45402)
                raw_path = _strip_ntos(get_str(fmap, 45403))
                thumb_path = _strip_ntos(get_str(fmap, 45954))
                fsize = get_int(fmap, 45405)
                md5 = _md5_from_bytes_or_name(get_bytes(fmap, 45406), fname)
                seg_idx = len(segments)
                segments.append(
                    {
                        "type": "file",
                        "md5": md5,
                        "file_name": fname,
                        "size": fsize,
                        "rel_path": "",
                    }
                )
                media_refs.append(
                    MediaRef(
                        media_type="file",
                        md5=md5,
                        file_name=fname,
                        raw_path=raw_path,
                        thumb_path=thumb_path,
                        file_size=fsize,
                        segment_index=seg_idx,
                    )
                )
                has_media |= MEDIA_BIT_FILE
                text_parts.append(f"[文件: {fname}]" if fname else "[文件]")

            elif etype == 4:  # Voice / PTT
                fname = get_str(fmap, 45402)
                raw_path = _strip_ntos(get_str(fmap, 45403))
                fsize = get_int(fmap, 45405)
                md5 = _md5_from_bytes_or_name(get_bytes(fmap, 45406), fname)
                duration = get_int(fmap, 45906) or get_int(fmap, 45410)
                seg_idx = len(segments)
                segments.append(
                    {
                        "type": "voice",
                        "md5": md5,
                        "file_name": fname,
                        "size": fsize,
                        "duration": duration,
                        "rel_path": "",
                    }
                )
                media_refs.append(
                    MediaRef(
                        media_type="voice",
                        md5=md5,
                        file_name=fname,
                        raw_path=raw_path,
                        file_size=fsize,
                        duration_sec=duration,
                        segment_index=seg_idx,
                    )
                )
                has_media |= MEDIA_BIT_VOICE
                text_parts.append(f"[语音 {duration}s]" if duration else "[语音]")

            elif etype == 5:  # Video
                fname = get_str(fmap, 45402)
                raw_path = _strip_ntos(get_str(fmap, 45403))
                thumb_path = _strip_ntos(get_str(fmap, 45404) or get_str(fmap, 45954))
                thumb_name = get_str(fmap, 45422)
                fsize = get_int(fmap, 45405)
                md5 = _md5_from_bytes_or_name(get_bytes(fmap, 45406), fname)
                duration = get_int(fmap, 45410)
                width = get_int(fmap, 45413) or get_int(fmap, 45411)
                height = get_int(fmap, 45414) or get_int(fmap, 45412)
                seg_idx = len(segments)
                segments.append(
                    {
                        "type": "video",
                        "md5": md5,
                        "file_name": fname,
                        "size": fsize,
                        "duration": duration,
                        "width": width,
                        "height": height,
                        "rel_path": "",
                        "thumb_rel_path": "",
                    }
                )
                media_refs.append(
                    MediaRef(
                        media_type="video",
                        md5=md5,
                        file_name=fname,
                        raw_path=raw_path,
                        thumb_path=thumb_path,
                        thumb_name=thumb_name,
                        file_size=fsize,
                        duration_sec=duration,
                        width=width,
                        height=height,
                        segment_index=seg_idx,
                    )
                )
                has_media |= MEDIA_BIT_VIDEO
                text_parts.append(f"[视频 {duration}s]" if duration else "[视频]")

            elif etype == 6:  # QQ system yellow face
                face_id = get_int(fmap, 47601)
                face_text = get_str(fmap, 47602)
                segments.append(
                    {
                        "type": "face",
                        "face_id": face_id,
                        "text": face_text or f"[表情{face_id}]",
                    }
                )
                text_parts.append(face_text or f"[表情{face_id}]")

            elif etype == 7:  # Reply / Quote reference
                rseq = get_int(fmap, 47402)
                if rseq and not reply_to_seq:
                    reply_to_seq = rseq
                r_uid = get_str(fmap, 40020)
                r_ts = get_int(fmap, 47404)
                r_snippet = get_str(fmap, 47413)
                reply_preview = {
                    "seq": rseq or reply_to_seq,
                    "timestamp": r_ts,
                    "sender_uid": r_uid,
                    "snippet": r_snippet,
                }
                segments.append(
                    {
                        "type": "reply",
                        "reply_seq": rseq or reply_to_seq,
                        "reply_uid": r_uid,
                        "reply_time": r_ts,
                        "snippet": r_snippet,
                    }
                )

            elif etype == 8:  # Gray tip / System / Recall / Poke
                tip_txt = _parse_gtip_text(elem_fields, fmap)
                segments.append({"type": "system", "subtype": get_int(fmap, 45003), "text": tip_txt})
                text_parts.append(tip_txt)

            elif etype == 9:  # Wallet / Red packet
                sub_bytes = get_bytes(fmap, 48403)
                title = ""
                notice = ""
                label = "[QQ红包]"
                if sub_bytes:
                    sm = to_first_map(parse_wire(sub_bytes))
                    title = get_str(sm, 48443)
                    notice = get_str(sm, 48444)
                    label = get_str(sm, 48448) or (f"[QQ红包]{title}" if title else "[QQ红包]")
                segments.append({"type": "wallet", "title": title, "notice": notice, "label": label})
                text_parts.append(label)

            elif etype == 10:  # Ark JSON / Multi-forward
                ark_raw = get_str(fmap, 47901)
                ark_seg = _parse_ark_json(ark_raw)
                segments.append(ark_seg)
                if ark_seg["type"] == "forward":
                    lines = ark_seg.get("preview_lines") or []
                    summary = f"[合并转发: {ark_seg['title']}] " + " | ".join(lines[:3])
                    text_parts.append(summary.strip())
                else:
                    text_parts.append(ark_seg.get("prompt") or ark_seg.get("title") or "[卡片消息]")

            elif etype == 11:  # MarketFace / Store sticker
                pkg_id = get_int(fmap, 80810)
                emoji_id = get_bytes(fmap, 80903).hex().lower() or get_str(fmap, 80824)
                label = get_str(fmap, 80900) or "[商城表情]"
                width = get_int(fmap, 80909)
                height = get_int(fmap, 80910)
                seg_idx = len(segments)
                segments.append(
                    {
                        "type": "marketface",
                        "package_id": pkg_id,
                        "emoji_id": emoji_id,
                        "label": label,
                        "width": width,
                        "height": height,
                        "rel_path": "",
                    }
                )
                media_refs.append(
                    MediaRef(
                        media_type="emoji",
                        md5=emoji_id,
                        package_id=pkg_id,
                        emoji_id=emoji_id,
                        width=width,
                        height=height,
                        segment_index=seg_idx,
                    )
                )
                has_media |= MEDIA_BIT_EMOJI
                text_parts.append(label)

            elif etype == 21:  # AV call
                txt = get_str(fmap, 48153) or get_str(fmap, 48157) or "[音视频通话]"
                segments.append({"type": "av_call", "text": txt})
                text_parts.append(txt)

            else:
                strs = [
                    s for _, s in extract_printable_strings(outer.value, max_depth=2)
                    if not s.startswith(("nt_", "u_")) and len(s) <= 200
                ]
                fallback = strs[0] if strs else f"[未识别消息 elem={etype}]"
                segments.append({"type": "unknown", "elem_type": etype, "text": fallback})
                text_parts.append(fallback)

    # Enrich reply preview from 40900 if present
    cache_preview = _parse_40900_reply_cache(blob_40900)
    if cache_preview:
        if reply_preview:
            for k, v in cache_preview.items():
                if v and not reply_preview.get(k):
                    reply_preview[k] = v
        else:
            reply_preview = cache_preview
        if cache_preview.get("seq") and not reply_to_seq:
            reply_to_seq = int(cache_preview["seq"])

    reactions = _parse_40062_reactions(blob_40062)

    # Determine normalized primary msg_type
    non_reply_types = [s["type"] for s in segments if s["type"] != "reply"]
    if not segments:
        msg_type = "system"
    elif all(t == "system" for t in non_reply_types):
        msg_type = "system"
    elif reply_to_seq or any(s["type"] == "reply" for s in segments):
        msg_type = "reply"
    elif len(set(non_reply_types)) == 1:
        t0 = non_reply_types[0]
        msg_type = "emoji" if t0 in ("emoji", "marketface", "face") else ("text" if t0 == "at" else t0)
    elif set(non_reply_types).issubset({"text", "at", "face"}):
        msg_type = "text"
    else:
        msg_type = "mixed"

    plain_text = "".join(text_parts).strip()
    return ParsedMessage(
        msg_type=msg_type,
        plain_text=plain_text,
        segments=segments,
        media_refs=media_refs,
        has_media=has_media,
        reply_to_seq=reply_to_seq,
        reply_preview=reply_preview,
        reactions=reactions,
    )
