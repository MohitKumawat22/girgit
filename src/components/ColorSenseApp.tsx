"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AnalysisMessage,
  type ColorRecord,
  type CopyFormat,
  buildColorRecord,
  formatColorValue,
} from "@/lib/color";
import { ClientVisionSession } from "@/lib/clientVision";

const FRAME_INTERVAL_MS = 150;
const CLOSE_HOLD_MS = 560;
const LIT_RESET_DELAY_MS = 220;
const BASELINE_HOLD_MS = 380;
const NO_OBJECT_HINT_MS = 15000;
const NEXT_OBJECT_COOLDOWN_MS = 2400;
const MAX_HISTORY = 10;
const JPEG_QUALITY = 0.7;
const COPY_FORMATS: CopyFormat[] = ["hex", "rgb", "oklch"];

type DrawerKind = "none" | "colors" | "info";

interface CameraErrorState {
  title: string;
  message: string;
}

function resolveWsUrl(): string | null {
  const configured = process.env.NEXT_PUBLIC_WS_URL?.trim();
  if (configured) return configured;
  if (typeof window === "undefined") return null;

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const isLocalHost =
    window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (!isLocalHost) {
    // Hosted on Vercel / static host without NEXT_PUBLIC_WS_URL -> use on-device browser vision
    return null;
  }
  if (window.location.port !== "8000") {
    return `${proto}//${window.location.hostname}:8000/ws`;
  }
  return `${proto}//${window.location.host}/ws`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function ColorSenseApp() {
  // UI state
  const [isActive, setIsActive] = useState(false);
  const [error, setError] = useState<CameraErrorState | null>(null);
  const [promptText, setPromptText] = useState("Hold up an object");
  const [promptSwapping, setPromptSwapping] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [copiedMessage, setCopiedMessage] = useState<string | null>(null);
  const [showHint, setShowHint] = useState(false);
  const [wsBannerText, setWsBannerText] = useState<string | null>(null);

  const [currentResult, setCurrentResult] = useState<ColorRecord | null>(null);
  const [history, setHistory] = useState<ColorRecord[]>([]);
  const [activeHistoryIdx, setActiveHistoryIdx] = useState(-1);
  const [openDrawer, setOpenDrawer] = useState<DrawerKind>("none");
  const [copyFormatIndex, setCopyFormatIndex] = useState(0);

  const [calStatus, setCalStatus] = useState("Neutral auto");
  const [lockStatus, setLockStatus] = useState("Waiting");
  const [backendStatus, setBackendStatus] = useState("Disconnected");

  const [lightOpacity, setLightOpacity] = useState(0);
  const [waveHex, setWaveHex] = useState<string | null>(null);
  const [waveBgGradient, setWaveBgGradient] = useState<string>("");
  const [waveExpanding, setWaveExpanding] = useState(false);
  const [forceDarkContrast, setForceDarkContrast] = useState<boolean | null>(null);

  // Imperative refs for low-latency camera & WebSocket pipeline
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const visionModeRef = useRef<"ws" | "browser">("ws");
  const clientVisionRef = useRef<ClientVisionSession | null>(null);
  const wsReconnectAttemptRef = useRef(0);
  const wsReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intentionalCloseRef = useRef(false);
  const isBackendBusyRef = useRef(false);
  const busyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isActiveRef = useRef(false);
  const isScanningRef = useRef(false);
  const frameTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastObjectSeenAtRef = useRef(0);
  const hasAttemptedLockRef = useRef(false);

  const isFinalizingCloseRef = useRef(false);
  const closeHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const litResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waveMidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waveEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestCloseRef = useRef<AnalysisMessage | null>(null);

  const waitingForNextRef = useRef(false);
  const lastCaptureAtRef = useRef(0);
  const scanCountRef = useRef(0);
  const currentResultRef = useRef<ColorRecord | null>(null);
  const copyFormatIndexRef = useRef(0);
  const currentPromptRef = useRef("Hold up an object");
  const promptSwapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedPillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    currentResultRef.current = currentResult;
  }, [currentResult]);

  useEffect(() => {
    copyFormatIndexRef.current = copyFormatIndex;
  }, [copyFormatIndex]);

  const showCopiedPill = useCallback((message: string) => {
    setCopiedMessage(message);
    if (copiedPillTimerRef.current) clearTimeout(copiedPillTimerRef.current);
    copiedPillTimerRef.current = setTimeout(() => {
      setCopiedMessage(null);
    }, 1800);
  }, []);

  const updatePromptSmooth = useCallback((nextText: string) => {
    if (currentPromptRef.current === nextText) return;
    currentPromptRef.current = nextText;

    if (promptSwapTimerRef.current) clearTimeout(promptSwapTimerRef.current);
    setPromptSwapping(true);
    promptSwapTimerRef.current = setTimeout(() => {
      promptSwapTimerRef.current = null;
      setPromptText(nextText);
      setPromptSwapping(false);
    }, 110);
  }, []);

  const idlePromptText = useCallback(() => {
    return currentResultRef.current ? "Hold up the next thing" : "Hold up an object";
  }, []);

  const copyColorValue = useCallback(
    async (
      record: ColorRecord | null = currentResultRef.current,
      silentIfBlocked = false,
      forcedFormat?: CopyFormat
    ) => {
      if (!record) return;
      const fmt = forcedFormat ?? COPY_FORMATS[copyFormatIndexRef.current];
      const text = formatColorValue(record, fmt);

      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.top = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand("copy");
          document.body.removeChild(ta);
          if (!ok) throw new Error("Copy rejected");
        }
        showCopiedPill(`Copied ${text}`);
      } catch {
        if (!silentIfBlocked) {
          showCopiedPill(`Ready: ${text}`);
        }
      }
    },
    [showCopiedPill]
  );

  const clearWaveAnimations = useCallback(() => {
    if (waveMidTimerRef.current) {
      clearTimeout(waveMidTimerRef.current);
      waveMidTimerRef.current = null;
    }
    if (waveEndTimerRef.current) {
      clearTimeout(waveEndTimerRef.current);
      waveEndTimerRef.current = null;
    }
    setWaveExpanding(false);
    setForceDarkContrast(null);
  }, []);

  const stopScanningLoop = useCallback(() => {
    isScanningRef.current = false;
    isBackendBusyRef.current = false;
    if (frameTimerRef.current) {
      clearInterval(frameTimerRef.current);
      frameTimerRef.current = null;
    }
    if (busyResetTimerRef.current) {
      clearTimeout(busyResetTimerRef.current);
      busyResetTimerRef.current = null;
    }
  }, []);

  const sendWsMessage = useCallback((payload: Record<string, unknown>): boolean => {
    if (visionModeRef.current === "browser") {
      if (payload.type === "reset_scan") {
        clientVisionRef.current?.resetScan();
      } else if (payload.type === "reset_calibration") {
        clientVisionRef.current?.resetCalibration();
      }
      return true;
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const closeWebSocket = useCallback((intentional = true) => {
    intentionalCloseRef.current = intentional;
    if (wsReconnectTimerRef.current) {
      clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // Ignore close errors
      }
      wsRef.current = null;
    }
    isBackendBusyRef.current = false;
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    } catch {
      wakeLockRef.current = null;
    }
  }, []);

  const exitFullscreenSafe = useCallback(async () => {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore policy rejections
    }
  }, []);

  const stopCameraAndSession = useCallback(
    (returnToIdle = true) => {
      stopScanningLoop();

      if (closeHoldTimerRef.current) {
        clearTimeout(closeHoldTimerRef.current);
        closeHoldTimerRef.current = null;
      }
      if (litResetTimerRef.current) {
        clearTimeout(litResetTimerRef.current);
        litResetTimerRef.current = null;
      }
      clearWaveAnimations();
      isFinalizingCloseRef.current = false;
      waitingForNextRef.current = false;

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      trackRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }

      closeWebSocket(true);
      void releaseWakeLock();
      setLightOpacity(0);
      setShowProgress(false);
      setProgressPct(0);
      setWsBannerText(null);
      setShowHint(false);

      if (returnToIdle) {
        void exitFullscreenSafe();
        isActiveRef.current = false;
        setIsActive(false);
        setOpenDrawer("none");
        setCurrentResult(null);
        currentResultRef.current = null;
      }
    },
    [clearWaveAnimations, closeWebSocket, exitFullscreenSafe, releaseWakeLock, stopScanningLoop]
  );

  const tryLockExposureAndWhiteBalance = useCallback(async () => {
    if (hasAttemptedLockRef.current) return;
    hasAttemptedLockRef.current = true;

    const track = trackRef.current;
    if (!track || typeof track.getCapabilities !== "function") {
      setLockStatus("Auto (unsupported)");
      return;
    }

    try {
      const caps = track.getCapabilities() as MediaTrackCapabilities & {
        exposureMode?: string[];
        whiteBalanceMode?: string[];
      };
      const advanced: Record<string, string> = {};
      const locked: string[] = [];

      if (Array.isArray(caps.exposureMode)) {
        if (caps.exposureMode.includes("manual")) {
          advanced.exposureMode = "manual";
          locked.push("AE");
        } else if (caps.exposureMode.includes("fixed")) {
          advanced.exposureMode = "fixed";
          locked.push("AE");
        }
      }

      if (Array.isArray(caps.whiteBalanceMode)) {
        if (caps.whiteBalanceMode.includes("manual")) {
          advanced.whiteBalanceMode = "manual";
          locked.push("WB");
        } else if (caps.whiteBalanceMode.includes("fixed")) {
          advanced.whiteBalanceMode = "fixed";
          locked.push("WB");
        }
      }

      if (Object.keys(advanced).length === 0) {
        setLockStatus("Auto (unsupported)");
        return;
      }

      await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
      setLockStatus(`Locked (${locked.join(" + ")})`);
    } catch {
      setLockStatus("Auto (fallback)");
    }
  }, []);

  const finalizeCloseResult = useCallback(() => {
    const reading = latestCloseRef.current;
    sendWsMessage({ type: "reset_scan" });

    if (!reading || !reading.hex) {
      isFinalizingCloseRef.current = false;
      setLightOpacity(0);
      setShowProgress(false);
      updatePromptSmooth(idlePromptText());
      return;
    }

    waitingForNextRef.current = true;
    lastCaptureAtRef.current = Date.now();
    scanCountRef.current += 1;

    const record = buildColorRecord(reading, scanCountRef.current);
    setHistory((prev) => [record, ...prev].slice(0, MAX_HISTORY));
    setActiveHistoryIdx(0);

    setShowProgress(false);
    setProgressPct(100);
    updatePromptSmooth("Got it");
    clearWaveAnimations();

    setWaveHex(record.hex);
    setWaveBgGradient(
      `radial-gradient(circle, ${record.hex} 0%, ${record.hex} 62%, rgba(${record.rgb[0]}, ${record.rgb[1]}, ${record.rgb[2]}, 0) 82%)`
    );
    // Restart keyframe cleanly on next frame
    requestAnimationFrame(() => {
      setWaveExpanding(true);
    });

    waveMidTimerRef.current = setTimeout(() => {
      waveMidTimerRef.current = null;
      setForceDarkContrast(record.luminance > 0.179);
    }, 300);

    waveEndTimerRef.current = setTimeout(() => {
      waveEndTimerRef.current = null;
      isFinalizingCloseRef.current = false;
      setCurrentResult(record);
      currentResultRef.current = record;
      setLightOpacity(0);
      setWaveExpanding(false);
      setForceDarkContrast(null);
      updatePromptSmooth("Hold up the next thing");
      void copyColorValue(record, true);
    }, 700);
  }, [clearWaveAnimations, copyColorValue, idlePromptText, sendWsMessage, updatePromptSmooth]);

  const processAnalysis = useCallback(
    (analysis: AnalysisMessage) => {
      const proximity = Number(analysis.proximity || 0);

      if (isFinalizingCloseRef.current) {
        if (analysis.state === "close" && analysis.hex) {
          latestCloseRef.current = analysis;
        }
        return;
      }

      if (analysis.state === "searching") {
        if (waitingForNextRef.current) {
          waitingForNextRef.current = false;
        }
        setLightOpacity(0);
        setShowProgress(false);
        setProgressPct(0);
        updatePromptSmooth(idlePromptText());

        if (!currentResultRef.current && Date.now() - lastObjectSeenAtRef.current >= NO_OBJECT_HINT_MS) {
          setShowHint(true);
        }
        return;
      }

      lastObjectSeenAtRef.current = Date.now();
      setShowHint(false);
      void tryLockExposureAndWhiteBalance();

      if (waitingForNextRef.current) {
        if (Date.now() - lastCaptureAtRef.current < NEXT_OBJECT_COOLDOWN_MS) {
          return;
        }
        waitingForNextRef.current = false;
      }

      if (analysis.state === "approaching") {
        const t = Math.max(0, Math.min(1, (proximity - 0.09) / (0.28 - 0.09)));
        const opacity = 0.45 + t * 0.5;
        const pct = Math.round(20 + t * 52);

        setLightOpacity(opacity);
        setShowProgress(true);
        setProgressPct(pct);
        updatePromptSmooth(t < 0.5 ? "Hold it still" : "Hold still");
        return;
      }

      if (analysis.state === "close" && analysis.hex) {
        latestCloseRef.current = analysis;
        isFinalizingCloseRef.current = true;

        setLightOpacity(1);
        setShowProgress(true);
        setProgressPct(96);
        updatePromptSmooth("Reading its color");

        litResetTimerRef.current = setTimeout(() => {
          litResetTimerRef.current = null;
          if (isFinalizingCloseRef.current) {
            sendWsMessage({ type: "reset_scan" });
          }
        }, LIT_RESET_DELAY_MS);

        closeHoldTimerRef.current = setTimeout(() => {
          closeHoldTimerRef.current = null;
          finalizeCloseResult();
        }, CLOSE_HOLD_MS);
      }
    },
    [finalizeCloseResult, idlePromptText, sendWsMessage, tryLockExposureAndWhiteBalance, updatePromptSmooth]
  );

  const connectWebSocket = useCallback((): Promise<void> => {
    const wsUrl = resolveWsUrl();
    if (!wsUrl) {
      return Promise.reject(new Error("No WebSocket URL configured"));
    }

    const existing = wsRef.current;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return Promise.resolve();
    }

    intentionalCloseRef.current = false;
    setBackendStatus("Connecting...");

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      let settled = false;
      const connectTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // Ignore
          }
          reject(new Error("WebSocket connection timed out"));
        }
      }, 2200);

      const scheduleReconnect = () => {
        if (wsReconnectTimerRef.current || intentionalCloseRef.current || !streamRef.current) return;
        if (visionModeRef.current === "browser") return;
        const delayMs = Math.min(15000, 1000 * Math.pow(2, wsReconnectAttemptRef.current));
        wsReconnectAttemptRef.current += 1;
        const secs = Math.round(delayMs / 1000);

        setBackendStatus(`Reconnecting (${secs}s)`);
        setWsBannerText(`Backend disconnected. Reconnecting in ${secs}s...`);

        wsReconnectTimerRef.current = setTimeout(() => {
          wsReconnectTimerRef.current = null;
          if (!intentionalCloseRef.current && streamRef.current) {
            void connectWebSocket().catch(() => {});
          }
        }, delayMs);
      };

      ws.addEventListener("open", () => {
        clearTimeout(connectTimeout);
        wsReconnectAttemptRef.current = 0;
        if (wsReconnectTimerRef.current) {
          clearTimeout(wsReconnectTimerRef.current);
          wsReconnectTimerRef.current = null;
        }
        setWsBannerText(null);
        setBackendStatus("Connected");
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener("message", (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === "ready") {
            setBackendStatus(`Ready (${String(msg.device || "cpu").toUpperCase()})`);
          } else if (msg.type === "baseline_result") {
            if (msg.ok) {
              setCalStatus(msg.source === "auto" ? "Neutral auto" : "Auto baseline");
            }
          } else if (msg.type === "calibration_result") {
            if (msg.ok) {
              setCalStatus(msg.source === "paper" ? "White paper" : "Neutral auto");
              showCopiedPill(msg.message || "Calibrated");
            } else {
              showCopiedPill(msg.message || "Calibration failed");
            }
          } else if (msg.type === "analysis") {
            isBackendBusyRef.current = false;
            if (busyResetTimerRef.current) {
              clearTimeout(busyResetTimerRef.current);
              busyResetTimerRef.current = null;
            }
            if (isScanningRef.current) {
              processAnalysis(msg as AnalysisMessage);
            }
          } else if (msg.type === "frame_error" || msg.type === "error") {
            isBackendBusyRef.current = false;
          }
        } catch {
          // Ignore malformed JSON
        }
      });

      ws.addEventListener("close", () => {
        clearTimeout(connectTimeout);
        isBackendBusyRef.current = false;
        if (busyResetTimerRef.current) {
          clearTimeout(busyResetTimerRef.current);
          busyResetTimerRef.current = null;
        }

        if (!settled) {
          settled = true;
          reject(new Error("WebSocket closed before opening"));
        }

        if (!intentionalCloseRef.current && visionModeRef.current === "ws") {
          scheduleReconnect();
        } else if (visionModeRef.current === "ws") {
          setBackendStatus("Disconnected");
        }
      });

      ws.addEventListener("error", () => {
        if (visionModeRef.current === "ws") {
          setBackendStatus("Error");
        }
      });
    });
  }, [processAnalysis, showCopiedPill]);

  const captureJpegFrame = useCallback((): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!streamRef.current || !video || !canvas || video.readyState < 2 || !video.videoWidth) {
      return null;
    }

    const w = 640;
    const h = 480;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  }, []);

  const startScanningLoop = useCallback(() => {
    stopScanningLoop();
    isScanningRef.current = true;
    isFinalizingCloseRef.current = false;
    latestCloseRef.current = null;
    lastObjectSeenAtRef.current = Date.now();
    setShowHint(false);

    frameTimerRef.current = setInterval(() => {
      if (!isScanningRef.current) return;

      if (visionModeRef.current === "browser") {
        const video = videoRef.current;
        const engine = clientVisionRef.current;
        if (!video || !engine) return;
        const analysis = engine.analyzeVideo(video);
        processAnalysis(analysis);
        return;
      }

      if (isBackendBusyRef.current) return;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

      const image = captureJpegFrame();
      if (!image) return;

      isBackendBusyRef.current = true;
      busyResetTimerRef.current = setTimeout(() => {
        isBackendBusyRef.current = false;
      }, 5000);

      sendWsMessage({ type: "frame", image });
    }, FRAME_INTERVAL_MS);
  }, [captureJpegFrame, processAnalysis, sendWsMessage, stopScanningLoop]);

  const startWebcam = useCallback(async (): Promise<boolean> => {
    setError(null);

    if (!navigator.mediaDevices?.getUserMedia) {
      setError({
        title: "Webcam API Unavailable",
        message: "Open ColorSense over HTTPS or http://localhost to allow webcam access.",
      });
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: "user",
        },
      });

      streamRef.current = stream;
      trackRef.current = stream.getVideoTracks()[0] ?? null;
      hasAttemptedLockRef.current = false;
      setLockStatus("Auto (ready)");

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setError({
          title: "Camera Permission Denied",
          message: "Allow webcam access in your browser address bar, then try again.",
        });
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setError({
          title: "No Webcam Found",
          message: "No camera was detected on this laptop. Connect or enable your webcam and retry.",
        });
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        setError({
          title: "Camera In Use",
          message: "Your webcam is in use by another app (Zoom, Teams, Meet). Close it and retry.",
        });
      } else {
        setError({
          title: "Webcam Error",
          message: err instanceof Error ? err.message : "Could not start the webcam.",
        });
      }
      return false;
    }
  }, []);

  const runStartFlow = useCallback(async () => {
    isActiveRef.current = true;
    setIsActive(true);
    setShowProgress(false);
    updatePromptSmooth("Starting webcam...");

    const camOk = await startWebcam();
    if (!camOk) {
      isActiveRef.current = false;
      setIsActive(false);
      return;
    }

    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }

    try {
      if ("wakeLock" in navigator && !wakeLockRef.current) {
        const wl = await navigator.wakeLock.request("screen");
        wakeLockRef.current = wl;
        wl.addEventListener("release", () => {
          wakeLockRef.current = null;
        });
      }
    } catch {
      // Ignore unsupported Wake Lock
    }

    try {
      await connectWebSocket();
      visionModeRef.current = "ws";
    } catch {
      // Seamless automatic fallback to on-device browser vision (for Vercel / serverless hosting)
      closeWebSocket(true);
      visionModeRef.current = "browser";
      if (!clientVisionRef.current) {
        clientVisionRef.current = new ClientVisionSession();
      } else {
        clientVisionRef.current.resetScan();
      }
      setWsBannerText(null);
      setBackendStatus("On-device (Browser)");
    }

    // Brief baseline capture under pure white screen
    setLightOpacity(1);
    setShowProgress(true);
    setProgressPct(50);
    updatePromptSmooth("Calibrating ambient light");
    await sleep(BASELINE_HOLD_MS);

    if (visionModeRef.current === "ws") {
      const baselineImg = captureJpegFrame();
      if (baselineImg) {
        sendWsMessage({ type: "baseline", image: baselineImg });
      }
    }
    setLightOpacity(0);
    setShowProgress(false);
    setProgressPct(0);
    updatePromptSmooth(idlePromptText());

    startScanningLoop();
  }, [
    captureJpegFrame,
    closeWebSocket,
    connectWebSocket,
    idlePromptText,
    sendWsMessage,
    startScanningLoop,
    startWebcam,
    updatePromptSmooth,
  ]);

  const runWhitePaperCalibration = useCallback(async () => {
    setOpenDrawer("none");
    if (!streamRef.current) return;

    stopScanningLoop();
    setLightOpacity(1);
    setShowProgress(true);
    setProgressPct(65);
    updatePromptSmooth("Hold white paper in front of webcam");
    await sleep(750);

    if (visionModeRef.current === "browser") {
      const video = videoRef.current;
      const engine = clientVisionRef.current;
      if (video && engine) {
        const res = engine.calibrateWhitePaperFromVideo(video);
        setCalStatus(res.ok ? "White paper" : calStatus);
        showCopiedPill(res.message);
      }
    } else {
      const image = captureJpegFrame();
      if (image) {
        sendWsMessage({ type: "calibrate_white", image });
      }
    }

    setLightOpacity(0);
    setShowProgress(false);
    setProgressPct(0);
    updatePromptSmooth(idlePromptText());
    startScanningLoop();
  }, [calStatus, captureJpegFrame, idlePromptText, sendWsMessage, showCopiedPill, startScanningLoop, stopScanningLoop, updatePromptSmooth]);

  const triggerManualNextScan = useCallback(() => {
    if (!isActiveRef.current) return;
    waitingForNextRef.current = false;
    isFinalizingCloseRef.current = false;
    setCurrentResult(null);
    currentResultRef.current = null;

    if (closeHoldTimerRef.current) {
      clearTimeout(closeHoldTimerRef.current);
      closeHoldTimerRef.current = null;
    }
    if (litResetTimerRef.current) {
      clearTimeout(litResetTimerRef.current);
      litResetTimerRef.current = null;
    }
    clearWaveAnimations();
    sendWsMessage({ type: "reset_scan" });
    setLightOpacity(0);
    setShowProgress(false);
    setProgressPct(0);
    updatePromptSmooth("Hold up an object");
  }, [clearWaveAnimations, sendWsMessage, updatePromptSmooth]);

  // Global keyboard shortcuts & tab visibility cleanup
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openDrawer !== "none") {
          setOpenDrawer("none");
          return;
        }
        if (isActiveRef.current || document.fullscreenElement) {
          stopCameraAndSession(true);
        }
        return;
      }

      if (!isActiveRef.current) return;

      if (e.code === "Space") {
        e.preventDefault();
        triggerManualNextScan();
        return;
      }

      const key = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && key === "c") {
        const selected = window.getSelection?.()?.toString() ?? "";
        if (!selected && currentResultRef.current) {
          e.preventDefault();
          void copyColorValue(currentResultRef.current, false, "hex");
        }
        return;
      }

      if (key === "c" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void copyColorValue(currentResultRef.current, false);
        return;
      }

      if (key === "v" && !e.ctrlKey && !e.metaKey) {
        const nextIdx = (copyFormatIndexRef.current + 1) % COPY_FORMATS.length;
        setCopyFormatIndex(nextIdx);
        showCopiedPill(`Copy format: ${COPY_FORMATS[nextIdx].toUpperCase()}`);
        return;
      }

      if (key === "d" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setOpenDrawer((prev) => (prev === "colors" ? "none" : "colors"));
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setOpenDrawer((prev) => (prev === "info" ? "none" : "info"));
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden && (streamRef.current || isActiveRef.current)) {
        stopCameraAndSession(true);
      }
    };

    const onBeforeUnload = () => {
      stopCameraAndSession(false);
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", onBeforeUnload);
      stopCameraAndSession(false);
    };
  }, [copyColorValue, openDrawer, showCopiedPill, stopCameraAndSession, triggerManualNextScan]);

  // Dynamic Apple adaptive theme tokens
  const themeVars = useMemo(() => {
    const useDarkText =
      forceDarkContrast !== null
        ? forceDarkContrast
        : lightOpacity > 0.35 || !currentResult
          ? true
          : currentResult.luminance > 0.179;

    const palette = useDarkText
      ? {
          "--fg": "#1d1d1f",
          "--fg-muted": "#6e6e73",
          "--fg-faint": "rgba(29, 29, 31, 0.14)",
          "--pill-bg": "rgba(29, 29, 31, 0.06)",
          "--pill-border": "rgba(29, 29, 31, 0.10)",
        }
      : {
          "--fg": "#ffffff",
          "--fg-muted": "rgba(255, 255, 255, 0.72)",
          "--fg-faint": "rgba(255, 255, 255, 0.24)",
          "--pill-bg": "rgba(255, 255, 255, 0.18)",
          "--pill-border": "rgba(255, 255, 255, 0.26)",
        };

    return {
      ...palette,
      backgroundColor: isActive ? (currentResult ? currentResult.hex : "#ffffff") : "#ffffff",
    } as React.CSSProperties;
  }, [currentResult, forceDarkContrast, isActive, lightOpacity]);

  const bloomScale = (0.18 + lightOpacity * 0.96).toFixed(3);
  const bloomOpacity = Math.min(1, lightOpacity * 1.45);
  const hudQuiet = lightOpacity >= 0.58;
  const activeCopyFormat = COPY_FORMATS[copyFormatIndex];

  return (
    <>
      {/* Hidden webcam capture pipeline */}
      <video ref={videoRef} className="hidden-capture" playsInline muted autoPlay aria-hidden="true" />
      <canvas ref={canvasRef} className="hidden-capture" width={640} height={480} aria-hidden="true" />

      {/* Full-screen white studio overlay + radial webcam light bloom */}
      <div className="white-overlay" style={{ opacity: lightOpacity }} aria-hidden="true" />
      <div
        className="white-bloom"
        style={{
          opacity: bloomOpacity,
          transform: `translate(-50%, -42%) scale(${bloomScale})`,
        }}
        aria-hidden="true"
      />

      {/* Signature "Got it" color wave expanding from top-center webcam */}
      <div
        className={`color-wave${waveExpanding ? " expanding" : ""}`}
        style={{
          background: waveBgGradient || (waveHex ?? "transparent"),
          opacity: waveExpanding ? undefined : 0,
        }}
        aria-hidden="true"
      />

      {/* Full-bleed Apple studio shell */}
      <div
        className={`app-shell ${isActive ? "state-live" : "state-idle"}${hudQuiet ? " hud-quiet" : ""}`}
        style={themeVars}
      >
        <div className="webcam-aura" aria-hidden="true" />

        {/* IDLE LANDING VIEW */}
        {!isActive && (
          <main className="idle-view" aria-labelledby="idleTitle">
            <div className="idle-hero-wrap">
              <div className="idle-card">
                <div className="idle-mark" aria-hidden="true">
                  <div className="idle-mark-inner" />
                </div>

                <span className="idle-badge">Free Webcam Alternative to MacBook NoCamera</span>

                <div className="idle-copy">
                  <h1 id="idleTitle" className="idle-title">
                    ColorSense
                  </h1>
                  <p className="idle-tagline">
                    Hold any object near your webcam. Instead of needing a Mac ambient light sensor, ColorSense uses your camera invisibly with pure white studio lighting and a minimal full-bleed UI.
                  </p>
                </div>

                {error && (
                  <div className="error-banner" role="alert">
                    <strong>{error.title}</strong>
                    <p>{error.message}</p>
                    <button className="apple-btn secondary" type="button" onClick={() => void runStartFlow()}>
                      Try Again
                    </button>
                  </div>
                )}

                <button className="apple-btn primary start-cta" type="button" onClick={() => void runStartFlow()}>
                  <span>Start</span>
                </button>

                <p className="idle-note">100% on-device · Pure white studio lighting · Set brightness to 80–100%</p>
              </div>
            </div>

            <section className="seo-section" aria-label="About ColorSense">
              <div className="seo-grid">
                <article className="seo-card">
                  <h2>MacBook NoCamera Alternative</h2>
                  <p>
                    Inspired by the minimal UI of MacBook NoCamera, ColorSense runs free in any browser on Windows, macOS, Linux, and ChromeOS using your standard webcam instead of Apple&apos;s hardware sensor.
                  </p>
                </article>
                <article className="seo-card">
                  <h2>Invisible Webcam + White Light</h2>
                  <p>
                    No camera preview clutters the screen. Your pure white display illuminates the object evenly as it approaches, then pours the captured color across the full screen.
                  </p>
                </article>
                <article className="seo-card">
                  <h2>HEX, RGB, HSL &amp; OKLCH</h2>
                  <p>
                    Copies accurate real-world object colors automatically in HEX, RGB, or OKLCH with a 10-color history tray and optional white-paper calibration.
                  </p>
                </article>
              </div>

              <div className="seo-faq">
                <h2>Frequently Asked Questions</h2>
                <div className="seo-faq-item">
                  <h3>How is ColorSense different from MacBook NoCamera?</h3>
                  <p>
                    MacBook NoCamera relies on the Mac&apos;s internal ambient light sensor. ColorSense delivers a similar minimal, full-bleed experience using your built-in webcam and CIE LAB color analysis—so it works on any laptop for free.
                  </p>
                </div>
                <div className="seo-faq-item">
                  <h3>Is any camera footage uploaded or saved?</h3>
                  <p>
                    No. All webcam frames are processed locally in memory and never stored or sent to external servers.
                  </p>
                </div>
                <div className="seo-faq-item">
                  <h3>How do I get the most accurate color reading?</h3>
                  <p>
                    Set your laptop display brightness to 80–100% and hold the object 10–25 cm from the webcam until its color fills the center.
                  </p>
                </div>
              </div>
            </section>
          </main>
        )}

        {/* ACTIVE LIVE STAGE */}
        {isActive && (
          <main className="live-stage" aria-live="polite">
            <div className="center-focal">
              {copiedMessage && (
                <div className="copied-pill" role="status">
                  <span aria-hidden="true">✓</span>
                  <span>{copiedMessage}</span>
                </div>
              )}

              <h2 className={`center-prompt${promptSwapping ? " swap-out" : ""}`}>{promptText}</h2>

              <div className={`progress-track${showProgress ? "" : " hidden"}`} aria-hidden="true">
                <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }} />
              </div>

              {showHint && (
                <p className="hint-line" role="status">
                  Hold object 10–25 cm from webcam · Set brightness to 80–100%
                </p>
              )}

              {wsBannerText && (
                <div className="ws-line" role="status">
                  <span>{wsBannerText}</span>
                  <button
                    className="inline-link"
                    type="button"
                    onClick={() => {
                      wsReconnectAttemptRef.current = 0;
                      void connectWebSocket().catch(() => {});
                    }}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>

            <footer className="hud-bottom">
              <div className="hud-left">
                <button
                  className="hex-button"
                  type="button"
                  title="Click to copy color"
                  onClick={() => void copyColorValue(currentResult, false, "hex")}
                >
                  <span className="hex-large">{currentResult ? currentResult.hex : "—"}</span>
                </button>
                <div className="scan-meta">
                  {currentResult ? `${currentResult.indexStr} · ${currentResult.timestamp}` : "Ready to sample"}
                </div>
                <div className="brand-row">
                  <span className="brand-wordmark">ColorSense</span>
                  <span className="object-tag">{currentResult ? currentResult.label : ""}</span>
                </div>
              </div>

              <nav className="hud-shortcuts" aria-label="Controls and shortcuts">
                <button className="shortcut-btn" type="button" onClick={() => stopCameraAndSession(true)}>
                  <kbd>esc</kbd>
                  <span>Quit</span>
                </button>
                <button
                  className="shortcut-btn"
                  type="button"
                  aria-expanded={openDrawer === "colors"}
                  onClick={() => setOpenDrawer((prev) => (prev === "colors" ? "none" : "colors"))}
                >
                  <kbd>D</kbd>
                  <span>Your colors</span>
                </button>
                <button
                  className="shortcut-btn"
                  type="button"
                  title="Copy color (C) · Switch format (V)"
                  onClick={() => void copyColorValue(currentResult, false)}
                >
                  <kbd>C</kbd>
                  <span>{`Copy (${activeCopyFormat}) · V to switch`}</span>
                </button>
                <button
                  className="shortcut-btn"
                  type="button"
                  aria-expanded={openDrawer === "info"}
                  onClick={() => setOpenDrawer((prev) => (prev === "info" ? "none" : "info"))}
                >
                  <kbd>?</kbd>
                  <span>How it works &amp; Calibrate</span>
                </button>
                <button className="shortcut-btn" type="button" onClick={triggerManualNextScan}>
                  <kbd>space</kbd>
                  <span>White screen</span>
                </button>
              </nav>

              <div className="hud-right">
                <span className="values-readout">
                  {currentResult
                    ? `rgb(${currentResult.rgb[0]}, ${currentResult.rgb[1]}, ${currentResult.rgb[2]})  ·  oklch(${currentResult.oklch.L}% ${currentResult.oklch.C} ${currentResult.oklch.H})`
                    : ""}
                </span>
              </div>
            </footer>
          </main>
        )}
      </div>

      {/* Apple Frosted Sheet: "Your colors" */}
      {openDrawer === "colors" && (
        <aside className="apple-sheet" aria-label="Your captured colors">
          <div className="sheet-head">
            <span>Your colors</span>
            <button className="sheet-close" type="button" aria-label="Close colors" onClick={() => setOpenDrawer("none")}>
              ✕
            </button>
          </div>
          <div className="history-grid">
            {history.length === 0 ? (
              <span className="sheet-empty">No colors captured yet.</span>
            ) : (
              history.map((item, idx) => (
                <button
                  key={`${item.indexStr}-${item.hex}`}
                  type="button"
                  className={`history-tile${idx === activeHistoryIdx ? " active" : ""}`}
                  onClick={() => {
                    setActiveHistoryIdx(idx);
                    setCurrentResult(item);
                    currentResultRef.current = item;
                    setOpenDrawer("none");
                    void copyColorValue(item, true);
                  }}
                >
                  <span className="history-swatch" style={{ backgroundColor: item.hex }} />
                  <span className="history-hex">{item.hex}</span>
                </button>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Apple Frosted Sheet: "How it works & Calibration" */}
      {openDrawer === "info" && (
        <aside className="apple-sheet" aria-label="How it works and calibration">
          <div className="sheet-head">
            <span>How it works &amp; Calibration</span>
            <button className="sheet-close" type="button" aria-label="Close info" onClick={() => setOpenDrawer("none")}>
              ✕
            </button>
          </div>

          <p className="sheet-copy">
            The display stays pure white while searching so your laptop acts as a soft studio light. Hold any colored object 10–25 cm from the webcam; when the color fills the center, ColorSense reads its dominant LAB color and fills the screen.
          </p>

          <div className="sheet-actions">
            <button className="apple-btn primary" type="button" onClick={() => void runWhitePaperCalibration()}>
              Calibrate with white paper
            </button>
            <button
              className="apple-btn secondary"
              type="button"
              onClick={() => {
                sendWsMessage({ type: "reset_calibration" });
                setCalStatus("Neutral auto");
              }}
            >
              Reset calibration
            </button>
          </div>

          <div className="sheet-stats">
            <div>
              <span>White Balance</span>
              <strong>{calStatus}</strong>
            </div>
            <div>
              <span>Camera Lock</span>
              <strong>{lockStatus}</strong>
            </div>
            <div>
              <span>Backend</span>
              <strong>{backendStatus}</strong>
            </div>
          </div>

          <p className="sheet-tip">
            Tip: Set laptop brightness to 80–100%. Press <kbd>V</kbd> to switch copy format (`hex` / `rgb` / `oklch`), or{" "}
            <kbd>space</kbd> to return to pure white light.
          </p>
        </aside>
      )}
    </>
  );
}
