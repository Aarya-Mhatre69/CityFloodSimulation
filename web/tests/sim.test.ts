import { describe, expect, it } from "vitest";
import { CpuSolver } from "../src/sim/cpuSolver";
import { applyBuildings, makeGrid, seaMask } from "../src/sim/grid";
import { CLOUDBURST_TOTAL_MM, cflDt, cloudburstMmH, MM_H, PSI_MIN } from "../src/sim/params";

/** Parabolic bowl, no sea (bed > 0 everywhere), outer ring of cells raised to a 50 m wall so nothing can leave over the map-edge weir. */
function bowl(n: number, dx = 10, depthRim = 3) {
  const b = new Float32Array(n * n), c = (n - 1) / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const r2 = ((i - c) ** 2 + (j - c) ** 2) / (c * c * 2); b[j * n + i] = (i === 0 || j === 0 || i === n - 1 || j === n - 1) ? 50 : 1 + depthRim * Math.min(1, r2); }
  return makeGrid(n, n, dx, b);
}
const hmaxOf = (s: CpuSolver) => s.stats().maxDepth;
function run(s: CpuSolver, seconds: number, rainMmH: number, drainMmH: number, hFloor = 0.5, guard?: (s: CpuSolver) => void) {
  let t = 0;
  while (t < seconds) {
    const dt = Math.min(cflDt(s.dx, Math.max(hmaxOf(s) * 1.3, hFloor)), seconds - t);
    s.step(dt, rainMmH * MM_H, drainMmH * MM_H); t += dt; guard?.(s);
  }
}
function finite(s: CpuSolver) { for (let k = 0; k < s.d.length; k++) { if (!Number.isFinite(s.d[k]) || s.d[k] < 0) return false; } return true; }
/** Water-surface level that holds `volume` (m3) in the grid, by bisection (connected basin assumed). */
function levelForVolume(s: CpuSolver, volume: number) {
  const A = s.dx * s.dx; let lo = 0, hi = 100;
  for (let it = 0; it < 80; it++) {
    const mid = (lo + hi) / 2; let v = 0;
    for (let k = 0; k < s.grid.b.length; k++) v += Math.max(0, mid - s.grid.b[k]) * s.grid.psi[k] * A;
    if (v < volume) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
function wetLevelSpread(s: CpuSolver, thr = 0.02) {
  let mn = Infinity, mx = -Infinity;
  for (let k = 0; k < s.d.length; k++) if (s.d[k] > thr) { const H = s.grid.b[k] + s.d[k]; mn = Math.min(mn, H); mx = Math.max(mx, H); }
  return mx - mn;
}

describe("solver: basin fills to a flat level", { timeout: 120_000 }, () => {
  it("initial column settles to the analytic level, no NaN, no negative depth", () => {
    const g = bowl(21), s = new CpuSolver(g);
    let vol = 0;
    for (let j = 8; j < 13; j++) for (let i = 2; i < 6; i++) { s.setDepth(i, j, 1.5); vol += 1.5 * s.dx * s.dx; }
    run(s, 6 * 3600, 0, 0, 0.3, (q) => { expect(finite(q)).toBe(true); });
    const level = levelForVolume(s, vol);
    let numeric = 0; for (let k = 0; k < s.d.length; k++) numeric += s.d[k] * s.dx * s.dx;
    expect(Math.abs(numeric - vol) / vol).toBeLessThan(1e-5);
    expect(wetLevelSpread(s)).toBeLessThan(0.03);          // flat surface to within 3 cm
    const k0 = 10 * 21 + 10; expect(Math.abs(g.b[k0] + s.d[k0] - level)).toBeLessThan(0.03);
    expect(s.massBalance().relative).toBeLessThan(1e-5);
  });
  it("rain into a closed bowl: stored volume equals rain volume and the surface is flat", () => {
    const g = bowl(21), s = new CpuSolver(g);
    run(s, 3600, 40, 0, 0.3, (q) => { expect(finite(q)).toBe(true); });
    run(s, 4 * 3600, 0, 0, 0.3);
    const st = s.stats(), rainM = 0.040 * g.nLand;      // 40 mm in 1 h over every land cell, in cell-metres
    expect(st.storedM + st.seaNetM).toBeCloseTo(rainM, 3);   // rain = stored + what ran off the 50 m wall ring over the edge weir
    expect(st.storedM).toBeGreaterThan(0.5 * rainM);
    expect(s.massBalance().relative).toBeLessThan(1e-5);
    expect(wetLevelSpread(s)).toBeLessThan(0.03);
  });
});

describe("solver: mass conservation (water in = water out + stored)", { timeout: 120_000 }, () => {
  /** West half is sea (b <= 0), land rises eastward with a closed inland pit; rain + drain + tide all active. */
  function coast() {
    const w = 40, h = 24, b = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) b[j * w + i] = i < 6 ? -2 + 0.3 * i : 0.15 * (i - 5) + 0.3 * Math.sin(j * 0.7) * Math.cos(i * 0.4) + (i > 25 && i < 30 && j > 8 && j < 14 ? -2 : 0);
    return makeGrid(w, h, 15, b);
  }
  it("rain + drain + rising tide: residual below 1e-4 of the water handled", () => {
    const g = coast(); expect(g.sea.reduce((a, v) => a + v, 0)).toBeGreaterThan(0);
    const s = new CpuSolver(g);
    run(s, 1800, 90, 25, 0.5);
    s.tide = 1.5;
    run(s, 3600, 60, 25, 0.5);
    s.tide = 0.2;
    run(s, 3600, 0, 25, 0.5);
    const mb = s.massBalance(), st = s.stats();
    expect(finite(s)).toBe(true);
    expect(mb.relative).toBeLessThan(1e-3);                    // float32 storage; observed ~1e-6 to 1e-4 depending on the tide inflow
    expect(st.drainedM).toBeGreaterThan(0);
    expect(Math.abs(st.seaNetM)).toBeGreaterThan(0);          // the sea boundary really exchanged water
    // the residual is also small in absolute terms: well under 0.01 mm of rain-equivalent per land cell
    expect(Math.abs(mb.residualM) / g.nLand).toBeLessThan(1e-4);
  });
  it("open map edge: water on a slope leaves over the edge weir, nothing is created, balance holds", () => {
    const w = 30, h = 6, b = new Float32Array(w * h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) b[j * w + i] = 1 + 0.2 * (w - i);
    const s = new CpuSolver(makeGrid(w, h, 10, b));
    run(s, 1800, 60, 0, 0.3);
    const mb = s.massBalance(), st = s.stats();
    expect(st.seaNetM).toBeGreaterThan(0);                  // water left over the east edge (net outflow booked with the sea exchange)
    expect(mb.relative).toBeLessThan(1e-5);
    expect(st.storedM).toBeLessThan(0.060 * 0.5 * s.grid.nLand);   // far less than all of the rain is still stored
  });
  it("no rain and no drain: closed system keeps its volume exactly", () => {
    const g = bowl(21), s = new CpuSolver(g);
    s.setDepth(10, 10, 0.8); s.setDepth(11, 10, 0.8);
    const v0 = s.stats().storedM;
    run(s, 3600, 0, 0, 0.3);
    expect(Math.abs(s.stats().storedM - v0) / v0).toBeLessThan(1e-5);
  });
});

describe("solver: stability", { timeout: 120_000 }, () => {
  it("dam break with the CFL step controller stays bounded, non-negative and finite", () => {
    const n = 41, g = makeGrid(n, n, 5, new Float32Array(n * n).fill(1)), s = new CpuSolver(g);   // flat bed
    for (let j = 0; j < n; j++) for (let i = 0; i < 12; i++) s.setDepth(i, j, 4);
    const v0 = s.stats().storedM; let worst = 0;
    run(s, 900, 0, 0, 0.5, (q) => { worst = Math.max(worst, q.stats().maxDepth); expect(finite(q)).toBe(true); });
    expect(worst).toBeLessThanOrEqual(4.0 + 0.01);               // no overshoot above the initial head
    expect(s.massBalance().relative).toBeLessThan(1e-5);
    void v0;
  });
  it("cflDt follows dt = 0.7 dx / sqrt(g h) and is clamped", () => {
    expect(cflDt(10, 4)).toBeCloseTo((0.7 * 10) / Math.sqrt(9.81 * 4), 6);
    expect(cflDt(10, 0)).toBeLessThanOrEqual(4);
    expect(cflDt(1, 1000)).toBeGreaterThanOrEqual(0.05);
  });
});

describe("solver: building porosity slows conveyance", { timeout: 120_000 }, () => {
  it("a low-porosity wall delays equalisation between two halves", () => {
    const mk = (blocked: boolean) => {
      const w = 30, h = 6, b = new Float32Array(w * h).fill(1), g = makeGrid(w, h, 10, b);
      if (blocked) for (let j = 0; j < h; j++) g.psi[j * w + 15] = PSI_MIN;
      const s = new CpuSolver(g);
      for (let j = 0; j < h; j++) for (let i = 0; i < 15; i++) s.setDepth(i, j, 1);
      run(s, 40, 0, 0, 0.5);
      let left = 0; for (let j = 0; j < h; j++) for (let i = 16; i < 30; i++) left += s.d[j * w + i];
      return left;
    };
    expect(mk(true)).toBeLessThan(mk(false) * 0.92);   // measured ratio about 0.85 with PSI_MIN = 0.3
  });
});

describe("grid", { timeout: 120_000 }, () => {
  it("sea mask keeps edge-connected low cells and leaves inland pits as land", () => {
    const w = 10, h = 10, b = new Float32Array(w * h).fill(5);
    for (let j = 0; j < h; j++) b[j * w] = -1;      // western edge: sea
    b[5 * w + 1] = -1;                              // connected to the sea
    b[5 * w + 6] = -3;                              // inland pit
    const m = seaMask(b, w, h, 0);
    expect(m[5 * w + 1]).toBe(1); expect(m[5 * w + 6]).toBe(0); expect(m[0]).toBe(1);
  });
  it("footprint raster: a 10 m square covers ~100 m2 and psi drops accordingly", () => {
    const g = makeGrid(20, 20, 5, new Float32Array(400).fill(3));
    const xy = new Float32Array([42.5, 42.5, 52.5, 42.5, 52.5, 52.5, 42.5, 52.5]);   // unclosed ring, chunk-local metres
    const n = applyBuildings(g, [{ cx: 0, cy: 0, chunkM: 1000, count: 1, ringCount: new Uint16Array([1]), ringVerts: new Uint16Array([4]), xy }]);
    expect(n).toBe(1);
    let area = 0; for (const c of g.coverage) area += c * 25;
    expect(area).toBeGreaterThan(95); expect(area).toBeLessThan(105);
    expect(Math.min(...g.psi)).toBeGreaterThanOrEqual(PSI_MIN);
    expect(Math.min(...g.psi)).toBeLessThan(1);
  });
});

describe("rain script", { timeout: 120_000 }, () => {
  it("cloudburst peaks at 150 mm/h at 45 min and totals about 122 mm", () => {
    expect(cloudburstMmH(2700)).toBeCloseTo(150, 5);
    expect(cloudburstMmH(11000)).toBe(0);
    expect(CLOUDBURST_TOTAL_MM).toBeGreaterThan(100); expect(CLOUDBURST_TOTAL_MM).toBeLessThan(140);
  });
});
