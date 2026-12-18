"""
ColorSense FastAPI Backend
==========================
Serves the single-page frontend and provides the /ws WebSocket endpoint for
real-time, in-memory object segmentation and dominant color extraction.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import logging
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.vision import ColorSession, VisionEngine, decode_base64_frame

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("colorsense.api")

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"

vision_engine: VisionEngine | None = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Load the YOLOv8n-seg model once on startup."""
    global vision_engine
    device_pref = os.getenv("COLORSENSE_DEVICE", "cpu")
    vision_engine = await asyncio.to_thread(VisionEngine, device_pref)
    yield
    vision_engine = None


app = FastAPI(title="ColorSense", version="1.0.0", lifespan=lifespan)

allowed_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "*").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health_check() -> dict[str, Any]:
    """Simple readiness probe."""
    return {
        "status": "ok",
        "model_loaded": vision_engine is not None,
        "device": vision_engine.device if vision_engine else None,
    }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    """
    Bidirectional WebSocket channel for streaming webcam frames and calibration commands.
    All image decoding and inference happen strictly in memory.
    """
    await websocket.accept()
    session = ColorSession()

    if vision_engine is None:
        await websocket.send_json({"type": "error", "message": "Vision model is still initializing."})
        await websocket.close(code=1013)
        return

    await websocket.send_json({"type": "ready", "device": vision_engine.device})

    try:
        while True:
            payload = await websocket.receive_json()
            msg_type = payload.get("type", "frame")

            if msg_type == "reset_scan":
                session.reset_scan()
                await websocket.send_json({"type": "scan_reset"})
                continue

            if msg_type == "reset_calibration":
                session.reset_calibration()
                await websocket.send_json({
                    "type": "calibration_result",
                    "ok": True,
                    "source": "none",
                    "gains": [1.0, 1.0, 1.0],
                    "message": "Calibration reset to default.",
                })
                continue

            image_data = payload.get("image", "")
            frame = await asyncio.to_thread(decode_base64_frame, image_data)
            if frame is None:
                await websocket.send_json({
                    "type": "frame_error",
                    "message": "Could not decode frame.",
                })
                continue

            if msg_type == "baseline":
                res = await asyncio.to_thread(session.estimate_baseline, frame)
                await websocket.send_json({"type": "baseline_result", **res})
                continue

            if msg_type == "calibrate_white":
                res = await asyncio.to_thread(session.calibrate_white_paper, frame)
                await websocket.send_json({"type": "calibration_result", **res})
                continue

            # Standard live detection + proximity + color extraction frame
            analysis = await asyncio.to_thread(session.analyze_frame, vision_engine, frame)
            await websocket.send_json({"type": "analysis", **analysis})

    except WebSocketDisconnect:
        logger.debug("WebSocket client disconnected.")
    except Exception as exc:
        logger.exception("Unexpected error in /ws handler: %s", exc)
        try:
            await websocket.send_json({"type": "error", "message": "Internal vision processing error."})
        except Exception:
            pass


# Serve frontend/index.html, style.css, and app.js at root after API/WS routes
app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
