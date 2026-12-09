// Spot-check, not a validation: where does the scenario put water compared with places the press reports as waterlogged?
// Run locally (needs out/navi_mumbai):  HOTSPOTS=1 npx vitest run tests/hotspots.test.ts   -> writes results/hotspot_check.json
import { describe, it } from "vitest";
import fs from "node:fs"; import path from "node:path";
import { decodeBuildings, decodeTerrain } from "../src/data/formats";
import { CpuSolver } from "../src/sim/cpuSolver";
import { applyBuildings, gridFromHeightfield } from "../src/sim/grid";
import { cflDt, DEFAULTS, FLOOD_THRESHOLD_M, MM_H, rainAt } from "../src/sim/params";

const root = path.resolve(__dirname, "../..");
const out = path.join(root, "out/navi_mumbai");
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
// Landmarks from web/src/cities/navi_mumbai.json. "reported" = a place or area named in 2024-25 news about waterlogging (see results file).
const REPORTED: Record<string, string> = {
  "APMC Fruit & Vegetable Market": "APMC market area reported waterlogged (Free Press Journal, 2025)",
  "Sanpada Station": "Sanpada reported waterlogged in the first heavy showers (news, 2025); the exact spot is not known",
};

describe.skipIf(!process.env.HOTSPOTS)("hotspot spot-check", () => {
  it("runs the default cloudburst and ranks the landmarks", () => {
    const man = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    const lm = JSON.parse(fs.readFileSync(path.join(root, "web/src/cities/navi_mumbai.json"), "utf8")).landmarks;
    const n = man.terrain.grid_n, seg = n - 1, { nx, ny } = man.grid, w = nx * seg + 1, h = ny * seg + 1, data = new Float32Array(w * h);
    for (const r of man.terrain.chunks) { const t = decodeTerrain(ab(fs.readFileSync(path.join(out, r.file))), { cx: r.cx, cy: r.cy, n }); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) data[(t.cy * seg + j) * w + t.cx * seg + i] = t.elev[j * n + i]; }
    const hf = { data, w, h, minE: 0, minN: 0, step: man.chunk_m / seg };
    const grid = gridFromHeightfield(hf, 2);
    applyBuildings(grid, man.buildings.chunks.map((r: any) => decodeBuildings(ab(fs.readFileSync(path.join(out, r.file))))));
    const s = new CpuSolver(grid, DEFAULTS.manning), scn = { ...DEFAULTS };
    let t = 0, hCfl = 0.5;
    while (t < 10800) { const dt = Math.min(cflDt(grid.dx, hCfl), 10800 - t); s.step(dt, rainAt(scn, t) * MM_H, scn.drainMmH * MM_H); t += dt; if (s.steps % 50 === 0) hCfl = Math.max(s.stats().maxDepth * 1.3 + 0.1, 0.4); }
    const land: number[] = []; for (let k = 0; k < s.peak.length; k++) if (!grid.sea[k]) land.push(s.peak[k]);
    land.sort((a, b) => a - b);
    const rank = (v: number) => land.filter((x) => x <= v).length / land.length;
    const R = 200, res = lm.map((l: any) => {
      const e = (l.lon - man.projection.origin_lonlat[0]) * man.projection.m_per_deg[0], nn = (l.lat - man.projection.origin_lonlat[1]) * man.projection.m_per_deg[1];
      let mx = 0, sum = 0, c = 0;
      for (let j = 0; j < grid.h; j++) for (let i = 0; i < grid.w; i++) { const k = j * grid.w + i; if (grid.sea[k]) continue; if (Math.hypot(grid.minE + i * grid.dx - e, grid.minN + j * grid.dx - nn) <= R) { mx = Math.max(mx, s.peak[k]); sum += s.peak[k]; c++; } }
      const mean = c ? sum / c : 0;
      return { name: l.name, peak_depth_max_m: +mx.toFixed(2), peak_depth_mean_m: +mean.toFixed(2), percentile_of_mean_among_land_cells: +(rank(mean) * 100).toFixed(0), reported_waterlogged: REPORTED[l.name] ?? null };
    });
    const st = s.stats();
    fs.writeFileSync(path.join(root, "results/hotspot_check.json"), JSON.stringify({
      date: new Date().toISOString().slice(0, 10), scenario: { ...scn, note: "default scripted cloudburst, 3 h, ~122 mm; drain 25 mm/h assumed; tide 0 m", grid_m: grid.dx, radius_m: R },
      city: { land_cells: land.length, flooded_share_at_peak: +(st.peakFloodedCells / st.nLand).toFixed(3), peak_max_depth_m: +st.peakMaxDepth.toFixed(2), flood_threshold_m: FLOOD_THRESHOLD_M },
      landmarks: res,
      caveat: "Only 2 of 7 landmarks have any press report of waterlogging, and neither is a surveyed point. The scenario is uncalibrated (no drains, pumps, sea walls). Passing or failing this proves nothing either way; it only shows whether the model is wildly off.",
    }, null, 1));
  }, 300000);
});
