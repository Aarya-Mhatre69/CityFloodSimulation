// Flood scenario demo: shared constants and the scripted storm. Pure TS (no DOM, no three) so vitest can import it.
// MODEL STATUS: a simple, uncalibrated physical scenario on the Copernicus DEM. It is NOT FloodSense and NOT a forecast.

export const GRAV = 9.81;
/** Flow depth over a cell-face sill below which a face carries no flow (m). */
export const HMIN = 1e-4;
/** Smallest free-area fraction of a cell (buildings occupy at most 1 - PSI_MIN of a cell). */
export const PSI_MIN = 0.3;
/** Depth used for the 'deep' statistic (m). */
export const DEEP_M = 1.0;
/** A cell counts as flooded when its water depth exceeds this (m). */
export const FLOOD_THRESHOLD_M = 0.1;
/** CFL safety factor for the local-inertial scheme (de Almeida et al. 2012 use 0.7). */
export const CFL_ALPHA = 0.7;
export const DT_MAX = 4;
export const DT_MIN = 0.05;
/** Free-outflow weir coefficient at land edges of the map: Q = EDGE_C * dx * psi * sqrt(g) * d^1.5 (critical-flow-like overfall). */
export const EDGE_C = 0.4;
/** Flux smoothing weight (LISFLOOD-FP default 0.7; 1 = no smoothing). */
export const THETA = 0.7;
export const MM_H = 1 / 3.6e6; // mm/h -> m/s

export type RainMode = "manual" | "cloudburst";

export interface Scenario {
  rainMmH: number;    // manual rain rate (used when mode === "manual")
  drainMmH: number;   // ASSUMPTION: uniform infiltration + storm-drain capacity, removes ponded water at up to this rate
  tideM: number;      // sea level relative to the DEM datum (EGM2008, about mean sea level)
  manning: number;    // ASSUMPTION: uniform Manning roughness (s m^-1/3)
  mode: RainMode;
}
export const DEFAULTS: Scenario = { rainMmH: 60, drainMmH: 25, tideM: 0, manning: 0.04, mode: "cloudburst" };
export const LIMITS = { rainMmH: [0, 200], drainMmH: [0, 100], tideM: [-2, 2.5] } as const;

/** Scripted cloudburst: 8 mm/h background plus a Gaussian burst (peak 150 mm/h at t = 45 min, sigma 18 min), faded out between 2.5 h and 3 h.
 *  Illustrative shape only; it is not a reproduction of any recorded event. */
export function cloudburstMmH(tS: number): number {
  if (tS < 0 || tS >= 10800) return 0;
  const z = (tS - 2700) / 1080;
  const fade = tS < 9000 ? 1 : 1 - smooth((tS - 9000) / 1800);
  return (8 + 142 * Math.exp(-0.5 * z * z)) * fade;
}
function smooth(x: number) { const t = Math.min(Math.max(x, 0), 1); return t * t * (3 - 2 * t); }
/** Total rain depth of the cloudburst script (mm), numerically integrated. */
export const CLOUDBURST_TOTAL_MM = (() => { let s = 0; for (let t = 0; t < 10800; t += 1) s += cloudburstMmH(t + 0.5) / 3600; return s; })();

export function rainAt(s: Scenario, tS: number): number { return s.mode === "cloudburst" ? cloudburstMmH(tS) : s.rainMmH; }

/** Largest stable time step for the explicit local-inertial scheme: dt <= alpha * dx / sqrt(g * hmax). */
export function cflDt(dx: number, hmax: number, alpha = CFL_ALPHA): number {
  return Math.min(DT_MAX, Math.max(DT_MIN, (alpha * dx) / Math.sqrt(GRAV * Math.max(hmax, 0.05))));
}

/** Depth colour ramp used by the water shader and the legend (body colours; deeper = darker). */
export const DEPTH_STOPS: { d: number; rgb: [number, number, number] }[] = [
  { d: 0.0, rgb: [0.50, 0.46, 0.34] },
  { d: 0.3, rgb: [0.24, 0.40, 0.46] },
  { d: 0.8, rgb: [0.10, 0.30, 0.48] },
  { d: 1.5, rgb: [0.05, 0.19, 0.42] },
  { d: 3.0, rgb: [0.02, 0.08, 0.28] },
];
