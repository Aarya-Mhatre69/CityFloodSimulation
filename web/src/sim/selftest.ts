// In-browser numerical self-test (window.__flood.selfTest()): GPU-vs-CPU parity on the real DEM, GPU mass balance over a full
// cloudburst with tide changes, and measured step cost of the GPU solver and the CPU reference. Pauses the live sim while it runs.
import type * as THREE from "three";
import { CpuSolver } from "./cpuSolver";
import type { GpuSolver } from "./gpuSolver";
import type { SimGrid } from "./grid";
import { cflDt, MM_H, cloudburstMmH, type Scenario } from "./params";

export interface SelfTestCtx {
  renderer: THREE.WebGLRenderer; grid: () => SimGrid; solver: () => GpuSolver; scn: Scenario; resetSim: () => void; setPlaying: (p: boolean) => void;
}

export async function runSelfTest(c: SelfTestCtx, opts: { parityIters?: number; skipCpu?: boolean } = {}) {
  const grid = c.grid(), gpu = c.solver(); c.setPlaying(false);
  const out: Record<string, unknown> = { grid: { w: grid.w, h: grid.h, dx: grid.dx, landCells: grid.nLand } };
  const wait = () => new Promise((r) => setTimeout(r, 0));

  // ---- 1. GPU step cost (sync readback closes the timing) ----
  gpu.reset(); gpu.tide = 0;
  for (let i = 0; i < 30; i++) gpu.step(2, 100 * MM_H, 25 * MM_H);   // warm-up + shader compile
  gpu.readStats();
  const costs: number[] = [];
  for (let rep = 0; rep < 5; rep++) {
    const n = 200, t0 = performance.now();
    for (let i = 0; i < n; i++) gpu.step(2, 100 * MM_H, 25 * MM_H);
    gpu.readStats(); costs.push((performance.now() - t0) / n);
  }
  costs.sort((a, b) => a - b);
  out.gpuStepMs = { median: costs[2], min: costs[0], max: costs[4], note: "wall time per step incl. a synchronising readback every 200 steps; 2 passes per step" };
  await wait();

  // ---- 2. parity vs CPU reference, same grid, same fixed dt ----
  if (!opts.skipCpu) {
    const K = opts.parityIters ?? 400, dt = 2, rain = 150 * MM_H, drain = 10 * MM_H;
    gpu.reset(); gpu.tide = 0.5;
    const cpu = new CpuSolver(grid, gpu.manning); cpu.tide = 0.5;
    const tc = performance.now();
    for (let i = 0; i < K; i++) cpu.step(dt, rain, drain);
    const cpuMs = (performance.now() - tc) / K;
    for (let i = 0; i < K; i++) gpu.step(dt, rain, drain);
    const gd = gpu.readDepth(); let maxAbs = 0, sq = 0, n = 0, cmax = 0, gmax = 0, cv = 0, gv = 0, cF = 0, gF = 0;
    for (let k = 0; k < gd.length; k++) {
      if (grid.sea[k]) continue;
      const e = Math.abs(gd[k] - cpu.d[k]); if (e > maxAbs) maxAbs = e; sq += e * e; n++;
      cmax = Math.max(cmax, cpu.d[k]); gmax = Math.max(gmax, gd[k]); cv += cpu.d[k] * grid.psi[k]; gv += gd[k] * grid.psi[k];
      if (cpu.d[k] > 0.1) cF++; if (gd[k] > 0.1) gF++;
    }
    out.parity = {
      steps: K, dt, rainMmH: 150, drainMmH: 10, tideM: 0.5, simSeconds: K * dt,
      maxAbsDepthDiffM: maxAbs, rmseDepthM: Math.sqrt(sq / n), cpuMaxDepthM: cmax, gpuMaxDepthM: gmax,
      storedVolumeRelDiff: Math.abs(gv - cv) / Math.max(cv, 1e-12), floodedCellsCpu: cF, floodedCellsGpu: gF,
      cpuMassBalanceRel: cpu.massBalance().relative, cpuStepMs: cpuMs,
    };
    await wait();
  }

  // ---- 3. GPU mass balance over the full cloudburst script with tide changes ----
  gpu.reset(); gpu.tide = 0; let hC = 0.6, steps = 0, t = 0; const drain = 25 * MM_H;
  while (t < 10800 + 1800) {
    if (t > 3600 && t < 7200) gpu.tide = 1.0; else if (t >= 7200) gpu.tide = 0.2; else gpu.tide = 0;
    const dt = cflDt(grid.dx, hC); gpu.step(dt, cloudburstMmH(t) * MM_H, drain); t += dt; steps++;
    if (steps % 100 === 0) { const s = gpu.readStats(); hC = Math.max(s.maxDepth * 1.3 + 0.1, 0.4, gpu.tide + 0.2); }
  }
  const s = gpu.readStats(), mb = gpu.massBalance(s);
  out.massBalance = {
    scenario: "cloudburst script, drain 25 mm/h, tide 0 -> +1.0 m (1-2 h) -> +0.2 m", simSeconds: t, steps,
    rainVolumeCellM: mb.rainM, storedCellM: s.storedM, drainedCellM: s.drainedM, seaNetOutflowCellM: s.seaNetM,
    residualCellM: mb.residualM, relativeResidual: mb.relative, floodedKm2End: (s.floodedCells * grid.dx * grid.dx) / 1e6, peakFloodedKm2: (s.peakFloodedCells * grid.dx * grid.dx) / 1e6, peakMaxDepthM: s.peakMaxDepth,
    note: "float32 GPU accumulation; identity stored + drained + net sea outflow = rain * landCells (cells x metres)",
  };
  gpu.tide = c.scn.tideM; c.resetSim();
  return out;
}
