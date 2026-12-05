import * as THREE from "three";

export type Tier = "lite" | "balanced" | "high" | "ultra";
export const TIERS: Tier[] = ["lite", "balanced", "high", "ultra"];

export interface QualitySettings {
  tier: Tier;
  pixelRatioCap: number;
  maxPixels: number;       // total drawing-buffer pixel budget (width*height after DPR); DPR is lowered to fit
  antialias: boolean;
  terrainStepPx: number;   // heightfield pixels per terrain vertex
  waterLevel: 0 | 1 | 2 | 3;
  windows: boolean;
  drawDistance: number;    // metres: chunk visibility + fog end
  loadRadius: number;      // metres: chunk streaming radius
  lod1: number; lod2: number; // chunk distance thresholds (m)
}

export const SETTINGS: Record<Tier, QualitySettings> = {
  lite:     { tier: "lite",     maxPixels: 2.2e6, pixelRatioCap: 1,   antialias: false, terrainStepPx: 4, waterLevel: 0, windows: false, drawDistance: 3500,  loadRadius: 2800,  lod1: 900,  lod2: 1800 },
  balanced: { tier: "balanced", maxPixels: 3.7e6, pixelRatioCap: 1.5, antialias: false, terrainStepPx: 3, waterLevel: 1, windows: true,  drawDistance: 6000,  loadRadius: 4500,  lod1: 1400, lod2: 3000 },
  high:     { tier: "high",     maxPixels: 6.0e6, pixelRatioCap: 2,   antialias: true,  terrainStepPx: 2, waterLevel: 2, windows: true,  drawDistance: 9000,  loadRadius: 7000,  lod1: 2200, lod2: 4500 },
  ultra:    { tier: "ultra",    maxPixels: 8.4e6, pixelRatioCap: 2.5, antialias: true,  terrainStepPx: 1, waterLevel: 3, windows: true,  drawDistance: 14000, loadRadius: 14000, lod1: 3500, lod2: 7000 },
};

const KEY = "citytwin.quality";
/** An auto result is trusted for this long, and only for the GPU it was measured on. */
export const AUTO_TTL_MS = 14 * 24 * 3600 * 1000;
export interface Pref { tier: Tier; auto: boolean; ts?: number; renderer?: string }

export function loadPref(): Pref | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && TIERS.includes(v.tier)) return { tier: v.tier, auto: !!v.auto, ts: typeof v.ts === "number" ? v.ts : undefined, renderer: typeof v.renderer === "string" ? v.renderer : undefined };
  } catch { /* storage unavailable */ }
  return null;
}
export function savePref(p: Pref) { try { localStorage.setItem(KEY, JSON.stringify({ ...p, ts: p.ts ?? Date.now() })); } catch { /* ignore */ } }
/** A stored auto result is stale after AUTO_TTL_MS, when it has no timestamp (legacy), or when the GPU string changed. */
export function autoPrefFresh(p: Pref, renderer: string, now = Date.now()): boolean {
  return p.auto && p.ts != null && now - p.ts < AUTO_TTL_MS && p.renderer === renderer;
}

/** Largest pixel ratio <= min(dpr, cap) whose drawing buffer fits the tier's pixel budget (css sizes in CSS px). */
export function fitPixelRatio(dpr: number, cap: number, maxPixels: number, cssW: number, cssH: number): number {
  let pr = Math.min(dpr, cap);
  const px = cssW * cssH * pr * pr;
  if (px > maxPixels && cssW * cssH > 0) pr = Math.sqrt(maxPixels / (cssW * cssH));
  return Math.max(0.5, pr);
}

export const SOFTWARE_RE = /SwiftShader|llvmpipe|softpipe|Software|Microsoft Basic Render|WARP/i;
export const MOBILE_GPU_RE = /Mali|Adreno|PowerVR|Apple GPU/i;
/** Pure tier decision from a probe time and GPU facts (unit-tested). */
export function chooseTier(ms: number, name: string, mobile: boolean, pixels = 0): Tier {
  if (SOFTWARE_RE.test(name)) return "lite";
  let tier: Tier = ms < 25 ? "ultra" : ms < 60 ? "high" : ms < 160 ? "balanced" : "lite";
  // The probe renders a fixed 512x512; a 4K panel pushes ~4x more pixels, so step down for very large screens.
  if (pixels > 5e6 && tier === "ultra") tier = "high";
  else if (pixels > 8e6 && tier === "high") tier = "balanced";
  if (MOBILE_GPU_RE.test(name) && (tier === "ultra" || tier === "high")) tier = "balanced";
  if (mobile && (tier === "ultra" || tier === "high")) tier = "balanced";
  return tier;
}
export function stepDown(t: Tier): Tier { const i = TIERS.indexOf(t); return TIERS[Math.max(0, i - 1)]; }

export function gpuString(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const e = gl.getExtension("WEBGL_debug_renderer_info");
  return e ? String(gl.getParameter(e.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
}

export interface ProbeResult { ms: number; renderer: string; tier: Tier }

/** Short GPU probe: fill-rate/ALU bound fragment loop on an offscreen target, timed with a synchronising readback (~100-300 ms).
 *  Thresholds are first guesses, calibrated only on the dev machine; user override always wins. */
export function probeGpu(renderer: THREE.WebGLRenderer): ProbeResult {
  const gl = renderer.getContext();
  const rt = new THREE.WebGLRenderTarget(512, 512, { depthBuffer: false });
  const mat = new THREE.ShaderMaterial({
    vertexShader: "void main(){gl_Position=vec4(position.xy,0.,1.);}",
    fragmentShader: `precision highp float; void main(){ vec2 p=gl_FragCoord.xy/512.; float a=0.; for(int i=0;i<160;i++){ a+=sin(p.x*float(i)+a)*cos(p.y*float(i)-a);} gl_FragColor=vec4(vec3(a*1e-3),1.);}`,
    depthTest: false, depthWrite: false,
  });
  const scene = new THREE.Scene(); const cam = new THREE.Camera();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const px = new Uint8Array(4), prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam); renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, px); // warm-up + compile
  const t0 = performance.now();
  for (let i = 0; i < 8; i++) renderer.render(scene, cam);
  renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, px);
  const ms = performance.now() - t0;
  renderer.setRenderTarget(prev); rt.dispose(); mat.dispose();
  const name = gpuString(gl);
  const mobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 820);
  // 8 passes of a 512x512 x160-iteration loop: ms per probe. Lower is faster.
  const tier = chooseTier(ms, name, mobile, screen.width * screen.height * Math.min(devicePixelRatio || 1, 2) ** 2);
  return { ms, renderer: name, tier };
}
