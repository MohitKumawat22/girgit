export type CopyFormat = "hex" | "rgb" | "oklch";

export interface HslColor {
  h: number;
  s: number;
  l: number;
}

export interface OklchColor {
  L: number;
  C: number;
  H: number;
}

export interface ColorRecord {
  indexStr: string;
  timestamp: string;
  hex: string;
  rgb: [number, number, number];
  hsl: HslColor;
  oklch: OklchColor;
  label: string;
  luminance: number;
}

export interface AnalysisMessage {
  type: "analysis";
  state: "searching" | "approaching" | "close";
  label: string | null;
  hex: string | null;
  rgb: [number, number, number] | null;
  confidence: number;
  proximity: number;
}

export function rgbToHsl(r: number, g: number, b: number): HslColor {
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

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function rgbToOklch(r: number, g: number, b: number): OklchColor {
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bk = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.hypot(a, bk);
  let H = (Math.atan2(bk, a) * 180) / Math.PI;
  if (H < 0) H += 360;

  return {
    L: Math.round(L * 100),
    C: Number(C.toFixed(2)),
    H: Math.round(H),
  };
}

export function getRelativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function formatTimestamp(date: Date): string {
  const mon = date.toLocaleString("en-US", { month: "short" });
  const day = date.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${mon} ${day}, ${hh}:${mm}`;
}

export function formatColorValue(record: ColorRecord, format: CopyFormat): string {
  if (format === "rgb") {
    return `rgb(${record.rgb[0]}, ${record.rgb[1]}, ${record.rgb[2]})`;
  }
  if (format === "oklch") {
    return `oklch(${record.oklch.L}% ${record.oklch.C} ${record.oklch.H})`;
  }
  return record.hex;
}

export function buildColorRecord(analysis: AnalysisMessage, indexNum: number): ColorRecord {
  const [r, g, b] = analysis.rgb ?? [0, 0, 0];
  return {
    indexStr: String(indexNum).padStart(4, "0"),
    timestamp: formatTimestamp(new Date()),
    hex: analysis.hex ?? "#000000",
    rgb: [r, g, b],
    hsl: rgbToHsl(r, g, b),
    oklch: rgbToOklch(r, g, b),
    label: String(analysis.label ?? "Object").replace(/_/g, " "),
    luminance: getRelativeLuminance(r, g, b),
  };
}
