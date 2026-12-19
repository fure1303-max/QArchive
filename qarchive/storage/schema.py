"""SQLite + FTS5 schema definition for self-contained QArchive packages."""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA_VERSION = 1

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS archive_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedup_key TEXT NOT NULL UNIQUE,
    group_id INTEGER NOT NULL,
    msg_seq INTEGER NOT NULL DEFAULT 0,
    msg_random INTEGER NOT NULL DEFAULT 0,
    timestamp INTEGER NOT NULL DEFAULT 0,
    date_day TEXT NOT NULL DEFAULT '',
    sender_uin INTEGER NOT NULL DEFAULT 0,
    sender_uid TEXT NOT NULL DEFAULT '',
    sender_name_snapshot TEXT NOT NULL DEFAULT '',
    msg_type TEXT NOT NULL DEFAULT 'text',
    plain_text TEXT NOT NULL DEFAULT '',
    segments_json TEXT NOT NULL DEFAULT '[]',
    reply_to_seq INTEGER NOT NULL DEFAULT 0,
    reply_preview_json TEXT,
    reactions_json TEXT,
    has_media INTEGER NOT NULL DEFAULT 0,
    source_tag TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_messages_time
    ON messages(timestamp, msg_seq, id);
CREATE INDEX IF NOT EXISTS idx_messages_sender_time
    ON messages(sender_uin, timestamp, id);
CREATE INDEX IF NOT EXISTS idx_messages_day
    ON messages(date_day, timestamp);
CREATE INDEX IF NOT EXISTS idx_messages_seq
    ON messages(msg_seq);
CREATE INDEX IF NOT EXISTS idx_messages_reply_seq
    ON messages(reply_to_seq) WHERE reply_to_seq > 0;
CREATE INDEX IF NOT EXISTS idx_messages_type_time
    ON messages(msg_type, timestamp);

-- Contentless FTS5 table keyed by rowid == messages.id for compact, millisecond search
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    content_segmented,
    content='',
    tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS members (
    uin INTEGER PRIMARY KEY,
    uid TEXT NOT NULL DEFAULT '',
    latest_nick TEXT NOT NULL DEFAULT '',
    latest_card TEXT NOT NULL DEFAULT '',
    role INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 0,
    custom_alias TEXT NOT NULL DEFAULT '',
    custom_tags_json TEXT NOT NULL DEFAULT '[]',
    custom_avatar_path TEXT NOT NULL DEFAULT '',
    custom_avatar_source TEXT NOT NULL DEFAULT '',
    custom_avatar_updated_at INTEGER NOT NULL DEFAULT 0,
    cached_avatar_path TEXT NOT NULL DEFAULT '',
    cached_avatar_source TEXT NOT NULL DEFAULT '',
    cached_avatar_updated_at INTEGER NOT NULL DEFAULT 0,
    avatar_override_enabled INTEGER NOT NULL DEFAULT 1,
    msg_count INTEGER NOT NULL DEFAULT 0,
    media_count INTEGER NOT NULL DEFAULT 0,
    first_seen_ts INTEGER NOT NULL DEFAULT 0,
    last_seen_ts INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_members_uid ON members(uid);
CREATE INDEX IF NOT EXISTS idx_members_msg_count ON members(msg_count DESC);

CREATE TABLE IF NOT EXISTS member_aliases (
    uin INTEGER NOT NULL,
    alias_name TEXT NOT NULL,
    first_ts INTEGER NOT NULL DEFAULT 0,
    last_ts INTEGER NOT NULL DEFAULT 0,
    use_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (uin, alias_name)
);

CREATE INDEX IF NOT EXISTS idx_member_aliases_name ON member_aliases(alias_name);

CREATE TABLE IF NOT EXISTS media_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    msg_id INTEGER NOT NULL,
    segment_index INTEGER NOT NULL DEFAULT 0,
    sender_uin INTEGER NOT NULL DEFAULT 0,
    timestamp INTEGER NOT NULL DEFAULT 0,
    date_day TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL,
    md5 TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL DEFAULT '',
    orig_rel_path TEXT NOT NULL DEFAULT '',
    thumb_rel_path TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    is_missing INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (msg_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_media_type_time ON media_assets(media_type, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_media_sender_type ON media_assets(sender_uin, media_type, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_media_msg_id ON media_assets(msg_id);
CREATE INDEX IF NOT EXISTS idx_media_md5 ON media_assets(md5);

CREATE TABLE IF NOT EXISTS daily_stats (
    date_day TEXT PRIMARY KEY,
    msg_count INTEGER NOT NULL DEFAULT 0,
    active_senders INTEGER NOT NULL DEFAULT 0,
    media_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#3b82f6',
    created_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER,
    start_msg_id INTEGER NOT NULL,
    end_msg_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_start ON bookmarks(start_msg_id);
"""


def init_archive_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.executescript(SCHEMA_SQL)
    conn.execute(
        "INSERT OR IGNORE INTO archive_meta(key, value) VALUES ('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    conn.commit()
    return conn
