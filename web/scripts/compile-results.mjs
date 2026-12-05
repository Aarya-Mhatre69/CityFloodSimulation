// Collects results/_runs/*.json (bench-headless output) + dist sizes into results/web_<date>.json. Only measured values.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const root = path.resolve(import.meta.dirname, "../..");
const runsDir = path.join(root, "results/_runs"), dist = path.join(root, "web/dist");
const date = new Date().toISOString().slice(0, 10);
const runs = {};
for (const f of fs.readdirSync(runsDir).filter((x) => x.endsWith(".json"))) {
  const r = JSON.parse(fs.readFileSync(path.join(runsDir, f), "utf8")); const b = r.bench;
  runs[f.replace(".json", "")] = {
    headed: r.headed, viewport: b?.hardware.viewport, dpr: b?.hardware.devicePixelRatio, tier: b?.tier, tierAuto: b?.tierAuto, probeMs: b?.probeMs ?? r.city.probeMs,
    visibility: b?.visibility, valid: b?.valid, frames: b?.frames, refreshHzEstimateFromP50: b?.refreshHzEstimateFromP50,
    fps: b?.fps, frameMs: b?.frameMs, framesOver33ms: b?.framesOver33ms, drawCalls: b?.drawCalls, triangles: b?.triangles,
    buildingsLoaded: b?.buildings, chunksLoaded: b?.chunksLoaded,
    load: { wallClockToReadyMs: r.wallLoadMs, appBootToFirstFrameMs: Math.round(r.city.totalLoadMs), stagesMs: r.city.stageMs },
    consoleIssues: r.consoleIssues,
  };
}
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } })(dist);
const size = (p) => { const b = fs.readFileSync(p); return { raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length, brotli: zlib.brotliCompressSync(b).length }; };
const code = files.filter((p) => /\.(js|css|html)$/.test(p) && !p.includes(`${path.sep}cities${path.sep}`));
const bundle = Object.fromEntries(code.map((p) => [path.relative(dist, p).replace(/\\/g, "/"), size(p)]));
const dataBytes = (sub) => files.filter((p) => p.includes(`${path.sep}cities${path.sep}`) && p.includes(sub)).reduce((a, p) => a + fs.statSync(p).size, 0);
const out = {
  date, tool: "web/scripts/bench-headless.mjs (puppeteer-core driving Chrome, ?bench=1 20 s scripted orbit)",
  machine: "Windows 11, i5-13420H, RTX 4050 Laptop (ANGLE/D3D11); renderer strings in each run", build: "vite production build, three 0.170",
  bundle, dataBytesOnDisk: { buildingChunks: dataBytes(`${path.sep}buildings${path.sep}`), terrainTiles: dataBytes(`${path.sep}terrain${path.sep}`) },
  runs,
  caveats: [
    "Headed runs: the monitor refresh limits fps (refreshHzEstimateFromP50), so they show 'holds the refresh rate', not GPU headroom.",
    "Headless runs have no vsync: uncapped throughput, treat as relative only.",
    "Only the RTX 4050 laptop was measured. No integrated GPU or phone measurements exist yet; the tier thresholds are uncalibrated guesses.",
    "Mobile layout was checked by viewport emulation, not on a phone.",
  ],
};
fs.writeFileSync(path.join(root, `results/web_${date}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
