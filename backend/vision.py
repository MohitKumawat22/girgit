"""
ColorSense Vision Pipeline
==========================
Processes in-memory webcam frames using Ultralytics YOLOv8n-seg for instance
segmentation and OpenCV/NumPy/scikit-learn for LAB-space KMeans dominant color
extraction with multi-frame median smoothing and white-balance correction.
"""

from __future__ import annotations

import base64
from collections import deque
from dataclasses import dataclass, field
import logging
import math
from typing import Any

import cv2
import numpy as np
from sklearn.cluster import KMeans
import torch
from ultralytics import YOLO

logger = logging.getLogger("colorsense.vision")

PROXIMITY_APPROACHING = 0.09
PROXIMITY_CLOSE = 0.28
SMOOTH_WINDOW = 3
MAX_KMEANS_SAMPLES = 2000

# Static room/background classes ignored unless explicitly held centered as a same-color close-up
IGNORED_SCENE_CLASSES = {
    "person",
    "chair",
    "couch",
    "bed",
    "dining table",
    "toilet",
    "tv",
    "sink",
    "refrigerator",
    "bench",
}


def decode_base64_frame(image_payload: str) -> np.ndarray | None:
    """Decode a base64-encoded JPEG data URL or raw base64 string into a BGR ndarray."""
    if not image_payload:
        return None

    encoded = image_payload.split(",", 1)[1] if "," in image_payload else image_payload
    try:
        raw_bytes = base64.b64decode(encoded, validate=False)
    except Exception:
        return None

    if not raw_bytes:
        return None

    buffer = np.frombuffer(raw_bytes, dtype=np.uint8)
    frame = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    return frame


def resolve_torch_device(preference: str) -> str:
    """Resolve 'cpu' or 'gpu' preference to a concrete PyTorch device string."""
    if preference.lower() == "gpu":
        if torch.cuda.is_available():
            return "cuda"
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
        logger.warning("--gpu requested, but no CUDA or MPS device was found. Falling back to CPU.")
    return "cpu"


class VisionEngine:
    """Holds the shared YOLOv8n-seg model instance across WebSocket sessions."""

    def __init__(self, device_preference: str = "cpu", model_name: str = "yolov8n-seg.pt") -> None:
        self.device = resolve_torch_device(device_preference)
        logger.info("Loading %s on device=%s...", model_name, self.device)
        self.model = YOLO(model_name)

        # Warm up model with a tiny dummy tensor/image so the first webcam frame is snappy
        dummy = np.zeros((256, 256, 3), dtype=np.uint8)
        self.model.predict(dummy, device=self.device, verbose=False, imgsz=320)
        logger.info("YOLOv8n-seg model ready.")

    def predict(self, frame_bgr: np.ndarray) -> Any:
        """Run YOLOv8n-seg instance segmentation on a single BGR frame."""
        results = self.model.predict(
            frame_bgr,
            device=self.device,
            imgsz=640,
            conf=0.25,
            retina_masks=True,
            verbose=False,
        )
        return results[0] if results else None


