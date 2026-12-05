// FloodResult v1 (schema "floodresult/1"). Source of truth: floodsense/app/api/floodresult.py and
// floodsense/contracts/floodresult-1.schema.json. Fixtures in tests/fixtures/floodresult are copied from there.
// Consumers must refuse a result whose labels are missing (validateFloodResult returns errors).

export type Kind = "model" | "scenario" | "simulator" | "observation";
export type ModelStatus = "validated" | "unvalidated" | "underperforms_baseline" | "failed_sanity" | "unavailable";
export interface FieldData { encoding: "inline" | "f32-b64"; data: number[][] | string }
export interface FloodResult {
  schema: "floodresult/1"; id: string; created_at: string;
  provenance: {
    kind: Kind; producer: string; model_arch?: string | null; model_status?: ModelStatus | null;
    validation_ref?: string | null; derived_from?: string | null; git_sha?: string | null; data_hash?: string | null;
    synthetic_network: boolean; calibrated: boolean; disclaimer: string;
  };
  forcing: { rain_source: "open_meteo_live" | "manual" | "scripted" | "design_storm"; rain_valid_time?: string | null; dt_minutes: number; rain_mm_hr: number[] };
  crs: { kind: "wgs84" | "local_m"; city: string; origin_lonlat?: [number, number] | null };
  time: { t0: string; dt_minutes: number; steps: number };
  geometry: {
    nodes?: { ids: string[]; coords: [number, number][]; elev_m?: number[] | null } | null;
    grid?: { nx: number; ny: number; cell_m: number; origin_m: [number, number] } | null;
  };
  fields: { depth_m: FieldData; flood_risk?: FieldData | null; head_m?: FieldData | null; flow_ls?: FieldData | null };
  summary: { flooded_threshold_m: number; peak_flooded_count: number; peak_flooded_area_m2?: number | null; max_depth_m: number; mass_balance_error_pct?: number | null };
}

