"""Portable one-click launcher for QArchive (used as PyInstaller EXE entry point)."""

from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser


def _find_available_port(host: str, preferred: int, max_tries: int = 25) -> int:
    for port in range(preferred, preferred + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((host, port))
                return port
            except OSError:
                continue
    return preferred


def _open_browser_when_ready(url: str, health_url: str, timeout_sec: float = 15.0) -> None:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(health_url, timeout=1.0) as resp:
                if resp.status == 200:
                    break
        except Exception:
            time.sleep(0.25)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main(argv: list[str] | None = None) -> None:
    args_in = sys.argv[1:] if argv is None else argv

    # Hidden internal helper mode for frozen PyInstaller native folder/file dialog
    if "--internal-pick-path" in args_in:
        from qarchive.api.app import run_tk_picker_from_stdin

        run_tk_picker_from_stdin()
        return

    if os.name == "nt":
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    ap = argparse.ArgumentParser(
        prog="QArchive",
        description="QArchive · QQ 群聊记忆档案馆（纯本地离线版）",
    )
    ap.add_argument("--host", default="127.0.0.1", help="监听地址（默认仅本机 127.0.0.1）")
    ap.add_argument("--port", type=int, default=8765, help="首选端口（被占用时自动顺延）")
    ap.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    ap.add_argument("--demo", action="store_true", help="自动生成一份匿名演示群聊用于体验")
    args = ap.parse_args(args_in)

    from qarchive import __version__
    from qarchive.api import create_app
    from qarchive.config import get_data_dir

    data_dir = get_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)

    if args.demo:
        from qarchive.demo import create_demo_archive

        demo_dir = create_demo_archive()
        print(f"已准备演示群聊归档: {demo_dir}")

    port = _find_available_port(args.host, args.port)
    url = f"http://{args.host}:{port}"
    health_url = f"{url}/api/health"

    print("=" * 60)
    print(f"  QArchive v{__version__} · QQ 群聊记忆档案馆")
    print("  作者：地橘子不爱吃橘子 (QQ: 318578587)")
    print("=" * 60)
    print(f"  本地访问地址 : {url}")
    print(f"  数据保存目录 : {data_dir}")
    print("  安全提示     : 仅监听本机 127.0.0.1，所有聊天数据均留在本地")
    print("  退出方式     : 直接关闭此窗口，或按 Ctrl+C")
    print("=" * 60, flush=True)

    if not args.no_browser:
        threading.Thread(
            target=_open_browser_when_ready,
            args=(url, health_url),
            daemon=True,
        ).start()

    import uvicorn

    app = create_app()
    uvicorn.run(app, host=args.host, port=port, log_level="warning")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        print(f"\n[启动失败] {exc}", file=sys.stderr)
        if getattr(sys, "frozen", False) and sys.stdin and sys.stdin.isatty():
            input("按回车键退出...")
        raise
