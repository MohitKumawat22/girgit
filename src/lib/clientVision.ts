/**
 * On-Device Browser Vision Engine
 * ===============================
 * Pure TypeScript fallback used automatically when no Python /ws backend is
 * reachable (for example, when hosted standalone on Vercel).
 *
 * Implements CIE LAB same-color connected-component proximity detection,
 * shadow/highlight filtering, k=3 LAB clustering, 3-frame median smoothing,
 * and white-paper calibration gains directly on offscreen canvas pixels.
 */

import type { AnalysisMessage } from "@/lib/color";

const SW = 160;
const SH = 120;
const PROXIMITY_APPROACHING = 0.09;
const PROXIMITY_CLOSE = 0.28;
const SMOOTH_WINDOW = 3;

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  // sRGB -> linear
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);

  // Linear RGB -> XYZ (D65)
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  const L = 116 * fy - 16; // 0..100
  const a = 500 * (fx - fy);
  const bk = 200 * (fy - fz);
  return [L, a, bk];
}

function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const invF = (t: number) => {
    const t3 = t * t * t;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
  };

  const x = 0.95047 * invF(fx);
  const y = invF(fy);
  const z = 1.08883 * invF(fz);

  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  const gamma = (u: number) => {
    const clamped = Math.max(0, Math.min(1, u));
    const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(srgb * 255)));
  };

  return [gamma(lr), gamma(lg), gamma(lb)];
}

function medianOfSorted(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
}

export class ClientVisionSession {
  private wbGains: [number, number, number] = [1, 1, 1];
  private recentRgbs: Array<[number, number, number]> = [];
  private searchingStreak = 0;
  private workCanvas: HTMLCanvasElement | null = null;

  resetScan(): void {
    this.recentRgbs = [];
    this.searchingStreak = 0;
  }

  resetCalibration(): void {
    this.wbGains = [1, 1, 1];
  }

