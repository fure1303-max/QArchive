# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification for QArchive Windows portable distribution."""

from pathlib import Path
from PyInstaller.utils.hooks import (
    collect_all,
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

ROOT = Path(SPECPATH).resolve()

datas = [
    (str(ROOT / "web" / "dist"), "web/dist"),
]
binaries = []
hiddenimports = [
    "qarchive",
    "multipart",
    "python_multipart",
    "httpx",
    "httpcore",
    "anyio",
    "h11",
    "tkinter",
    "tkinter.filedialog",
]

for pkg in ("jieba", "pysilk", "cryptography"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

for pkg in ("uvicorn", "fastapi", "starlette", "pydantic", "qarchive"):
    hiddenimports += collect_submodules(pkg)

a = Analysis(
    [str(ROOT / "qarchive" / "launcher.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=sorted(set(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["pytest", "IPython", "matplotlib", "scipy", "numpy", "pandas"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="QArchive",
    icon=str(ROOT / "qarchive" / "assets" / "qarchive.ico"),
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="QArchive",
)
