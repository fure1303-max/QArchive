"""Generate a 100% synthetic, privacy-safe demo archive for trying QArchive or open-source screenshots."""

from __future__ import annotations

import datetime
import hashlib
import io
import json
import random
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw

from qarchive.config import get_archives_dir
from qarchive.storage.schema import init_archive_db
from qarchive.storage.tokenizer import segment_for_fts

DEMO_GROUP_ID = 100001
DEMO_GROUP_NAME = "星际茶话会（演示群）"

_DEMO_MEMBERS: List[Tuple[int, str, str, str, int, Tuple[int, int, int]]] = [
    (10000001, "u_demo_01", "橘子汽水", "群主·橘子汽水", 3, (255, 138, 43)),
    (10000002, "u_demo_02", "星尘旅人", "熬夜写代码的星尘", 4, (59, 130, 246)),
    (10000003, "u_demo_03", "烤地瓜博士", "地瓜研究院院长", 3, (234, 88, 12)),
    (10000004, "u_demo_04", "深海蓝鲸", "摸鱼达人蓝鲸", 4, (14, 165, 233)),
    (10000005, "u_demo_05", "抹茶拿铁", "周末摄影师抹茶", 4, (16, 185, 129)),
    (10000006, "u_demo_06", "电子仓鼠", "表情包收藏家", 4, (168, 85, 247)),
    (10000007, "u_demo_07", "北极光猫", "凌晨三点半猫猫", 4, (236, 72, 153)),
    (10000008, "u_demo_08", "云端漫步", "美食探店小云", 4, (245, 158, 11)),
    (10000009, "u_demo_09", "像素骑士", "retro游戏玩家", 4, (99, 102, 241)),
    (10000010, "u_demo_10", "晴空风铃", "早八人风铃", 4, (20, 184, 166)),
]

_CHAT_LINES = [
    "大家周末有没有想去公园野餐的？天气预报说周六大晴天！",
    "算我一个！我可以带相机帮大家拍合照",
    "刚烤完一盘蛋挞，香迷糊了，可惜群里发不了味道",
    "凌晨两点还有人没睡吗，今天这个 bug 终于修好了哈哈",
    "推荐一部昨晚刚看完的科幻电影，配乐绝了",
    "有人试过新出的那家拉面店吗？听说汤底很浓郁",
    "刚下完一场雷阵雨，晚霞直接变成紫粉色了！",
    "笑死，今天差点把咖啡当酱油倒进碗里",
    "这周连着加班三天，周五晚上必须约一顿火锅回血",
    "大家平时都用什么工具整理老照片和聊天记录呀",
    "刚刚翻到两年前一起去爬山的照片，时间过得真快",
    "早安各位！今天也要元气满满（先喝杯冰美式续命）",
    "太真实了，每次说十一点前睡，结果一点半还在刷手机",
    "分享一个小技巧：快捷键配合关键词搜索效率翻倍",
    "今晚月色超亮，路过江边散步吹风太舒服了",
    "哈哈哈哈哈这个反转我完全没料到",
    "求一张刚才那个猫猫表情包原图！太魔性了",
    "明天记得带伞，预报说下午会有阵雨",
    "新买的机械键盘到了，打字声音清脆得停不下来",
    "祝群里今天过生日的小伙伴生日快乐！🎂",
]

_REPLY_LINES = [
    "我也去我也去！带两箱气泡水过去",
    "太强了吧，膜拜大佬！",
    "哈哈哈哈确实，我上次也干过一模一样的事",
    "求店名！周末正好去附近逛逛",
    "确实好看，已经存下来当壁纸了",
    "快睡吧夜猫子，注意保重头发",
    "+1，举双手赞成！",
    "已经收藏到名场面了，年底拿出来回顾",
]


def _make_avatar_webp(color: Tuple[int, int, int], seed: int) -> bytes:
    img = Image.new("RGBA", (160, 160), (*color, 255))
    draw = ImageDraw.Draw(img)
    r, g, b = color
    lighter = (min(255, r + 45), min(255, g + 45), min(255, b + 45), 140)
    darker = (max(0, r - 35), max(0, g - 35), max(0, b - 35), 120)
    draw.ellipse((20 + (seed % 15), 15, 145, 140), fill=lighter)
    draw.ellipse((45, 50, 115, 120), fill=darker)
    draw.ellipse((55, 58, 72, 75), fill=(255, 255, 255, 235))
    draw.ellipse((88, 58, 105, 75), fill=(255, 255, 255, 235))
    draw.arc((58, 76, 102, 108), start=15, end=165, fill=(255, 255, 255, 240), width=5)
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=88)
    return buf.getvalue()


