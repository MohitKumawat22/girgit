(() => {
  "use strict";

  /* ==========================================================================
     DOM REFERENCES & CONSTANTS
     ========================================================================== */
  const els = {
    appShell: document.getElementById("appShell"),
    whiteOverlay: document.getElementById("whiteOverlay"),
    whiteBloom: document.getElementById("whiteBloom"),
    colorWave: document.getElementById("colorWave"),
    webcamAura: document.getElementById("webcamAura"),
    hiddenVideo: document.getElementById("hiddenVideo"),
    offscreenCanvas: document.getElementById("offscreenCanvas"),

    idleView: document.getElementById("idleView"),
    liveStage: document.getElementById("liveStage"),

    startBtn: document.getElementById("startBtn"),
    stopBtn: document.getElementById("stopBtn"),
    errorBanner: document.getElementById("errorBanner"),
    errorTitle: document.getElementById("errorTitle"),
    errorMessage: document.getElementById("errorMessage"),
    errorRetryBtn: document.getElementById("errorRetryBtn"),

    copiedPill: document.getElementById("copiedPill"),
    copiedPillText: document.getElementById("copiedPillText"),
    centerPrompt: document.getElementById("centerPrompt"),
    progressTrack: document.getElementById("progressTrack"),
    progressFill: document.getElementById("progressFill"),
    hintBanner: document.getElementById("hintBanner"),
    wsBanner: document.getElementById("wsBanner"),
    wsBannerText: document.getElementById("wsBannerText"),
    wsReconnectBtn: document.getElementById("wsReconnectBtn"),

    hexDisplayBtn: document.getElementById("hexDisplayBtn"),
    resultHex: document.getElementById("resultHex"),
    scanMeta: document.getElementById("scanMeta"),
    objectTag: document.getElementById("objectTag"),
    valuesReadout: document.getElementById("valuesReadout"),

    historyToggleBtn: document.getElementById("historyToggleBtn"),
    copyFormatBtn: document.getElementById("copyFormatBtn"),
    copyFormatLabel: document.getElementById("copyFormatLabel"),
    howItWorksBtn: document.getElementById("howItWorksBtn"),
    scanAgainBtn: document.getElementById("scanAgainBtn"),

    colorsDrawer: document.getElementById("colorsDrawer"),
    closeColorsBtn: document.getElementById("closeColorsBtn"),
    historyList: document.getElementById("historyList"),

    infoDrawer: document.getElementById("infoDrawer"),
    closeInfoBtn: document.getElementById("closeInfoBtn"),
    calibratePaperBtn: document.getElementById("calibratePaperBtn"),
    resetCalibrationBtn: document.getElementById("resetCalibrationBtn"),
    calStatusText: document.getElementById("calStatusText"),
    lockStatusText: document.getElementById("lockStatusText"),
    backendStatusText: document.getElementById("backendStatusText")
  };

  const offscreenCtx = els.offscreenCanvas.getContext("2d", { willReadFrequently: false });

  const FRAME_INTERVAL_MS = 150;
  const CLOSE_HOLD_MS = 560;
  const LIT_RESET_DELAY_MS = 220;
  const BASELINE_HOLD_MS = 380;
  const NO_OBJECT_HINT_MS = 15000;
  const NEXT_OBJECT_COOLDOWN_MS = 2400;
  const MAX_HISTORY = 10;
  const JPEG_QUALITY = 0.7;
  const MIRROR_FRAME = false;
  const COPY_FORMATS = ["hex", "rgb", "oklch"];

  const state = {
    isActive: false,
    stream: null,
    videoTrack: null,
    wakeLock: null,

    ws: null,
    wsReconnectAttempt: 0,
    wsReconnectTimer: null,
    intentionalClose: false,
    isBackendBusy: false,
    busyResetTimer: null,

    isScanning: false,
    frameTimer: null,
    lastObjectSeenAt: 0,
    hasAttemptedExposureLock: false,

    isFinalizingClose: false,
    closeHoldTimer: null,
    litResetTimer: null,
    waveTimer: null,
    waveMidTimer: null,
    promptSwapTimer: null,
    currentPromptText: "Hold up an object",
    latestCloseReading: null,

    waitingForNextObject: false,
    lastCaptureAt: 0,
    scanCount: 0,

    currentResult: null,
    copyFormatIndex: 0,
    history: [],
    activeHistoryIdx: -1,
    copiedPillTimer: null
  };

  /* ==========================================================================
     ADAPTIVE COLOR CONTRAST & WHITE LIGHT OVERLAY
     ========================================================================== */
  function applyContrastTheme(useDarkText) {
    const root = els.appShell.style;
    if (useDarkText) {
      root.setProperty("--fg", "#1d1d1f");
      root.setProperty("--fg-muted", "#6e6e73");
      root.setProperty("--fg-faint", "rgba(29, 29, 31, 0.14)");
      root.setProperty("--pill-bg", "rgba(29, 29, 31, 0.06)");
      root.setProperty("--pill-border", "rgba(29, 29, 31, 0.10)");
    } else {
      root.setProperty("--fg", "#ffffff");
      root.setProperty("--fg-muted", "rgba(255, 255, 255, 0.72)");
      root.setProperty("--fg-faint", "rgba(255, 255, 255, 0.24)");
      root.setProperty("--pill-bg", "rgba(255, 255, 255, 0.18)");
      root.setProperty("--pill-border", "rgba(255, 255, 255, 0.26)");
    }
  }

  function restoreCurrentBackgroundTheme() {
    if (state.currentResult) {
      els.appShell.style.backgroundColor = state.currentResult.hex;
      applyContrastTheme(state.currentResult.luminance > 0.179);
    } else {
      els.appShell.style.backgroundColor = "#ffffff";
      applyContrastTheme(true);
    }
  }

  function setWhiteLightOpacity(opacity) {
    const clamped = Math.max(0, Math.min(1, opacity));
    els.whiteOverlay.style.opacity = String(clamped);

    // Radial light blooms outward from top-center webcam as screen brightens
    const bloomScale = 0.18 + clamped * 0.96;
    els.whiteBloom.style.opacity = String(Math.min(1, clamped * 1.45));
    els.whiteBloom.style.transform = `translate(-50%, -42%) scale(${bloomScale.toFixed(3)})`;

    els.appShell.classList.toggle("hud-quiet", clamped >= 0.58);

    if (clamped > 0.35 || !state.currentResult) {
      applyContrastTheme(true);
    } else {
      restoreCurrentBackgroundTheme();
    }
  }

  function clearWaveAnimations() {
    if (state.waveTimer) {
      clearTimeout(state.waveTimer);
      state.waveTimer = null;
    }
    if (state.waveMidTimer) {
      clearTimeout(state.waveMidTimer);
      state.waveMidTimer = null;
    }
    els.colorWave.classList.remove("expanding");
    els.colorWave.style.opacity = "0";
  }

  function setStageActive(active) {
    state.isActive = active;
    els.idleView.classList.toggle("hidden", active);
    els.liveStage.classList.toggle("hidden", !active);
    els.appShell.classList.toggle("state-idle", !active);
    els.appShell.classList.toggle("state-live", active);

    if (!active) {
      state.currentResult = null;
      els.appShell.style.backgroundColor = "#ffffff";
      applyContrastTheme(true);
      closeAllDrawers();
    } else {
      restoreCurrentBackgroundTheme();
    }
  }

  /* ==========================================================================
     WEBCAM, FULLSCREEN & SCREEN WAKE LOCK
     ========================================================================== */
  async function startWebcam() {
    clearError();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showError(
        "Webcam API Unavailable",
        "Your browser does not support webcam access here. Open ColorSense on http://localhost:8000."
      );
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: "user"
        }
      });

      state.stream = stream;
      state.videoTrack = stream.getVideoTracks()[0] || null;
      state.hasAttemptedExposureLock = false;
      els.lockStatusText.textContent = "Auto (ready)";

      els.hiddenVideo.srcObject = stream;
      await els.hiddenVideo.play();
      return true;
    } catch (err) {
      handleWebcamError(err);
      return false;
    }
  }

  function handleWebcamError(err) {
    const name = err && err.name ? err.name : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      showError(
        "Camera Permission Denied",
        "Allow webcam access for localhost:8000 in your browser address bar, then try again."
      );
    } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      showError(
        "No Webcam Found",
        "No camera was detected on this laptop. Connect or enable your webcam and try again."
      );
    } else if (name === "NotReadableError" || name === "TrackStartError") {
      showError(
        "Camera In Use",
        "Your webcam is being used by another app (such as Zoom, Teams, or Meet). Close it and try again."
      );
    } else {
      showError(
        "Webcam Error",
        err && err.message ? err.message : "Could not start the webcam."
      );
    }
  }

  async function tryLockExposureAndWhiteBalance() {
    if (state.hasAttemptedExposureLock) return;
    state.hasAttemptedExposureLock = true;

    const track = state.videoTrack;
    if (!track || typeof track.getCapabilities !== "function") {
      els.lockStatusText.textContent = "Auto (unsupported)";
      return;
    }

    try {
      const caps = track.getCapabilities();
      const advanced = {};
      const locked = [];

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
        els.lockStatusText.textContent = "Auto (unsupported)";
        return;
      }

      await track.applyConstraints({ advanced: [advanced] });
      els.lockStatusText.textContent = `Locked (${locked.join(" + ")})`;
    } catch (_err) {
      els.lockStatusText.textContent = "Auto (fallback)";
    }
  }

  async function enterFullscreenSafe() {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch (_err) {
      // Ignore if blocked by browser policy
    }
  }

  async function exitFullscreenSafe() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch (_err) {
      // Ignore
    }
  }

  async function acquireWakeLock() {
    try {
      if ("wakeLock" in navigator && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request("screen");
        state.wakeLock.addEventListener("release", () => {
          state.wakeLock = null;
        });
      }
    } catch (_err) {
      // Ignore
    }
  }

  async function releaseWakeLock() {
    try {
      if (state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (_err) {
      state.wakeLock = null;
    }
  }

  function stopCameraAndSession(returnToIdle = true) {
    stopScanningLoop();

    if (state.closeHoldTimer) {
      clearTimeout(state.closeHoldTimer);
      state.closeHoldTimer = null;
    }
    if (state.litResetTimer) {
      clearTimeout(state.litResetTimer);
      state.litResetTimer = null;
    }
    clearWaveAnimations();
    state.isFinalizingClose = false;
    state.waitingForNextObject = false;

    if (state.stream) {
      state.stream.getTracks().forEach((track) => track.stop());
      state.stream = null;
    }
    state.videoTrack = null;
    els.hiddenVideo.srcObject = null;

    closeWebSocket(true);
    releaseWakeLock();
    setWhiteLightOpacity(0);

    if (returnToIdle) {
      exitFullscreenSafe();
      setStageActive(false);
    }
  }

  /* ==========================================================================
     WEBSOCKET CONNECTION & AUTO-RECONNECT WITH BACKOFF
     ========================================================================== */
  function getWsUrl() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws`;
  }

  function connectWebSocket() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return Promise.resolve();
    }

    state.intentionalClose = false;
    els.backendStatusText.textContent = "Connecting...";

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(getWsUrl());
      state.ws = ws;
      let settled = false;

      ws.addEventListener("open", () => {
        state.wsReconnectAttempt = 0;
        if (state.wsReconnectTimer) {
          clearTimeout(state.wsReconnectTimer);
          state.wsReconnectTimer = null;
        }
        els.wsBanner.classList.add("hidden");
        els.backendStatusText.textContent = "Connected";
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener("message", (event) => {
        try {
          handleServerMessage(JSON.parse(event.data));
        } catch (_err) {
          // Ignore malformed packet
        }
      });

      ws.addEventListener("close", () => {
        state.isBackendBusy = false;
        if (state.busyResetTimer) {
          clearTimeout(state.busyResetTimer);
          state.busyResetTimer = null;
        }

        if (!settled) {
          settled = true;
          reject(new Error("WebSocket closed before opening"));
        }

        if (!state.intentionalClose) {
          scheduleReconnect();
        } else {
          els.backendStatusText.textContent = "Disconnected";
        }
      });

      ws.addEventListener("error", () => {
        els.backendStatusText.textContent = "Error";
      });
    });
  }

  function closeWebSocket(intentional = true) {
    state.intentionalClose = intentional;
    if (state.wsReconnectTimer) {
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = null;
    }
    if (state.ws) {
      try {
        state.ws.close();
      } catch (_err) {
        // Ignore
      }
      state.ws = null;
    }
    state.isBackendBusy = false;
  }

  function scheduleReconnect() {
    if (state.wsReconnectTimer || state.intentionalClose || !state.stream) return;

    const delayMs = Math.min(15000, 1000 * Math.pow(2, state.wsReconnectAttempt));
    state.wsReconnectAttempt += 1;
    const secs = Math.round(delayMs / 1000);

    els.backendStatusText.textContent = `Reconnecting (${secs}s)`;
    els.wsBannerText.textContent = `Backend disconnected. Reconnecting in ${secs}s...`;
    els.wsBanner.classList.remove("hidden");

    state.wsReconnectTimer = setTimeout(() => {
      state.wsReconnectTimer = null;
      if (!state.intentionalClose && state.stream) {
        connectWebSocket().catch(() => {});
      }
    }, delayMs);
  }

  function sendWsMessage(payload) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    state.ws.send(JSON.stringify(payload));
    return true;
  }

  /* ==========================================================================
     FRAME CAPTURE & STREAMING (~150ms, DROP IF BACKEND BUSY)
     ========================================================================== */
  function captureJpegFrame() {
    const video = els.hiddenVideo;
    if (!state.stream || video.readyState < 2 || !video.videoWidth) {
      return null;
    }

    const w = 640;
    const h = 480;
    if (els.offscreenCanvas.width !== w || els.offscreenCanvas.height !== h) {
      els.offscreenCanvas.width = w;
      els.offscreenCanvas.height = h;
    }

    offscreenCtx.save();
    if (MIRROR_FRAME) {
      offscreenCtx.translate(w, 0);
      offscreenCtx.scale(-1, 1);
    }
    offscreenCtx.drawImage(video, 0, 0, w, h);
    offscreenCtx.restore();

    return els.offscreenCanvas.toDataURL("image/jpeg", JPEG_QUALITY);
  }

  function startScanningLoop() {
    stopScanningLoop();
    state.isScanning = true;
    state.isFinalizingClose = false;
    state.latestCloseReading = null;
    state.lastObjectSeenAt = Date.now();
    els.hintBanner.classList.add("hidden");

    state.frameTimer = setInterval(() => {
      if (!state.isScanning || state.isBackendBusy) return;
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

      const image = captureJpegFrame();
      if (!image) return;

      state.isBackendBusy = true;
      state.busyResetTimer = setTimeout(() => {
        state.isBackendBusy = false;
      }, 5000);

      sendWsMessage({ type: "frame", image });
    }, FRAME_INTERVAL_MS);
  }

  function stopScanningLoop() {
    state.isScanning = false;
    state.isBackendBusy = false;
    if (state.frameTimer) {
      clearInterval(state.frameTimer);
      state.frameTimer = null;
    }
    if (state.busyResetTimer) {
      clearTimeout(state.busyResetTimer);
      state.busyResetTimer = null;
    }
  }

  /* ==========================================================================
     SERVER MESSAGES & CONTINUOUS CAPTURE FLOW
     ========================================================================== */
  function handleServerMessage(msg) {
    if (msg.type === "ready") {
      els.backendStatusText.textContent = `Ready (${String(msg.device || "cpu").toUpperCase()})`;
      return;
    }

    if (msg.type === "baseline_result") {
      if (msg.ok) {
        els.calStatusText.textContent = msg.source === "auto" ? "Neutral auto" : "Auto baseline";
      }
      return;
    }

    if (msg.type === "calibration_result") {
      if (msg.ok) {
        els.calStatusText.textContent = msg.source === "paper" ? "White paper" : "Auto baseline";
        showCopiedPill(msg.message || "Calibrated");
      } else {
        showCopiedPill(msg.message || "Calibration failed");
      }
      return;
    }

    if (msg.type === "analysis") {
      state.isBackendBusy = false;
      if (state.busyResetTimer) {
        clearTimeout(state.busyResetTimer);
        state.busyResetTimer = null;
      }
      if (!state.isScanning) return;
      processAnalysis(msg);
      return;
    }

    if (msg.type === "frame_error" || msg.type === "error") {
      state.isBackendBusy = false;
    }
  }

  function setPromptText(text) {
    if (state.currentPromptText === text) return;
    state.currentPromptText = text;

    if (state.promptSwapTimer) {
      clearTimeout(state.promptSwapTimer);
    }
    els.centerPrompt.classList.add("swap-out");
    state.promptSwapTimer = setTimeout(() => {
      state.promptSwapTimer = null;
      els.centerPrompt.textContent = text;
      els.centerPrompt.classList.remove("swap-out");
    }, 110);
  }

  function setProgressUI(visible, text, percent = 0) {
    setPromptText(text);
    els.progressTrack.classList.toggle("hidden", !visible);
    els.progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }

  function idlePromptText() {
    return state.currentResult ? "Hold up the next thing" : "Hold up an object";
  }

  function processAnalysis(analysis) {
    const proximity = Number(analysis.proximity || 0);

    // During the 560ms full-white reading window, keep accepting fresher lit readings
    if (state.isFinalizingClose) {
      if (analysis.state === "close" && analysis.hex) {
        state.latestCloseReading = analysis;
      }
      return;
    }

    if (analysis.state === "searching") {
      // User moved previous object away: return cleanly to pure white light for accurate next read
      if (state.waitingForNextObject) {
        state.waitingForNextObject = false;
      }
      setWhiteLightOpacity(0);
      setProgressUI(false, idlePromptText(), 0);

      if (!state.currentResult && Date.now() - state.lastObjectSeenAt >= NO_OBJECT_HINT_MS) {
        els.hintBanner.classList.remove("hidden");
      }
      return;
    }

    // Object present in center
    state.lastObjectSeenAt = Date.now();
    els.hintBanner.classList.add("hidden");
    tryLockExposureAndWhiteBalance();

    // Prevent immediate re-capture of the exact same stationary object right after a scan
    if (state.waitingForNextObject) {
      if (Date.now() - state.lastCaptureAt < NEXT_OBJECT_COOLDOWN_MS) {
        return;
      }
      state.waitingForNextObject = false;
    }

    if (analysis.state === "approaching") {
      const t = Math.max(0, Math.min(1, (proximity - 0.09) / (0.28 - 0.09)));
      const lightOpacity = 0.45 + t * 0.50;
      const pct = Math.round(20 + t * 52);
      const labelPrompt = t < 0.5 ? "Hold it still" : "Hold still";

      setWhiteLightOpacity(lightOpacity);
      setProgressUI(true, labelPrompt, pct);
      return;
    }

    if (analysis.state === "close" && analysis.hex) {
      state.latestCloseReading = analysis;
      state.isFinalizingClose = true;

      // Full white illumination + thin horizontal progress line completing to 100%
      setWhiteLightOpacity(1);
      setProgressUI(true, "Reading its color", 96);

      state.litResetTimer = setTimeout(() => {
        state.litResetTimer = null;
        if (state.isFinalizingClose) {
          sendWsMessage({ type: "reset_scan" });
        }
      }, LIT_RESET_DELAY_MS);

      state.closeHoldTimer = setTimeout(() => {
        state.closeHoldTimer = null;
        finalizeCloseResult();
      }, CLOSE_HOLD_MS);
    }
  }

  function finalizeCloseResult() {
    const reading = state.latestCloseReading;
    sendWsMessage({ type: "reset_scan" });

    if (!reading || !reading.hex) {
      state.isFinalizingClose = false;
      setWhiteLightOpacity(0);
      setProgressUI(false, idlePromptText(), 0);
      return;
    }

    state.waitingForNextObject = true;
    state.lastCaptureAt = Date.now();
    state.scanCount += 1;

    const record = buildColorRecord(reading, state.scanCount);
    addToHistory(record);

    // Signature "Got it" liquid color pour expanding downward from top-center webcam
    setProgressUI(false, "Got it", 100);
    clearWaveAnimations();

    els.colorWave.style.background = `radial-gradient(circle, ${record.hex} 0%, ${record.hex} 62%, rgba(${record.rgb[0]}, ${record.rgb[1]}, ${record.rgb[2]}, 0) 82%)`;
    void els.colorWave.offsetWidth;
    els.colorWave.classList.add("expanding");

    state.waveMidTimer = setTimeout(() => {
      state.waveMidTimer = null;
      applyContrastTheme(record.luminance > 0.179);
    }, 300);

    state.waveTimer = setTimeout(() => {
      state.waveTimer = null;
      state.isFinalizingClose = false;
      applyCapturedColor(record, true);
      els.colorWave.classList.remove("expanding");
      els.colorWave.style.opacity = "0";
    }, 700);
  }

  /* ==========================================================================
     BASELINE & WHITE-PAPER CALIBRATION
     ========================================================================== */
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function captureBaselineReading() {
    setWhiteLightOpacity(1);
    setProgressUI(true, "Calibrating ambient light", 50);
    await sleep(BASELINE_HOLD_MS);

    const image = captureJpegFrame();
    if (image) {
      sendWsMessage({ type: "baseline", image });
    }
    setWhiteLightOpacity(0);
    setProgressUI(false, idlePromptText(), 0);
  }

  async function runStartFlow() {
    setStageActive(true);
    setProgressUI(false, "Starting webcam...", 0);

    const camOk = await startWebcam();
    if (!camOk) {
      setStageActive(false);
      return;
    }

    enterFullscreenSafe();
    acquireWakeLock();

    try {
      await connectWebSocket();
    } catch (_err) {
      showError(
        "Backend Unavailable",
        "Could not connect to ws://localhost:8000/ws. Ensure python run.py is running."
      );
      stopCameraAndSession(true);
      return;
    }

    await captureBaselineReading();
    startScanningLoop();
  }

  async function runWhitePaperCalibration() {
    closeAllDrawers();
    if (!state.stream) return;

    const wasScanning = state.isScanning;
    if (wasScanning) stopScanningLoop();

    setWhiteLightOpacity(1);
    setProgressUI(true, "Hold white paper in front of webcam", 65);
    await sleep(750);

    const image = captureJpegFrame();
    if (image) {
      sendWsMessage({ type: "calibrate_white", image });
    }

    setWhiteLightOpacity(0);
    setProgressUI(false, idlePromptText(), 0);
    startScanningLoop();
  }

  /* ==========================================================================
     COLOR CONVERSIONS (HEX / RGB / HSL / OKLCH) & RENDERING
     ========================================================================== */
  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h /= 6;
    }

    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
  }

  function rgbToOklch(r, g, b) {
    const toLinear = (c) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const lr = toLinear(r);
    const lg = toLinear(g);
    const lb = toLinear(b);

    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const bk = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

    const C = Math.hypot(a, bk);
    let H = (Math.atan2(bk, a) * 180) / Math.PI;
    if (H < 0) H += 360;

    return {
      L: Math.round(L * 100),
      C: Number(C.toFixed(2)),
      H: Math.round(H)
    };
  }

  function getRelativeLuminance(r, g, b) {
    const lin = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function formatTimestamp(date) {
    const mon = date.toLocaleString("en-US", { month: "short" });
    const day = date.getDate();
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${mon} ${day}, ${hh}:${mm}`;
  }

  function buildColorRecord(analysis, indexNum) {
    const [r, g, b] = analysis.rgb || [0, 0, 0];
    const hsl = rgbToHsl(r, g, b);
    const oklch = rgbToOklch(r, g, b);
    const luminance = getRelativeLuminance(r, g, b);

    return {
      indexStr: String(indexNum).padStart(4, "0"),
      timestamp: formatTimestamp(new Date()),
      hex: analysis.hex,
      rgb: [r, g, b],
      hsl,
      oklch,
      label: String(analysis.label || "Object").replace(/_/g, " "),
      luminance
    };
  }

  function applyCapturedColor(record, autoCopy = false) {
    state.currentResult = record;

    // Fade full screen smoothly from white to the captured color
    setWhiteLightOpacity(0);
    restoreCurrentBackgroundTheme();
    setProgressUI(false, idlePromptText(), 0);

    els.resultHex.textContent = record.hex;
    els.scanMeta.textContent = `${record.indexStr} · ${record.timestamp}`;
    els.objectTag.textContent = record.label;
    els.valuesReadout.textContent =
      `rgb(${record.rgb[0]}, ${record.rgb[1]}, ${record.rgb[2]})  ·  oklch(${record.oklch.L}% ${record.oklch.C} ${record.oklch.H})`;

    if (autoCopy) {
      copyCurrentColor(true);
    }
  }

  /* ==========================================================================
     HISTORY ("Your colors" — LAST 10)
     ========================================================================== */
  function addToHistory(record) {
    state.history.unshift(record);
    if (state.history.length > MAX_HISTORY) {
      state.history.length = MAX_HISTORY;
    }
    state.activeHistoryIdx = 0;
    renderHistory();
  }

  function renderHistory() {
    els.historyList.innerHTML = "";
    if (state.history.length === 0) {
      const empty = document.createElement("span");
      empty.className = "drawer-empty";
      empty.textContent = "No colors captured yet.";
      els.historyList.appendChild(empty);
      return;
    }

    state.history.forEach((item, idx) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "history-tile";
      if (idx === state.activeHistoryIdx) tile.classList.add("active");

      const swatch = document.createElement("span");
      swatch.className = "history-swatch";
      swatch.style.backgroundColor = item.hex;

      const label = document.createElement("span");
      label.className = "history-hex";
      label.textContent = item.hex;

      tile.appendChild(swatch);
      tile.appendChild(label);
      tile.addEventListener("click", () => {
        state.activeHistoryIdx = idx;
        renderHistory();
        applyCapturedColor(item, true);
        closeAllDrawers();
      });

      els.historyList.appendChild(tile);
    });
  }

  /* ==========================================================================
     CLIPBOARD, PILLS, DRAWERS & KEYBOARD SHORTCUTS
     ========================================================================== */
  function getFormattedColor(record, fmt) {
    if (fmt === "rgb") {
      return `rgb(${record.rgb[0]}, ${record.rgb[1]}, ${record.rgb[2]})`;
    }
    if (fmt === "oklch") {
      return `oklch(${record.oklch.L}% ${record.oklch.C} ${record.oklch.H})`;
    }
    return record.hex;
  }

  async function copyCurrentColor(silentIfBlocked = false, forcedFormat = null) {
    if (!state.currentResult) return;
    const fmt = forcedFormat || COPY_FORMATS[state.copyFormatIndex];
    const text = getFormattedColor(state.currentResult, fmt);

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        fallbackCopy(text);
      }
      showCopiedPill(`Copied ${text}`);
    } catch (_err) {
      try {
        fallbackCopy(text);
        showCopiedPill(`Copied ${text}`);
      } catch (_fallbackErr) {
        if (!silentIfBlocked) {
          showCopiedPill(`Ready: ${text}`);
        }
      }
    }
  }

  function fallbackCopy(text) {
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

  function showCopiedPill(message) {
    els.copiedPillText.textContent = message;
    els.copiedPill.classList.remove("hidden");
    if (state.copiedPillTimer) clearTimeout(state.copiedPillTimer);
    state.copiedPillTimer = setTimeout(() => {
      els.copiedPill.classList.add("hidden");
    }, 1800);
  }

  function showError(title, message) {
    els.errorTitle.textContent = title;
    els.errorMessage.textContent = message;
    els.errorBanner.classList.remove("hidden");
  }

  function clearError() {
    els.errorBanner.classList.add("hidden");
  }

  function toggleDrawer(drawer, triggerBtn) {
    const willOpen = drawer.classList.contains("hidden");
    closeAllDrawers();
    if (willOpen) {
      drawer.classList.remove("hidden");
      triggerBtn.setAttribute("aria-expanded", "true");
    }
  }

  function closeAllDrawers() {
    els.colorsDrawer.classList.add("hidden");
    els.infoDrawer.classList.add("hidden");
    els.historyToggleBtn.setAttribute("aria-expanded", "false");
    els.howItWorksBtn.setAttribute("aria-expanded", "false");
  }

  function triggerManualNextScan() {
    if (!state.isActive) return;
    state.waitingForNextObject = false;
    state.isFinalizingClose = false;
    state.currentResult = null;
    if (state.closeHoldTimer) {
      clearTimeout(state.closeHoldTimer);
      state.closeHoldTimer = null;
    }
    if (state.litResetTimer) {
      clearTimeout(state.litResetTimer);
      state.litResetTimer = null;
    }
    clearWaveAnimations();
    sendWsMessage({ type: "reset_scan" });
    setWhiteLightOpacity(0);
    restoreCurrentBackgroundTheme();
    setProgressUI(false, idlePromptText(), 0);
  }

  /* ==========================================================================
     EVENT LISTENERS
     ========================================================================== */
  els.startBtn.addEventListener("click", runStartFlow);
  els.errorRetryBtn.addEventListener("click", runStartFlow);
  els.stopBtn.addEventListener("click", () => stopCameraAndSession(true));

  els.wsReconnectBtn.addEventListener("click", () => {
    state.wsReconnectAttempt = 0;
    connectWebSocket().catch(() => {});
  });

  els.hexDisplayBtn.addEventListener("click", () => copyCurrentColor(false, "hex"));
  els.copyFormatBtn.addEventListener("click", () => copyCurrentColor(false));
  els.scanAgainBtn.addEventListener("click", triggerManualNextScan);

  els.historyToggleBtn.addEventListener("click", () => toggleDrawer(els.colorsDrawer, els.historyToggleBtn));
  els.closeColorsBtn.addEventListener("click", closeAllDrawers);

  els.howItWorksBtn.addEventListener("click", () => toggleDrawer(els.infoDrawer, els.howItWorksBtn));
  els.closeInfoBtn.addEventListener("click", closeAllDrawers);

  els.calibratePaperBtn.addEventListener("click", runWhitePaperCalibration);
  els.resetCalibrationBtn.addEventListener("click", () => {
    sendWsMessage({ type: "reset_calibration" });
    els.calStatusText.textContent = "Auto baseline";
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!els.colorsDrawer.classList.contains("hidden") || !els.infoDrawer.classList.contains("hidden")) {
        closeAllDrawers();
        return;
      }
      if (state.isActive || document.fullscreenElement) {
        stopCameraAndSession(true);
      }
      return;
    }

    if (!state.isActive) return;

    if (e.code === "Space") {
      e.preventDefault();
      triggerManualNextScan();
      return;
    }

    const key = e.key.toLowerCase();

    if ((e.ctrlKey || e.metaKey) && key === "c") {
      const selected = window.getSelection ? window.getSelection().toString() : "";
      if (!selected && state.currentResult) {
        e.preventDefault();
        copyCurrentColor(false, "hex");
      }
      return;
    }

    if (key === "c" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      copyCurrentColor(false);
      return;
    }

    if (key === "v" && !e.ctrlKey && !e.metaKey) {
      state.copyFormatIndex = (state.copyFormatIndex + 1) % COPY_FORMATS.length;
      const fmt = COPY_FORMATS[state.copyFormatIndex];
      els.copyFormatLabel.textContent = `Copy (${fmt}) · V to switch`;
      showCopiedPill(`Copy format: ${fmt.toUpperCase()}`);
      return;
    }

    if (key === "d" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      toggleDrawer(els.colorsDrawer, els.historyToggleBtn);
      return;
    }

    if (e.key === "?") {
      e.preventDefault();
      toggleDrawer(els.infoDrawer, els.howItWorksBtn);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && (state.stream || state.isActive)) {
      stopCameraAndSession(true);
    }
  });

  window.addEventListener("beforeunload", () => {
    stopCameraAndSession(false);
  });
})();
