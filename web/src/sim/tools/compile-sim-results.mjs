// Merge per-run benchmark files (results/_runs_sim) and the unit-test numbers (results/_sim_unit.json) into results/sim_<date>.json.
// Usage: node src/sim/tools/compile-sim-results.mjs [runsDir] [out]
import fs from "node:fs";
const dir = process.argv[2] || "../results/_runs_sim", date = new Date().toISOString().slice(0, 10), out = process.argv[3] || `../results/sim_${date}.json`;
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")));
const stat = (v) => { v = v.filter((x) => x != null).sort((a, b) => a - b); return v.length ? { min: v[0], median: v[Math.floor(v.length / 2)], max: v[v.length - 1], n: v.length } : null; };
const tiers = {};
for (const r of files) {
  const t = (tiers[r.tier] ??= { base: [], flood: [] }); (r.flood ? t.flood : t.base).push(r);
}
const summarise = (runs) => runs.length ? {
  runs: runs.length, allValidVisible: runs.every((r) => r.bench.valid),
  refreshHzEstimate: stat(runs.map((r) => r.bench.refreshHzEstimateFromP50)),
  fpsAvg: stat(runs.map((r) => r.bench.fps.avg)), frameMsP50: stat(runs.map((r) => r.bench.frameMs.p50)), frameMsP95: stat(runs.map((r) => r.bench.frameMs.p95)),
  frameMsP99: stat(runs.map((r) => r.bench.frameMs.p99)), frameMsMax: stat(runs.map((r) => r.bench.frameMs.max)), framesOver33ms: stat(runs.map((r) => r.bench.framesOver33ms)),
  drawCallsP50: stat(runs.map((r) => r.bench.drawCalls.p50)), trianglesP50: stat(runs.map((r) => r.bench.triangles.p50)),
  consoleIssues: runs.flatMap((r) => r.consoleIssues),
} : null;
const res = {
  date: new Date().toISOString(), what: "Flood scenario demo (src/sim): frame time with the flood layer on vs off per quality tier, solver step cost, numerical validation",
  tool: "web/src/sim/tools/sim-bench.mjs (puppeteer-core, Chrome headless=new on the real GPU (ANGLE/D3D11), production build via vite preview), ?bench=1 20 s orbit, flood runs add ?flood=1&fscale=600 (cloudburst plays at 600x during the run)",
  machine: files[0]?.bench?.hardware ?? null, chrome: files[0]?.chrome,
  displayRefreshCap: "Runs are vsync-limited by the display; fps at the cap shows the refresh rate was held. Frame-time percentiles and p95/p99 are the informative numbers. Other agents/processes were using the same machine, so absolute numbers carry noise.",
  tiers: {},
  validation: fs.existsSync("../results/_sim_unit.json") ? JSON.parse(fs.readFileSync("../results/_sim_unit.json", "utf8")) : null,
};
for (const [tier, g] of Object.entries(tiers)) {
  const withSt = g.flood.filter((r) => r.selfTest);
  res.tiers[tier] = {
    flood_off: summarise(g.base), flood_on: summarise(g.flood),
    floodInfoAtEndOfBench: g.flood[0]?.bench?.flood ?? null,
    solver: withSt.length ? {
      gridCells: withSt[0].selfTest.grid, gpuStepMs: stat(withSt.map((r) => r.selfTest.gpuStepMs.median)),
      parity: withSt.map((r) => r.selfTest.parity ?? null), massBalance: withSt.map((r) => r.selfTest.massBalance),
    } : null,
  };
}
fs.writeFileSync(out, JSON.stringify(res, null, 1)); console.log("wrote", out);
