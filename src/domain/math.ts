/** Clamps `value` to the closed interval `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Rounds `value` to one decimal place. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Hermite smoothstep interpolation across `[edge0, edge1]`, clamped to `[0, 1]`. */
export function smoothStep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