@dataclass
class ColorSession:
    """Per-client state for calibration gains and 5-frame median color smoothing."""

    wb_gains: np.ndarray = field(default_factory=lambda: np.ones(3, dtype=np.float32))  # BGR gains
    calibration_source: str = "none"  # "none" | "baseline" | "paper"
    recent_rgbs: deque[tuple[int, int, int]] = field(default_factory=lambda: deque(maxlen=SMOOTH_WINDOW))
    searching_streak: int = 0

    def reset_scan(self) -> None:
        """Clear temporal smoothing history between distinct scans."""
        self.recent_rgbs.clear()
        self.searching_streak = 0

    def reset_calibration(self) -> None:
        """Reset white-balance gains back to unity."""
        self.wb_gains = np.ones(3, dtype=np.float32)
        self.calibration_source = "none"

    def estimate_baseline(self, frame_bgr: np.ndarray) -> dict[str, Any]:
        """
        Keep default white-balance neutral unless explicit white-paper calibration
        is run, applying only a very gentle clamp so colored room walls never tint objects.
        """
        h, w = frame_bgr.shape[:2]
        y0, y1 = int(h * 0.2), int(h * 0.8)
        x0, x1 = int(w * 0.2), int(w * 0.8)
        patch = frame_bgr[y0:y1, x0:x1].reshape(-1, 3)

        luminance = patch.mean(axis=1)
        valid = patch[(luminance > 40) & (luminance < 245)]
        if len(valid) < 50:
            self.wb_gains = np.ones(3, dtype=np.float32)
            self.calibration_source = "auto"
            return {"ok": True, "source": "auto", "gains": [1.0, 1.0, 1.0]}

        lab = cv2.cvtColor(valid.reshape(-1, 1, 3), cv2.COLOR_BGR2LAB).reshape(-1, 3)
        chroma = np.hypot(lab[:, 1].astype(np.float32) - 128.0, lab[:, 2].astype(np.float32) - 128.0)
        # Only estimate tint from genuinely neutral pixels (very low chroma)
        neutral_pixels = valid[chroma < 10.0]
        if len(neutral_pixels) < 80:
            self.wb_gains = np.ones(3, dtype=np.float32)
            self.calibration_source = "auto"
            return {"ok": True, "source": "auto", "gains": [1.0, 1.0, 1.0]}

        mean_bgr = neutral_pixels.mean(axis=0).astype(np.float32)
        gray_avg = float(mean_bgr.mean())
        if gray_avg < 35.0:
            self.wb_gains = np.ones(3, dtype=np.float32)
            self.calibration_source = "auto"
            return {"ok": True, "source": "auto", "gains": [1.0, 1.0, 1.0]}

        # Subtle [0.90, 1.10] guard prevents room tinting while preserving webcam AWB
        gains = np.clip(gray_avg / np.maximum(mean_bgr, 1.0), 0.90, 1.10).astype(np.float32)
        self.wb_gains = gains
        self.calibration_source = "baseline"
        return {
            "ok": True,
            "source": "baseline",
            "gains": [round(float(g), 3) for g in gains],
        }

    def calibrate_white_paper(self, frame_bgr: np.ndarray) -> dict[str, Any]:
        """
        Compute stronger per-channel white-balance gains from a white sheet of paper
        held up in front of the webcam under full white screen illumination.
        """
        h, w = frame_bgr.shape[:2]
        y0, y1 = int(h * 0.32), int(h * 0.68)
        x0, x1 = int(w * 0.32), int(w * 0.68)
        patch = frame_bgr[y0:y1, x0:x1].reshape(-1, 3).astype(np.float32)

        if len(patch) < 25:
            return {"ok": False, "message": "Frame too small to calibrate."}

        med = np.median(patch, axis=0)
        dists = np.linalg.norm(patch - med, axis=1)
        med_dist = float(np.median(dists))
        inliers = patch[dists <= max(20.0, med_dist * 2.5)]
        if len(inliers) < 20:
            inliers = patch

        mean_bgr = inliers.mean(axis=0)
        avg = float(mean_bgr.mean())
        if avg < 45.0:
            return {
                "ok": False,
                "message": "Paper reading was too dark. Hold white paper closer under brighter screen light.",
            }

        gains = np.clip(avg / np.maximum(mean_bgr, 1.0), 0.50, 2.00).astype(np.float32)
        self.wb_gains = gains
        self.calibration_source = "paper"
        return {
            "ok": True,
            "source": "paper",
            "gains": [round(float(g), 3) for g in gains],
            "message": "White-paper calibration applied.",
        }

    def analyze_frame(self, engine: VisionEngine, frame_bgr: np.ndarray) -> dict[str, Any]:
        """
        Ignore people and room clutter; detect either a centered held object or a
        uniform same-color surface approaching the camera, brighten via proximity,
        and extract the true color once proximity > 0.35 ('close' state).
        """
        h, w = frame_bgr.shape[:2]
        frame_area = float(h * w)
        result = engine.predict(frame_bgr)

        names = (result.names or {}) if result is not None else {}
        has_detections = (
            result is not None
            and result.boxes is not None
            and result.masks is not None
            and len(result.boxes) > 0
        )

        # 1. Build union mask of all 'person' detections so faces/hands are excluded
        person_mask = np.zeros((h, w), dtype=bool)
        if has_detections:
            classes = result.boxes.cls.cpu().numpy().astype(int)
            confs = result.boxes.conf.cpu().numpy()
            boxes_xyxy = result.boxes.xyxy.cpu().numpy()
            masks_tensor = result.masks.data.cpu().numpy()

            for idx, cls_id in enumerate(classes):
                cls_name = str(names.get(int(cls_id), "")).lower()
                if cls_name == "person" and idx < len(masks_tensor):
                    person_mask |= self._resize_mask(masks_tensor[idx], w, h)
        else:
            classes = np.empty((0,), dtype=int)
            confs = np.empty((0,), dtype=float)
            boxes_xyxy = np.empty((0, 4), dtype=float)
            masks_tensor = np.empty((0, h, w), dtype=float)

        # Central target zone (24% x 24% around frame center) where held objects appear
        cy0, cy1 = int(h * 0.38), int(h * 0.62)
        cx0, cx1 = int(w * 0.38), int(w * 0.62)
        center_zone_area = float(max(1, (cy1 - cy0) * (cx1 - cx0)))

        # 2. Pick the largest centered non-person/non-furniture YOLOv8 detection
        frame_cx, frame_cy = w / 2.0, h / 2.0
        half_diag = math.hypot(frame_cx, frame_cy) or 1.0

        yolo_candidate: dict[str, Any] | None = None
        best_score = -1.0

        for idx, cls_id in enumerate(classes):
            cls_name = str(names.get(int(cls_id), f"object_{cls_id}"))
            if cls_name.lower() in IGNORED_SCENE_CLASSES or idx >= len(masks_tensor):
                continue

            raw_mask = self._resize_mask(masks_tensor[idx], w, h)
            raw_area = int(raw_mask.sum())
            if raw_area == 0:
                continue

            # Subtract overlapping hands/person pixels so holding fingers are masked out
            clean_mask = raw_mask & (~person_mask)
            clean_area = int(clean_mask.sum())
            if clean_area < max(40, int(raw_area * 0.25)):
                clean_mask = raw_mask
                clean_area = raw_area

            # Ignore side/background objects that do not occupy the center target zone
            center_overlap = float(clean_mask[cy0:cy1, cx0:cx1].sum()) / center_zone_area
            if center_overlap < 0.20:
                continue

            x1, y1, x2, y2 = boxes_xyxy[idx]
            cx = (x1 + x2) / 2.0
            cy = (y1 + y2) / 2.0
            norm_dist = math.hypot(cx - frame_cx, cy - frame_cy) / half_diag

            score = (clean_area / frame_area) / (0.35 + norm_dist)
            if score > best_score:
                best_score = score
                yolo_candidate = {
                    "label": cls_name,
                    "confidence": float(confs[idx]),
                    "mask": clean_mask,
                    "area": clean_area,
                }

        # 3. Detect a uniform same-color surface filling the center of the camera
        uniform_candidate = self._detect_uniform_color_region(frame_bgr, person_mask)

        # Choose the strongest foreground candidate (same-color surface or centered object)
        chosen = yolo_candidate
        if uniform_candidate is not None:
            if chosen is None:
                chosen = uniform_candidate
            elif uniform_candidate["area"] > chosen["area"] * 1.15:
                chosen = {
                    "label": chosen["label"],
                    "confidence": max(chosen["confidence"], uniform_candidate["confidence"]),
                    "mask": uniform_candidate["mask"],
                    "area": uniform_candidate["area"],
                }

        if chosen is None:
            return self._searching_response()

        proximity = min(1.0, chosen["area"] / frame_area)
        label = chosen["label"]
        confidence = round(chosen["confidence"], 3)

        if proximity < PROXIMITY_APPROACHING:
            return self._searching_response(label=label, confidence=confidence, proximity=proximity)

        if proximity <= PROXIMITY_CLOSE:
            self.searching_streak = 0
            return {
                "state": "approaching",
                "label": label,
                "hex": None,
                "rgb": None,
                "confidence": confidence,
                "proximity": round(proximity, 4),
            }

        # 4. 'close' state: extract dominant color via eroded mask -> LAB -> KMeans(k=3) -> 5-frame median
        self.searching_streak = 0
        extracted_rgb = self._extract_dominant_color(frame_bgr, chosen["mask"])
        if extracted_rgb is None:
            return {
                "state": "approaching",
                "label": label,
                "hex": None,
                "rgb": None,
                "confidence": confidence,
                "proximity": round(proximity, 4),
            }

        self.recent_rgbs.append(extracted_rgb)
        smoothed = np.median(np.array(self.recent_rgbs, dtype=np.float32), axis=0)
        r, g, b = (int(round(smoothed[0])), int(round(smoothed[1])), int(round(smoothed[2])))
        hex_code = f"#{r:02X}{g:02X}{b:02X}"

        return {
            "state": "close",
            "label": label,
            "hex": hex_code,
            "rgb": [r, g, b],
            "confidence": confidence,
            "proximity": round(proximity, 4),
        }

    def _detect_uniform_color_region(
        self,
        frame_bgr: np.ndarray,
        person_mask: np.ndarray,
    ) -> dict[str, Any] | None:
        """
        Detect when an object held close to the camera presents a coherent,
        same-color surface around the frame center (even for non-COCO objects).
        """
        h, w = frame_bgr.shape[:2]
        sw, sh = 160, 120

        blurred = cv2.GaussianBlur(frame_bgr, (5, 5), 0)
        small_bgr = cv2.resize(blurred, (sw, sh), interpolation=cv2.INTER_AREA)
        small_lab = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)

        # Central 24% x 24% seed window
        sy0, sy1 = int(sh * 0.38), int(sh * 0.62)
        sx0, sx1 = int(sw * 0.38), int(sw * 0.62)
        seed_lab = small_lab[sy0:sy1, sx0:sx1].reshape(-1, 3)

        med_lab = np.median(seed_lab, axis=0)
        if float(med_lab[0]) < 18.0:
            return None

        seed_dists = np.linalg.norm(seed_lab - med_lab, axis=1)
        seed_mad = float(np.median(seed_dists))

        # Reject busy/textured scenes (e.g. room background or faces)
        if seed_mad > 12.5:
            return None

        # Check whether the center seed is just the user's face/body
        py0, py1 = int(h * 0.38), int(h * 0.62)
        px0, px1 = int(w * 0.38), int(w * 0.62)
        person_center_ratio = float(person_mask[py0:py1, px0:px1].mean()) if person_mask.any() else 0.0

        # Segment pixels matching the central same-color tone in LAB space
        all_dists = np.linalg.norm(small_lab - med_lab, axis=2)
        same_color_u8 = (all_dists <= 21.0).astype(np.uint8)

        num_labels, labels_map, stats, _ = cv2.connectedComponentsWithStats(same_color_u8, connectivity=8)
        if num_labels <= 1:
            return None

        # Pick the largest connected component that intersects the central seed zone
        center_labels = labels_map[sy0:sy1, sx0:sx1]
        unique_center, counts_center = np.unique(center_labels[center_labels > 0], return_counts=True)
        if len(unique_center) == 0:
            return None

        target_label = int(unique_center[int(np.argmax(counts_center))])
        comp_area_small = int(stats[target_label, cv2.CC_STAT_AREA])
        comp_proximity = comp_area_small / float(sw * sh)

        # If a person fills the center, require an unmistakably uniform close-up surface
        if person_center_ratio > 0.45 and not (seed_mad <= 8.5 and comp_proximity >= PROXIMITY_CLOSE):
            return None

        if comp_proximity < PROXIMITY_APPROACHING:
            return None

        comp_mask_small = (labels_map == target_label).astype(np.uint8)
        comp_mask_full = cv2.resize(comp_mask_small, (w, h), interpolation=cv2.INTER_NEAREST) > 0

        # Confidence scales smoothly with color uniformity
        uniformity_conf = max(0.6, min(0.98, 1.0 - (seed_mad / 25.0)))
        return {
            "label": "Same-Color Object",
            "confidence": float(uniformity_conf),
            "mask": comp_mask_full,
            "area": int(comp_mask_full.sum()),
        }

    def _searching_response(
        self,
        label: str | None = None,
        confidence: float = 0.0,
        proximity: float = 0.0,
    ) -> dict[str, Any]:
        self.searching_streak += 1
        if self.searching_streak >= 3:
            self.recent_rgbs.clear()
        return {
            "state": "searching",
            "label": label,
            "hex": None,
            "rgb": None,
            "confidence": confidence,
            "proximity": round(proximity, 4),
        }

    @staticmethod
    def _resize_mask(mask: np.ndarray, width: int, height: int) -> np.ndarray:
        """Ensure segmentation mask matches exact frame dimensions as a boolean array."""
        if mask.shape[0] != height or mask.shape[1] != width:
            mask = cv2.resize(mask.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)
        return mask > 0.5

    def _extract_dominant_color(self, frame_bgr: np.ndarray, mask: np.ndarray) -> tuple[int, int, int] | None:
        """Erode mask, apply white-balance correction, filter LAB outliers, and run KMeans(k=3)."""
        mask_u8 = mask.astype(np.uint8) * 255

        # Erode mask inward to eliminate background edge-bleed / motion blur
        kernel_7 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        eroded = cv2.erode(mask_u8, kernel_7, iterations=1)
        if int(np.count_nonzero(eroded)) < 50:
            kernel_3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
            eroded = cv2.erode(mask_u8, kernel_3, iterations=1)
        if int(np.count_nonzero(eroded)) < 25:
            eroded = mask_u8

        pixels_bgr = frame_bgr[eroded > 0]
        if len(pixels_bgr) < 10:
            return None

        # Apply webcam / ambient white-balance correction gains
        corrected_bgr = np.clip(
            pixels_bgr.astype(np.float32) * self.wb_gains,
            0.0,
            255.0,
        ).astype(np.uint8)

        # Convert object pixels to CIE LAB for perceptual clustering & highlight filtering
        pixels_lab = cv2.cvtColor(corrected_bgr.reshape(-1, 1, 3), cv2.COLOR_BGR2LAB).reshape(-1, 3)

        l_chan = pixels_lab[:, 0].astype(np.float32)
        a_chan = pixels_lab[:, 1].astype(np.float32) - 128.0
        b_chan = pixels_lab[:, 2].astype(np.float32) - 128.0
        chroma = np.hypot(a_chan, b_chan)

        # Drop very dark shadows, blown-out pixels, and specular glare highlights
        valid_mask = (l_chan >= 25.0) & (l_chan <= 245.0)

        # If object has strong shadows on one side, favor the well-lit surface pixels
        if float(np.std(l_chan[valid_mask])) > 24.0 if np.any(valid_mask) else False:
            lit_floor = max(28.0, float(np.percentile(l_chan[valid_mask], 25)))
            valid_mask &= l_chan >= lit_floor

        # If the object is noticeably chromatic, exclude washed-out specular reflections
        if float(np.median(chroma)) > 16.0:
            specular_mask = (l_chan > 222.0) & (chroma < 12.0)
            valid_mask &= ~specular_mask

        filtered_lab = pixels_lab[valid_mask]

        # Graceful fallback if filtering was too strict on an ultra-dark or pure-white object
        if len(filtered_lab) < 30:
            relaxed_mask = (l_chan >= 8.0) & (l_chan <= 250.0)
            filtered_lab = pixels_lab[relaxed_mask]
        if len(filtered_lab) < 10:
            filtered_lab = pixels_lab

        # Subsample evenly so KMeans stays well under ~10 ms on laptop CPUs
        if len(filtered_lab) > MAX_KMEANS_SAMPLES:
            step = max(1, len(filtered_lab) // MAX_KMEANS_SAMPLES)
            filtered_lab = filtered_lab[::step][:MAX_KMEANS_SAMPLES]

        unique_colors = np.unique(filtered_lab, axis=0)
        n_clusters = min(3, len(unique_colors))
        if n_clusters <= 0:
            return None

        if n_clusters == 1:
            dominant_lab = unique_colors[0].astype(np.uint8)
        else:
            kmeans = KMeans(n_clusters=n_clusters, n_init=3, max_iter=100, random_state=42)
            labels = kmeans.fit_predict(filtered_lab.astype(np.float32))
            counts = np.bincount(labels)
            largest_cluster = int(np.argmax(counts))
            dominant_lab = np.clip(np.round(kmeans.cluster_centers_[largest_cluster]), 0, 255).astype(np.uint8)

        dominant_rgb = cv2.cvtColor(dominant_lab.reshape(1, 1, 3), cv2.COLOR_LAB2RGB).reshape(3)
        return int(dominant_rgb[0]), int(dominant_rgb[1]), int(dominant_rgb[2])
