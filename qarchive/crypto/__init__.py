"""NTQQ read-only key extraction and streaming decryption."""

from .ntqq_decrypt import (
    DEFAULT_TARGET_DBS,
    DecryptResult,
    collect_db_salts,
    decrypt_db_file,
    decrypt_directory,
    extract_keys,
    verify_key_hmac,
)

__all__ = [
    "DEFAULT_TARGET_DBS",
    "DecryptResult",
    "collect_db_salts",
    "decrypt_db_file",
    "decrypt_directory",
    "extract_keys",
    "verify_key_hmac",
]