  calibrateWhitePaperFromVideo(video: HTMLVideoElement): { ok: boolean; message: string } {
    const data = this.readSmallFrame(video);
    if (!data) return { ok: false, message: "Camera frame unavailable." };

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const y0 = Math.floor(SH * 0.32);
    const y1 = Math.floor(SH * 0.68);
    const x0 = Math.floor(SW * 0.32);
    const x1 = Math.floor(SW * 0.68);

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * SW + x) * 4;
        rs.push(data[i]);
        gs.push(data[i + 1]);
        bs.push(data[i + 2]);
      }
    }

    const mr = medianOfSorted(rs);
    const mg = medianOfSorted(gs);
    const mb = medianOfSorted(bs);
    const avg = (mr + mg + mb) / 3;

    if (avg < 45) {
      return {
        ok: false,
        message: "Paper reading was too dark. Hold white paper closer under brighter screen light.",
      };
    }

    const clampGain = (v: number) => Math.max(0.5, Math.min(2.0, v));
    this.wbGains = [
      clampGain(avg / Math.max(1, mr)),
      clampGain(avg / Math.max(1, mg)),
      clampGain(avg / Math.max(1, mb)),
    ];
    return { ok: true, message: "White-paper calibration applied." };
  }

  analyzeVideo(video: HTMLVideoElement): AnalysisMessage {
    const data = this.readSmallFrame(video);
    if (!data) {
      return this.searchingResult();
    }

    const total = SW * SH;
    const labs = new Float32Array(total * 3);
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const r = Math.min(255, data[p] * this.wbGains[0]);
      const g = Math.min(255, data[p + 1] * this.wbGains[1]);
      const b = Math.min(255, data[p + 2] * this.wbGains[2]);
      const [L, a, bk] = rgbToLab(r, g, b);
      labs[i * 3] = L;
      labs[i * 3 + 1] = a;
      labs[i * 3 + 2] = bk;
    }

    // Central 24% x 24% seed window
    const sy0 = Math.floor(SH * 0.38);
    const sy1 = Math.floor(SH * 0.62);
    const sx0 = Math.floor(SW * 0.38);
    const sx1 = Math.floor(SW * 0.62);

    const seedLs: number[] = [];
    const seedAs: number[] = [];
    const seedBs: number[] = [];
    const seedIndices: number[] = [];

    for (let y = sy0; y < sy1; y++) {
      for (let x = sx0; x < sx1; x++) {
        const idx = y * SW + x;
        seedIndices.push(idx);
        seedLs.push(labs[idx * 3]);
        seedAs.push(labs[idx * 3 + 1]);
        seedBs.push(labs[idx * 3 + 2]);
      }
    }

    const medL = medianOfSorted(seedLs);
    const medA = medianOfSorted(seedAs);
    const medB = medianOfSorted(seedBs);

    if (medL < 8) {
      return this.searchingResult();
    }

    const seedDists = seedIndices.map((idx) =>
      Math.hypot(labs[idx * 3] - medL, labs[idx * 3 + 1] - medA, labs[idx * 3 + 2] - medB)
    );
    const seedMad = medianOfSorted(seedDists);

    // Reject busy/textured room backgrounds or faces
    if (seedMad > 10.5) {
      return this.searchingResult();
    }

    // Connected-component flood fill from center for matching same-color pixels
    const matched = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const d = Math.hypot(labs[i * 3] - medL, labs[i * 3 + 1] - medA, labs[i * 3 + 2] - medB);
      if (d <= 15.0) matched[i] = 1;
    }

    const visited = new Uint8Array(total);
    const componentPixels: number[] = [];
    const queue: number[] = [];

    const centerIdx = Math.floor(SH / 2) * SW + Math.floor(SW / 2);
    if (matched[centerIdx]) {
      queue.push(centerIdx);
      visited[centerIdx] = 1;
    } else {
      for (const idx of seedIndices) {
        if (matched[idx]) {
          queue.push(idx);
          visited[idx] = 1;
          break;
        }
      }
    }

    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      componentPixels.push(cur);
      const cx = cur % SW;
      const cy = Math.floor(cur / SW);

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= SH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= SW || (dx === 0 && dy === 0)) continue;
          const nIdx = ny * SW + nx;
          if (matched[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }
    }

    const proximity = Math.min(1, componentPixels.length / total);
    const confidence = Number(Math.max(0.65, Math.min(0.98, 1 - seedMad / 22)).toFixed(3));

    if (proximity < PROXIMITY_APPROACHING) {
      return this.searchingResult(proximity, confidence);
    }

    if (proximity <= PROXIMITY_CLOSE) {
      this.searchingStreak = 0;
      return {
        type: "analysis",
        state: "approaching",
        label: "Same-Color Object",
        hex: null,
        rgb: null,
        confidence,
        proximity: Number(proximity.toFixed(4)),
      };
    }

    // 'close' state: filter dark shadows & glare, cluster k=3 in LAB, median-smooth
    this.searchingStreak = 0;
    const dominantRgb = this.extractDominantRgb(labs, componentPixels);
    if (!dominantRgb) {
      return {
        type: "analysis",
        state: "approaching",
        label: "Same-Color Object",
        hex: null,
        rgb: null,
        confidence,
        proximity: Number(proximity.toFixed(4)),
      };
    }

    this.recentRgbs.push(dominantRgb);
    if (this.recentRgbs.length > SMOOTH_WINDOW) {
      this.recentRgbs.shift();
    }

    const r = Math.round(medianOfSorted(this.recentRgbs.map((c) => c[0])));
    const g = Math.round(medianOfSorted(this.recentRgbs.map((c) => c[1])));
    const b = Math.round(medianOfSorted(this.recentRgbs.map((c) => c[2])));
    const toHex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
    const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;

    return {
      type: "analysis",
      state: "close",
      label: "Same-Color Object",
      hex,
      rgb: [r, g, b],
      confidence,
      proximity: Number(proximity.toFixed(4)),
    };
  }

  private searchingResult(proximity = 0, confidence = 0): AnalysisMessage {
    this.searchingStreak += 1;
    if (this.searchingStreak >= 3) {
      this.recentRgbs = [];
    }
    return {
      type: "analysis",
      state: "searching",
      label: null,
      hex: null,
      rgb: null,
      confidence,
      proximity: Number(proximity.toFixed(4)),
    };
  }

  private readSmallFrame(video: HTMLVideoElement): Uint8ClampedArray | null {
    if (video.readyState < 2 || !video.videoWidth) return null;
    if (!this.workCanvas) {
      this.workCanvas = document.createElement("canvas");
      this.workCanvas.width = SW;
      this.workCanvas.height = SH;
    }
    const ctx = this.workCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, SW, SH);
    return ctx.getImageData(0, 0, SW, SH).data;
  }

  private extractDominantRgb(
    labs: Float32Array,
    indices: number[]
  ): [number, number, number] | null {
    if (indices.length < 10) return null;

    const valid: Array<[number, number, number]> = [];
    const chromas: number[] = [];
    for (const idx of indices) {
      const L = labs[idx * 3];
      const a = labs[idx * 3 + 1];
      const b = labs[idx * 3 + 2];
      chromas.push(Math.hypot(a, b));
      if (L >= 10 && L <= 96) {
        valid.push([L, a, b]);
      }
    }

    const medChroma = medianOfSorted(chromas);
    let filtered =
      medChroma > 12
        ? valid.filter(([L, a, b]) => !(L > 86 && Math.hypot(a, b) < 8))
        : valid;

    if (filtered.length < 10) {
      filtered = valid.length >= 10 ? valid : indices.map((idx) => [labs[idx * 3], labs[idx * 3 + 1], labs[idx * 3 + 2]]);
    }

    // Fast deterministic k=3 clustering in CIE LAB
    const k = Math.min(3, filtered.length);
    const centroids: Array<[number, number, number]> = [];
    for (let c = 0; c < k; c++) {
      const sample = filtered[Math.floor((c * filtered.length) / k)];
      centroids.push([sample[0], sample[1], sample[2]]);
    }

    const assignments = new Int32Array(filtered.length);
    for (let iter = 0; iter < 8; iter++) {
      const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
      for (let i = 0; i < filtered.length; i++) {
        const [L, a, b] = filtered[i];
        let bestCluster = 0;
        let bestDist = Infinity;
        for (let c = 0; c < k; c++) {
          const [cL, ca, cb] = centroids[c];
          const d = (L - cL) * (L - cL) + (a - ca) * (a - ca) + (b - cb) * (b - cb);
          if (d < bestDist) {
            bestDist = d;
            bestCluster = c;
          }
        }
        assignments[i] = bestCluster;
        sums[bestCluster][0] += L;
        sums[bestCluster][1] += a;
        sums[bestCluster][2] += b;
        sums[bestCluster][3] += 1;
      }
      for (let c = 0; c < k; c++) {
        const count = sums[c][3];
        if (count > 0) {
          centroids[c] = [sums[c][0] / count, sums[c][1] / count, sums[c][2] / count];
        }
      }
    }

    const counts = new Array(k).fill(0);
    for (let i = 0; i < filtered.length; i++) {
      counts[assignments[i]] += 1;
    }

    let largest = 0;
    for (let c = 1; c < k; c++) {
      if (counts[c] > counts[largest]) largest = c;
    }

    const [domL, domA, domB] = centroids[largest];
    return labToRgb(domL, domA, domB);
  }
}
