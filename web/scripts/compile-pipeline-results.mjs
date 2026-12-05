// results/_runs_pipeline/*.json -> results/web_<date>_pipeline.json (median + spread per tier, bundle sizes). Measured values only.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const root = path.resolve(import.meta.dirname, "../..");
const dir = path.join(root, "results/_runs_pipeline"), dist = path.join(root, "web/dist");
const date = new Date().toISOString().slice(0, 10);
const med = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const spread = (a) => ({ min: Math.min(...a), median: med(a), max: Math.max(...a), n: a.length });
const load = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const tiers = {};
for (const t of ["lite", "balanced", "high", "ultra"]) {
  const rs = fs.readdirSync(dir).filter((f) => f.startsWith(t + "_") && /_\d\.json$/.test(f)).map(load).filter((r) => r.bench);
  if (!rs.length) continue;
  const B = rs.map((r) => r.bench);
  tiers[t] = {
    runs: rs.length, allValidVisible: B.every((b) => b.valid), viewport: B[0].hardware.viewport,
    refreshHzEstimate: spread(B.map((b) => b.refreshHzEstimateFromP50)),
    fpsAvg: spread(B.map((b) => b.fps.avg)), fpsP50: spread(B.map((b) => b.fps.p50)), fpsP95slow: spread(B.map((b) => b.fps.p95slow)),
    frameMsP50: spread(B.map((b) => b.frameMs.p50)), frameMsP95: spread(B.map((b) => b.frameMs.p95)), frameMsMax: spread(B.map((b) => b.frameMs.max)),
    framesOver33ms: spread(B.map((b) => b.framesOver33ms)),
    drawCallsP50: spread(B.map((b) => b.drawCalls.p50)), trianglesDrawnPerFrameP50: spread(B.map((b) => b.triangles.p50)),
    perRun: rs.map((r, i) => ({ run: i + 1, maxFrameMs: +B[i].frameMs.max.toFixed(1), framesOver33ms: B[i].framesOver33ms, framesTotal: B[i].frames, worstFrames: B[i].worstFrames ?? null, trianglesP50: B[i].triangles.p50, drawCallsP50: B[i].drawCalls.p50 })),
    stallNote: "frameMs max / framesOver33ms are reported per run in perRun; single frames of ~220-520 ms occur in most runs (see stallStudy for the empty-page control).",
    buildingsLoaded: spread(B.map((b) => b.buildings)),
    loadToFirstFrameMs: spread(rs.map((r) => r.city.totalLoadMs)), loadWallClockMs: spread(rs.map((r) => r.wallLoadMs)),
    loadStagesMsMedian: Object.fromEntries(Object.keys(rs[0].city.stageMs).map((k) => [k, med(rs.map((r) => r.city.stageMs[k]))])),
    consoleIssues: rs.flatMap((r) => r.consoleIssues),
  };
}
const sd = path.join(root, "results/_runs_stall");
let stallStudy = null;
if (fs.existsSync(path.join(sd, "DONE"))) {
  const grp = (pre) => fs.readdirSync(sd).filter((f) => f.startsWith(pre) && f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(sd, f), "utf8")));
  const sum = (rs) => rs.map((r) => ({ maxFrameMs: +r.bench.frameMs.max.toFixed(1), framesOver33ms: r.bench.framesOver33ms, firstRenderCallMs: +(r.city.firstRenderMs ?? 0).toFixed(1), loadToFirstFrameMs: Math.round(r.city.totalLoadMs) }));
  const ctrl = fs.readdirSync(sd).filter((f) => f.startsWith("control_")).map((f) => JSON.parse(fs.readFileSync(path.join(sd, f), "utf8").trim().split("\n").pop()));
  stallStudy = { note: "A/B of renderer.compile() warm-up (High tier, 3 runs each) and a control: an empty page's rAF loop in the same headed Chrome for 20 s.", withCompile: sum(grp("compile_")), withoutCompile: sum(grp("nocompile_")), emptyPageControl: ctrl };
}
const br = fs.existsSync(path.join(dir, "high_br.json")) ? load("high_br.json") : null;
const files = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? w(p) : files.push(p); } })(path.join(dist, "assets"));
const bundle = Object.fromEntries(files.map((p) => { const b = fs.readFileSync(p); return [path.basename(p), { raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length, brotli: zlib.brotliCompressSync(b).length }]; }));
const man = JSON.parse(fs.readFileSync(path.join(root, "out/navi_mumbai/manifest.json"), "utf8"));
const sum = (k, key) => man[k].chunks.reduce((a, c) => a + c[key], 0);
const out = {
  date, data: "out/navi_mumbai (CTB2/CTT1, manifest v1)", build_date: man.build_date, buildings: man.buildings.count,
  heightSourceShares: man.buildings.height_source_shares,
  dataBytes: { buildingsRaw: sum("buildings", "bytes_raw"), buildingsBr: sum("buildings", "bytes_br"), terrainRaw: sum("terrain", "bytes_raw"), terrainBr: sum("terrain", "bytes_br") },
  bundle, tool: "web/scripts/bench-headless.mjs, headed Chrome (puppeteer-core), ?bench=1 20 s orbit, 1280x720, 3 repeats per tier",
  machine: "Windows 11, i5-13420H, RTX 4050 Laptop; renderer string inside each run file",
  displayRefreshCap: "All runs were vsync-limited by the monitor (see refreshHzEstimate). fps at the cap shows the tier holds the refresh rate; it is NOT a measure of GPU headroom.",
  tiers, stallStudy,
  brotliRun: br ? { tier: br.city.tier, loadToFirstFrameMs: br.city.totalLoadMs, fpsP50: br.bench?.fps.p50, consoleIssues: br.consoleIssues } : null,
  caveats: ["Only one machine (RTX 4050 laptop). No iGPU/phone data.", "Same camera path and window size in all runs."],
};
fs.writeFileSync(path.join(root, `results/web_${date}_pipeline.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
