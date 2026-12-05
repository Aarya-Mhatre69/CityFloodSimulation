// Records the numbers behind the solver unit tests into results/_sim_unit.json (merged into results/sim_<date>.json by the report step).
import { describe, expect, it } from "vitest";
import fs from "node:fs"; import path from "node:path";
import { CpuSolver } from "../src/sim/cpuSolver";
import { makeGrid } from "../src/sim/grid";
import { cflDt, MM_H } from "../src/sim/params";

const dam = (alpha: number, dtFixed?: number) => {
  const n = 41, s = new CpuSolver(makeGrid(n, n, 5, new Float32Array(n * n).fill(1)));
  for (let j = 0; j < n; j++) for (let i = 0; i < 12; i++) s.setDepth(i, j, 4);
  let t = 0, worst = 0, nan = false, neg = false;
  while (t < 600) {
    const dt = dtFixed ?? cflDt(5, Math.max(s.stats().maxDepth * 1.3, 0.5), alpha); s.step(dt, 0, 0); t += dt;
    const st = s.stats(); worst = Math.max(worst, st.maxDepth);
    for (let k = 0; k < s.d.length; k++) { if (!Number.isFinite(s.d[k])) nan = true; else if (s.d[k] < 0) neg = true; }
    if (nan) break;
  }
  return { worstDepthM: worst, nan, negative: neg, massRel: nan ? null : s.massBalance().relative, steps: s.steps, finalDt: dtFixed ?? null };
};

describe("record solver numbers", { timeout: 120_000 }, () => {
  it("dam-break stability vs time step", () => {
    const cfl = dam(0.7), x2 = dam(0.7, 2.0), x6 = dam(0.7, 6.0);   // cflDt(5 m, ~4 m depth) is about 0.5 s
    fs.mkdirSync(path.resolve(__dirname, "../../results"), { recursive: true });
    fs.writeFileSync(path.resolve(__dirname, "../../results/_sim_unit.json"), JSON.stringify({
      date: new Date().toISOString(),
      damBreakFlatBed: { grid: "41x41, dx 5 m, 4 m column on 12 of 41 columns, 600 s", initialMaxDepthM: 4, cflAlpha07: cfl, fixedDt2s_about4xCfl: x2, fixedDt6s_about12xCfl: x6 },
    }, null, 1));
    expect(cfl.nan).toBe(false); expect(cfl.negative).toBe(false); expect(cfl.worstDepthM).toBeLessThanOrEqual(4.01);
  });
  it("mass balance numbers (rain + drain + tide on a coast)", () => {
    const w = 40, h = 24, b = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) b[j * w + i] = i < 6 ? -2 + 0.3 * i : 0.15 * (i - 5) + 0.3 * Math.sin(j * 0.7) * Math.cos(i * 0.4) + (i > 25 && i < 30 && j > 8 && j < 14 ? -2 : 0);
    const s = new CpuSolver(makeGrid(w, h, 15, b)); let t = 0;
    while (t < 9000) { s.tide = t < 1800 ? 0 : t < 5400 ? 1.5 : 0.2; const dt = cflDt(15, Math.max(s.stats().maxDepth * 1.3, 0.5, s.tide + 0.2)); s.step(dt, (t < 3600 ? 90 : 0) * MM_H, 25 * MM_H); t += dt; }
    const mb = s.massBalance(), st = s.stats();
    const prev = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../results/_sim_unit.json"), "utf8"));
    prev.massBalanceCpuCoast = { simSeconds: t, steps: s.steps, rainCellM: mb.rainM, storedCellM: st.storedM, drainedCellM: st.drainedM, seaAndEdgeNetOutflowCellM: st.seaNetM, residualCellM: mb.residualM, relativeResidual: mb.relative };
    fs.writeFileSync(path.resolve(__dirname, "../../results/_sim_unit.json"), JSON.stringify(prev, null, 1));
    expect(mb.relative).toBeLessThan(1e-3);
  });
});
