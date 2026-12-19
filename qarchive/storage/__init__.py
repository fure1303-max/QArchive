"""Self-contained SQLite + FTS5 archive storage and multi-source importer."""

from .importer import GroupSummary, ImportReport, build_or_merge_archive, list_available_groups
from .schema import SCHEMA_VERSION, init_archive_db
from .tokenizer import build_fts_query, segment_for_fts

__all__ = [
    "GroupSummary",
    "ImportReport",
    "SCHEMA_VERSION",
    "build_or_merge_archive",
    "build_fts_query",
    "init_archive_db",
    "list_available_groups",
    "segment_for_fts",
]
