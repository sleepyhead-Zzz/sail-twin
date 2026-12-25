import {
  CanvasTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type Texture,
} from "three";
import type { VesselProfileId } from "@/contracts";

export interface VesselInsigniaSpec {
  readonly number: string;
  readonly classMark: string;
  readonly inkColor: string;
  readonly accentColor: string;
}

export const VESSEL_INSIGNIA_SPECS: Readonly<Record<VesselProfileId, VesselInsigniaSpec>> = {
  "trainer-7m": {
    number: "07",
    classMark: "VELA",
    inkColor: "#0f2942",
    accentColor: "#0284c7",
  },
  "racer-11m": {
    number: "11",
    classMark: "VELA",
    inkColor: "#eef4fa",
    accentColor: "#22d3ee",
  },
  "cruiser-13m": {
    number: "13",
    classMark: "VELA",
    inkColor: "#1e293b",
    accentColor: "#b45309",
  },
};

function createTransparentFallbackTexture(): DataTexture {
  const texture = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a crisp 512x512 transparent mainsail insignia & racing sail-number texture
 * (e.g. `VELA` class mark + bold `07` / `11` / `13` numerals).
 * Safely degrades to a 1x1 transparent DataTexture in SSR / happy-dom environments.
 */
export function createSailInsigniaTexture(vesselId: VesselProfileId): Texture {
  if (typeof document === "undefined") {
    return createTransparentFallbackTexture();
  }
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  if (!ctx) {
    return createTransparentFallbackTexture();
  }

  const spec = VESSEL_INSIGNIA_SPECS[vesselId];
  ctx.clearRect(0, 0, 512, 512);

  // Subtle racing class chevron + rule bar above the numerals
  ctx.fillStyle = spec.accentColor;
  ctx.beginPath();
  ctx.moveTo(96, 118);
  ctx.lineTo(416, 118);
  ctx.lineTo(404, 134);
  ctx.lineTo(108, 134);
  ctx.closePath();
  ctx.fill();

  // Class wordmark
  ctx.fillStyle = spec.inkColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '700 54px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillText(spec.classMark, 256, 78);

  // Bold high-contrast sail numerals (readable from both port & starboard)
  ctx.font = '900 248px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillText(spec.number, 256, 308);

  // Clean lower registration rule
  ctx.fillStyle = spec.accentColor;
  ctx.fillRect(148, 434, 216, 12);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates a crisp 256x256 magnetic compass rose card texture for the cockpit binnacle.
 * Safely degrades to a neutral dark DataTexture in SSR / happy-dom environments.
 */
export function createCompassCardTexture(): Texture {
  if (typeof document === "undefined") {
    const tex = new DataTexture(new Uint8Array([16, 24, 36, 255]), 1, 1, RGBAFormat);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  if (!ctx) {
    const tex = new DataTexture(new Uint8Array([16, 24, 36, 255]), 1, 1, RGBAFormat);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const cx = 128;
  const cy = 128;
  ctx.fillStyle = "#0b121c";
  ctx.fillRect(0, 0, 256, 256);

  // Outer brass-tinted ring & graduation ticks every 10 degrees
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 118, 0, Math.PI * 2);
  ctx.stroke();

  for (let deg = 0; deg < 360; deg += 10) {
    const rad = (deg * Math.PI) / 180;
    const major = deg % 30 === 0;
    const r0 = major ? 96 : 106;
    const r1 = 116;
    ctx.strokeStyle = deg === 0 ? "#ef4444" : major ? "#f8fafc" : "#64748b";
    ctx.lineWidth = deg === 0 ? 4 : major ? 2.5 : 1.5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(rad) * r0, cy - Math.cos(rad) * r0);
    ctx.lineTo(cx + Math.sin(rad) * r1, cy - Math.cos(rad) * r1);
    ctx.stroke();
  }

  // Cardinal labels
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '700 26px "Inter", system-ui, sans-serif';
  const cardinals: readonly [string, number, string][] = [
    ["N", 0, "#f87171"],
    ["E", 90, "#f1f5f9"],
    ["S", 180, "#f1f5f9"],
    ["W", 270, "#f1f5f9"],
  ];
  for (const [label, deg, color] of cardinals) {
    const rad = (deg * Math.PI) / 180;
    ctx.fillStyle = color;
    ctx.fillText(label, cx + Math.sin(rad) * 72, cy - Math.cos(rad) * 72);
  }

  // Center compass rose needle
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.moveTo(cx, cy - 38);
  ctx.lineTo(cx + 8, cy);
  ctx.lineTo(cx - 8, cy);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#94a3b8";
  ctx.beginPath();
  ctx.moveTo(cx, cy + 38);
  ctx.lineTo(cx + 8, cy);
  ctx.lineTo(cx - 8, cy);
  ctx.closePath();
  ctx.fill();

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Night-palette chart plotter: depth contours, range rings and the boat. It shows no live figures. */
export function createPlotterTexture(): Texture {
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  const ctx = canvas?.getContext("2d") ?? null;
  if (!canvas || !ctx) {
    const texel = new DataTexture(new Uint8Array([10, 46, 60, 255]), 1, 1, RGBAFormat);
    texel.colorSpace = SRGBColorSpace;
    texel.needsUpdate = true;
    return texel;
  }
  canvas.width = 512;
  canvas.height = 220;
  const sea = ctx.createLinearGradient(0, 0, 512, 220);
  sea.addColorStop(0, "#06222f");
  sea.addColorStop(1, "#0b3a4b");
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, 512, 220);
  ctx.lineWidth = 2;
  for (let i = 0; i < 7; i++) {
    ctx.strokeStyle = `rgba(96, 190, 210, ${0.16 + 0.04 * i})`;
    ctx.beginPath();
    for (let x = 0; x <= 512; x += 8) {
      const y = 208 - i * 17 - 26 * Math.sin(x / 95 + i * 0.35) - 10 * Math.sin(x / 38 + i);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(210, 244, 250, 0.35)";
  for (const radius of [38, 74, 110]) {
    ctx.beginPath();
    ctx.arc(300, 128, radius, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.setLineDash([10, 8]);
  ctx.strokeStyle = "#ffb454";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(300, 128);
  ctx.lineTo(452, 24);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#eafcff";
  ctx.beginPath();
  ctx.moveTo(316, 116);
  ctx.lineTo(303, 142);
  ctx.lineTo(300, 128);
  ctx.lineTo(287, 122);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(4, 16, 23, 0.82)";
  ctx.fillRect(0, 0, 118, 220);
  ctx.fillStyle = "rgba(96, 214, 236, 0.75)";
  for (let i = 0; i < 4; i++) {
    ctx.fillRect(18, 24 + i * 48, 52, 7);
    ctx.fillRect(18, 38 + i * 48, 80, 16);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
