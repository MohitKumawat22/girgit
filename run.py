"""
ColorSense Launcher
===================
Starts the FastAPI backend on http://localhost:8000 and automatically opens
the default web browser once the server is ready.

Usage:
    python run.py           # Run on CPU (default)
    python run.py --gpu     # Use CUDA/MPS GPU if available
"""

from __future__ import annotations

import argparse
import os
import socket
import threading
import time
import webbrowser

import uvicorn


def wait_and_open_browser(host: str, port: int, timeout: float = 45.0) -> None:
    """Poll the local TCP port until Uvicorn is listening, then open the browser."""
    url = f"http://localhost:{port}"
    deadline = time.monotonic() + timeout

    while time.monotonic() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.5):
                webbrowser.open(url)
                return
        except OSError:
            time.sleep(0.25)

    # Fallback: open even if startup took longer than expected
    webbrowser.open(url)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Start the ColorSense local app.")
    parser.add_argument(
        "--gpu",
        action="store_true",
        help="Run YOLOv8n-seg inference on GPU (CUDA/MPS) instead of CPU.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8000,
        help="Local port to serve ColorSense on (default: 8000).",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Start the server without opening a browser window automatically.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    host = "127.0.0.1"

    # Pass device preference to the FastAPI app via environment variable
    os.environ["COLORSENSE_DEVICE"] = "gpu" if args.gpu else "cpu"

    if not args.no_browser:
        threading.Thread(
            target=wait_and_open_browser,
            args=(host, args.port),
            daemon=True,
        ).start()

    print(f"Starting ColorSense on http://localhost:{args.port} (device={os.environ['COLORSENSE_DEVICE']})")
    uvicorn.run(
        "backend.main:app",
        host=host,
        port=args.port,
        log_level="info",
        ws_max_size=4 * 1024 * 1024,
    )


if __name__ == "__main__":
    main()