def _make_demo_image(kind: str, idx: int) -> Tuple[bytes, int, int]:
    palettes = [
        ((38, 102, 207), (125, 211, 252), (254, 240, 138)),
        ((234, 88, 12), (251, 146, 60), (254, 215, 170)),
        ((16, 185, 129), (110, 231, 183), (236, 253, 245)),
        ((139, 92, 246), (244, 114, 182), (253, 242, 248)),
        ((14, 116, 144), (56, 189, 248), (224, 242, 254)),
    ]
    c1, c2, c3 = palettes[idx % len(palettes)]
    if kind == "emoji":
        w, h = 180, 180
        img = Image.new("RGB", (w, h), (248, 250, 252))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((14, 14, w - 14, h - 14), radius=28, fill=c2, outline=c1, width=4)
        d.ellipse((52, 58, 74, 80), fill=(30, 41, 59))
        d.ellipse((106, 58, 128, 80), fill=(30, 41, 59))
        d.arc((58, 86, 122, 132), start=10, end=170, fill=(30, 41, 59), width=6)
    else:
        w, h = 480, 320
        img = Image.new("RGB", (w, h), c1)
        d = ImageDraw.Draw(img)
        for y in range(h):
            t = y / max(1, h - 1)
            row_col = (
                int(c1[0] * (1 - t) + c2[0] * t),
                int(c1[1] * (1 - t) + c2[1] * t),
                int(c1[2] * (1 - t) + c2[2] * t),
            )
            d.line([(0, y), (w, y)], fill=row_col)
        d.ellipse((w - 130, 34, w - 46, 118), fill=c3)
        d.polygon([(0, h), (140, 175), (290, h)], fill=(c1[0] // 2, c1[1] // 2, c1[2] // 2))
        d.polygon([(190, h), (350, 145), (w, h)], fill=(c1[0] // 3, c1[1] // 3, c1[2] // 3))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue(), w, h


def create_demo_archive(
    archive_dir: Optional[Path] = None,
    overwrite: bool = False,
    message_count: int = 260,
) -> Path:
    """Create a self-contained synthetic demo archive ready for instant browsing."""
    target_dir = (archive_dir or (get_archives_dir() / f"demo_{DEMO_GROUP_ID}")).resolve()
    db_path = target_dir / "archive.db"
    if db_path.is_file() and not overwrite:
        return target_dir

    if target_dir.exists() and overwrite:
        import shutil

        shutil.rmtree(target_dir)

    target_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(20260101)
    conn = init_archive_db(db_path)

    now = int(time.time())
    start_ts = now - 88 * 86400

    # Prepare cached demo avatars (pure local files, zero network calls)
    avatar_dir = target_dir / "avatars" / "cached"
    avatar_dir.mkdir(parents=True, exist_ok=True)
    for idx, (uin, uid, nick, card, role, color) in enumerate(_DEMO_MEMBERS):
        av_path = avatar_dir / f"{uin}.webp"
        av_path.write_bytes(_make_avatar_webp(color, idx))
        conn.execute(
            """
            INSERT INTO members (
                uin, uid, latest_nick, latest_card, role, level,
                cached_avatar_path, cached_avatar_source, cached_avatar_updated_at,
                first_seen_ts, last_seen_ts
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'demo', ?, ?, ?)
            """,
            (uin, uid, nick, card, role, 30 + idx * 6, f"avatars/cached/{uin}.webp", now, start_ts, now),
        )
        conn.execute(
            "INSERT INTO member_aliases (uin, alias_name, first_ts, last_ts, use_count) VALUES (?, ?, ?, ?, ?)",
            (uin, card, start_ts, now, 18 + idx * 3),
        )
        if idx % 2 == 0:
            conn.execute(
                "INSERT INTO member_aliases (uin, alias_name, first_ts, last_ts, use_count) VALUES (?, ?, ?, ?, ?)",
                (uin, f"{nick}（旧名片）", start_ts, start_ts + 20 * 86400, 6 + idx),
            )

    # Pre-generate 12 demo images & 8 demo stickers
    demo_assets: Dict[str, List[Tuple[str, str, str, int, int, int]]] = {"image": [], "emoji": []}
    for kind, count in (("image", 12), ("emoji", 8)):
        sub = "images" if kind == "image" else "emojis"
        out_dir = target_dir / "media" / sub / "demo"
        out_dir.mkdir(parents=True, exist_ok=True)
        for i in range(count):
            raw, w, h = _make_demo_image(kind, i)
            md5 = hashlib.md5(raw).hexdigest()
            fname = f"{md5}.png"
            (out_dir / fname).write_bytes(raw)
            rel = f"media/{sub}/demo/{fname}"
            demo_assets[kind].append((md5, fname, rel, len(raw), w, h))

    # Generate chronologically ordered messages with natural bursts + late-night activity
    timestamps: List[int] = []
    for i in range(message_count):
        day_offset = int((i / max(1, message_count - 1)) * 87)
        # Create two lively peak days
        if 90 <= i < 116:
            day_offset = 32
        elif 180 <= i < 208:
            day_offset = 65
        base_day = datetime.datetime.fromtimestamp(start_ts + day_offset * 86400)
        hour = rng.choices(
            list(range(24)),
            weights=[9, 7, 5, 2, 1, 1, 1, 3, 5, 7, 8, 9, 10, 8, 8, 9, 10, 11, 13, 15, 18, 20, 18, 14],
            k=1,
        )[0]
        dt = base_day.replace(hour=hour, minute=rng.randint(0, 59), second=rng.randint(0, 59))
        timestamps.append(int(dt.timestamp()))
    timestamps.sort()

    inserted_rows: List[Tuple[int, int, int, str, str]] = []  # (msg_id, msg_seq, uin, card, plain)
    member_weights = [22, 18, 15, 13, 12, 11, 9, 8, 6, 5]

    for idx, ts in enumerate(timestamps):
        msg_seq = 10000 + idx
        uin, uid, nick, card, _role, _col = rng.choices(_DEMO_MEMBERS, weights=member_weights, k=1)[0]
        date_day = datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")

        roll = rng.random()
        segments: List[Dict[str, Any]] = []
        media_items: List[Tuple[str, str, str, str, int, int, int]] = []
        has_media = 0
        reply_to_seq = 0
        reply_preview = None
        reactions: List[Dict[str, Any]] = []
        msg_type = "text"
        plain_text = ""

        if roll < 0.04:
            msg_type = "system"
            target_card = rng.choice(_DEMO_MEMBERS)[3]
            plain_text = f"{card} 拍了拍 {target_card} 的肩膀"
            segments = [{"type": "system", "subtype": 1, "text": plain_text}]
        elif roll < 0.07:
            msg_type = "wallet"
            title = rng.choice(["周五快乐！", "庆祝项目上线", "抢个好彩头"])
            plain_text = f"[QQ红包]{title}"
            segments = [{"type": "wallet", "title": title, "notice": "查看红包", "label": plain_text}]
        elif roll < 0.17:
            kind = "image" if roll < 0.12 else "emoji"
            msg_type = kind
            md5, fname, rel, sz, w, h = rng.choice(demo_assets[kind])
            segments = [
                {
                    "type": kind,
                    "md5": md5,
                    "file_name": fname,
                    "size": sz,
                    "width": w,
                    "height": h,
                    "rel_path": rel,
                    "thumb_rel_path": rel,
                }
            ]
            has_media = 1 if kind == "image" else 2
            plain_text = "[图片]" if kind == "image" else "[动画表情]"
            media_items.append((kind, md5, fname, rel, sz, w, h))
        elif roll < 0.40 and inserted_rows:
            msg_type = "reply"
            ref_id, ref_seq, ref_uin, ref_card, ref_text = rng.choice(inserted_rows[-12:])
            if ref_uin == uin and len(inserted_rows) > 1:
                ref_id, ref_seq, ref_uin, ref_card, ref_text = inserted_rows[-2]
            reply_to_seq = ref_seq
            body = rng.choice(_REPLY_LINES)
            reply_preview = {
                "seq": ref_seq,
                "sender_uin": ref_uin,
                "sender_name": ref_card,
                "snippet": ref_text[:80],
            }
            segments = [
                {"type": "reply", "reply_seq": ref_seq, "snippet": ref_text[:80]},
                {"type": "at", "at_type": 2, "uin": ref_uin, "text": f"@{ref_card} "},
                {"type": "text", "text": body},
            ]
            plain_text = f"@{ref_card} {body}"
        else:
            body = rng.choice(_CHAT_LINES)
            segments = [{"type": "text", "text": body}]
            plain_text = body
            if rng.random() < 0.14:
                reactions = [{"emoji_id": "128077", "emoji_type": 2, "count": rng.randint(1, 5)}]

        cur = conn.execute(
            """
            INSERT INTO messages (
                dedup_key, group_id, msg_seq, msg_random, timestamp, date_day,
                sender_uin, sender_uid, sender_name_snapshot, msg_type, plain_text,
                segments_json, reply_to_seq, reply_preview_json, reactions_json,
                has_media, source_tag
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'demo')
            """,
            (
                f"demo:{DEMO_GROUP_ID}:{msg_seq}",
                DEMO_GROUP_ID,
                msg_seq,
                idx + 1,
                ts,
                date_day,
                uin,
                uid,
                card,
                msg_type,
                plain_text,
                json.dumps(segments, ensure_ascii=False),
                reply_to_seq,
                json.dumps(reply_preview, ensure_ascii=False) if reply_preview else None,
                json.dumps(reactions, ensure_ascii=False) if reactions else None,
                has_media,
            ),
        )
        mid = int(cur.lastrowid)
        conn.execute(
            "INSERT INTO messages_fts(rowid, content_segmented) VALUES (?, ?)",
            (mid, segment_for_fts(plain_text)),
        )
        for kind, md5, fname, rel, sz, w, h in media_items:
            conn.execute(
                """
                INSERT INTO media_assets (
                    msg_id, segment_index, sender_uin, timestamp, date_day,
                    media_type, md5, file_name, orig_rel_path, thumb_rel_path,
                    file_size, duration_sec, width, height, is_missing
                ) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0)
                """,
                (mid, uin, ts, date_day, kind, md5, fname, rel, rel, sz, w, h),
            )
        inserted_rows.append((mid, msg_seq, uin, card, plain_text))

    # Recompute stats & member counts
    conn.execute(
        """
        UPDATE members SET
            msg_count = (SELECT COUNT(*) FROM messages m WHERE m.sender_uin = members.uin),
            media_count = (SELECT COUNT(*) FROM media_assets ma WHERE ma.sender_uin = members.uin AND ma.is_missing = 0),
            first_seen_ts = COALESCE((SELECT MIN(timestamp) FROM messages m WHERE m.sender_uin = members.uin), first_seen_ts),
            last_seen_ts = COALESCE((SELECT MAX(timestamp) FROM messages m WHERE m.sender_uin = members.uin), last_seen_ts)
        """
    )
    conn.execute(
        """
        INSERT INTO daily_stats (date_day, msg_count, active_senders, media_count)
        SELECT date_day, COUNT(*), COUNT(DISTINCT sender_uin),
               SUM(CASE WHEN has_media > 0 THEN 1 ELSE 0 END)
        FROM messages WHERE date_day != '' GROUP BY date_day
        """
    )

    # Seed 2 sample collections & 3 sample bookmarks
    c1 = conn.execute(
        "INSERT INTO collections (name, description, color, created_at) VALUES (?, ?, ?, ?)",
        ("爆笑名场面", "群里让人笑出眼泪的经典瞬间", "#0099FF", now),
    ).lastrowid
    c2 = conn.execute(
        "INSERT INTO collections (name, description, color, created_at) VALUES (?, ?, ?, ?)",
        ("周末约饭计划", "说走就走的野餐与火锅记录", "#10B981", now),
    ).lastrowid
    n_rows = len(inserted_rows)
    if n_rows >= 3:
        sample_bms = [
            (c1, inserted_rows[int(n_rows * 0.15)][0], "深夜修完 Bug 的狂欢", "难忘的通宵调试纪念", ["深夜", "高光"]),
            (c2, inserted_rows[int(n_rows * 0.50)][0], "周六公园野餐大合影", "大晴天大家全员到齐", ["野餐", "周末"]),
            (c1, inserted_rows[int(n_rows * 0.80)][0], "咖啡当酱油名场面", "笑了一整周的经典语录", ["爆笑", "日常"]),
        ]
    else:
        sample_bms = []
    for cid, mid, title, note, tags in sample_bms:
        conn.execute(
            """
            INSERT INTO bookmarks (collection_id, start_msg_id, end_msg_id, title, note, tags_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (cid, mid, mid, title, note, json.dumps(tags, ensure_ascii=False), now),
        )

    iso_now = datetime.datetime.now().isoformat(timespec="seconds")
    meta_rows = [
        ("group_id", str(DEMO_GROUP_ID)),
        ("group_name", DEMO_GROUP_NAME),
        ("total_messages", str(len(inserted_rows))),
        ("first_ts", str(timestamps[0])),
        ("last_ts", str(timestamps[-1])),
        ("created_at", iso_now),
        ("updated_at", iso_now),
        ("sources_json", json.dumps(["demo"], ensure_ascii=False)),
    ]
    conn.executemany(
        "INSERT OR REPLACE INTO archive_meta (key, value) VALUES (?, ?)",
        meta_rows,
    )
    conn.commit()
    conn.close()
    return target_dir