export function encodeF32(a: Float32Array): string {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Decode a field to [steps][n] as one Float32Array (row-major). Assumes a little-endian platform (all current browsers). */
export function decodeField(f: FieldData, steps: number): Float32Array {
  if (f.encoding === "inline") {
    if (!Array.isArray(f.data)) throw new Error("inline field data must be an array");
    const n = f.data[0]?.length ?? 0; const out = new Float32Array(f.data.length * n);
    f.data.forEach((row, t) => { if (row.length !== n) throw new Error("inline rows differ in length"); out.set(row, t * n); });
    return out;
  }
  if (typeof f.data !== "string") throw new Error("f32-b64 data must be a string");
  const bin = atob(f.data); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  if (u8.length % 4 || (u8.length / 4) % steps) throw new Error("f32-b64 length does not match time.steps");
  return new Float32Array(u8.buffer);
}

const STATUSES = ["validated", "unvalidated", "underperforms_baseline", "failed_sanity", "unavailable"];

/** Mirrors the Pydantic rules that matter to a renderer. Returns [] when the result may be shown. */
export function validateFloodResult(x: any): string[] {
  const e: string[] = [];
  if (!x || typeof x !== "object") return ["not an object"];
  if (x.schema !== "floodresult/1") e.push(`unsupported schema ${x.schema}`);
  const p = x.provenance;
  if (!p) e.push("missing provenance");
  else {
    if (!["model", "scenario", "simulator", "observation"].includes(p.kind)) e.push("provenance.kind missing/invalid");
    if (typeof p.synthetic_network !== "boolean") e.push("provenance.synthetic_network missing");
    if (typeof p.calibrated !== "boolean") e.push("provenance.calibrated missing");
    if (!p.disclaimer) e.push("provenance.disclaimer missing");
    if (p.kind === "model" && !STATUSES.includes(p.model_status)) e.push("kind 'model' requires model_status");
    if (p.model_status === "validated" && !p.validation_ref) e.push("model_status 'validated' requires validation_ref");
  }
  const g = x.geometry, steps = x.time?.steps;
  if (!Number.isInteger(steps) || steps < 1) e.push("time.steps must be an integer >= 1");
  if (!g || !!g.nodes === !!g.grid) { e.push("geometry needs exactly one of nodes | grid"); return e; }
  const n = g.nodes ? g.nodes.ids?.length : g.grid.nx * g.grid.ny;
  if (g.nodes && g.nodes.coords?.length !== n) e.push("nodes.ids and nodes.coords differ in length");
  if (g.grid && (x.fields?.head_m || x.fields?.flow_ls)) e.push("head_m/flow_ls are node-only fields");
  if (!x.fields?.depth_m) { e.push("fields.depth_m missing"); return e; }
  if (e.length) return e;
  for (const k of ["depth_m", "flood_risk", "head_m", "flow_ls"]) {
    const f = x.fields[k]; if (!f) continue;
    try {
      const a = decodeField(f, steps);
      if (a.length !== steps * n) e.push(`fields.${k} has ${a.length} values, expected ${steps * n}`);
      for (let i = 0; i < a.length; i++) { if (!Number.isFinite(a[i])) { e.push(`fields.${k} contains NaN/inf`); break; } if (k === "depth_m" && a[i] < 0) { e.push("fields.depth_m must be >= 0"); break; } }
    } catch (err) { e.push(`fields.${k}: ${(err as Error).message}`); }
  }
  return e;
}

/** One-line label for the UI, built only from provenance (never hard-coded per source). */
export function provenanceLabel(r: FloodResult): string {
  const p = r.provenance, parts: string[] = [];
  parts.push(p.kind === "model" ? `MODEL (${p.model_status})` : p.kind.toUpperCase());
  if (p.synthetic_network) parts.push("synthetic network");
  parts.push(p.calibrated ? "calibrated" : "uncalibrated");
  return parts.join(" · ");
}

export interface ScenarioExportInput {
  city: string; originLonLat?: [number, number] | null;
  grid: { w: number; h: number; dx: number; minE: number; minN: number };   // minE/minN = centre of cell (0,0)
  depth: Float32Array;                 // w*h, row 0 south
  simTimeS: number; rainMmHr: number[]; rainDtMin: number; rainSource: "manual" | "scripted";
  thresholdM: number; massBalanceErrPct?: number | null; t0?: string; id?: string;
}

/** Snapshot of the local scenario sim as a FloodResult (kind "scenario", one step). */
export function scenarioToFloodResult(s: ScenarioExportInput): FloodResult {
  const d = new Float32Array(s.depth.length); let maxD = 0, wet = 0;
  for (let i = 0; i < d.length; i++) { const v = Math.max(0, Number.isFinite(s.depth[i]) ? s.depth[i] : 0); d[i] = v; if (v > maxD) maxD = v; if (v > s.thresholdM) wet++; }
  const now = new Date().toISOString();
  return {
    schema: "floodresult/1", id: s.id ?? (globalThis.crypto?.randomUUID?.() ?? `scn-${Date.now()}`), created_at: now,
    provenance: { kind: "scenario", producer: "citytwin-sim", synthetic_network: false, calibrated: false,
      disclaimer: "Scenario demo: uncalibrated, not a forecast. Uniform rain, no drain network." },
    forcing: { rain_source: s.rainSource, rain_valid_time: null, dt_minutes: s.rainDtMin, rain_mm_hr: s.rainMmHr },
    crs: { kind: "local_m", city: s.city, origin_lonlat: s.originLonLat ?? null },
    time: { t0: s.t0 ?? now, dt_minutes: Math.max(s.simTimeS / 60, 1e-3), steps: 1 },
    geometry: { grid: { nx: s.grid.w, ny: s.grid.h, cell_m: s.grid.dx, origin_m: [s.grid.minE - s.grid.dx / 2, s.grid.minN - s.grid.dx / 2] } },
    fields: { depth_m: { encoding: "f32-b64", data: encodeF32(d) } },
    summary: { flooded_threshold_m: s.thresholdM, peak_flooded_count: wet, peak_flooded_area_m2: wet * s.grid.dx * s.grid.dx,
      max_depth_m: maxD, mass_balance_error_pct: s.massBalanceErrPct ?? null },
  };
}

// ── Placing a FloodResult on this city's map ─────────────────────────────────

export interface MapFrame { id: string; origin: [number, number]; mPerDeg: [number, number]; bbox: [number, number, number, number] }
export interface SimGridLike { w: number; h: number; dx: number; minE: number; minN: number; sea?: Uint8Array }

/** Why a result cannot be drawn on this map, or null when it can. Never draw a result for another city. */
export function placementError(r: FloodResult, map: MapFrame): string | null {
  if (r.crs.city !== map.id) return `This result is for "${r.crs.city}", not for this map ("${map.id}"). It is not drawn, to avoid showing it in the wrong place.`;
  if (r.geometry.grid && r.crs.kind !== "local_m") return "Grid results must use the city's local metre frame (crs.kind local_m).";
  return null;
}

/** Last time step of a grid result, resampled (nearest cell) onto the simulation grid. Sea and out-of-range cells get 0. */
export function gridDepthOnSim(r: FloodResult, sim: SimGridLike): { depth: Float32Array; covered: number } {
  const g = r.geometry.grid!; const all = decodeField(r.fields.depth_m, r.time.steps);
  const n = g.nx * g.ny, last = all.subarray((r.time.steps - 1) * n, r.time.steps * n);
  const out = new Float32Array(sim.w * sim.h); let covered = 0;
  for (let j = 0; j < sim.h; j++) {
    const sj = Math.floor((sim.minN + j * sim.dx - g.origin_m[1]) / g.cell_m);
    for (let i = 0; i < sim.w; i++) {
      const k = j * sim.w + i, si = Math.floor((sim.minE + i * sim.dx - g.origin_m[0]) / g.cell_m);
      if (si < 0 || sj < 0 || si >= g.nx || sj >= g.ny) continue;
      covered++;
      if (sim.sea && sim.sea[k]) continue;
      const v = last[sj * g.nx + si]; out[k] = Number.isFinite(v) && v > 0 ? v : 0;
    }
  }
  return { depth: out, covered };
}

/** Node positions in local metres (x east, y north) for the last step, dropping nodes outside the map. */
export function nodesOnMap(r: FloodResult, map: MapFrame): { x: Float32Array; y: Float32Array; depth: Float32Array; ids: string[]; dropped: number } {
  const nd = r.geometry.nodes!; const n = nd.ids.length, all = decodeField(r.fields.depth_m, r.time.steps), last = all.subarray((r.time.steps - 1) * n);
  const [w, s, e, nn] = map.bbox, xs: number[] = [], ys: number[] = [], ds: number[] = [], ids: string[] = []; let dropped = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = nd.coords[i]; let x = a, y = b;
    if (r.crs.kind === "wgs84") { if (a < w || a > e || b < s || b > nn) { dropped++; continue; } x = (a - map.origin[0]) * map.mPerDeg[0]; y = (b - map.origin[1]) * map.mPerDeg[1]; }
    else { const W = (e - w) * map.mPerDeg[0], H = (nn - s) * map.mPerDeg[1]; if (x < 0 || y < 0 || x > W || y > H) { dropped++; continue; } }
    xs.push(x); ys.push(y); ds.push(Math.max(0, last[i] || 0)); ids.push(nd.ids[i]);
  }
  return { x: Float32Array.from(xs), y: Float32Array.from(ys), depth: Float32Array.from(ds), ids, dropped };
}
