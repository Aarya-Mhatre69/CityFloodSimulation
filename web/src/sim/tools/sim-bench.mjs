// Flood scenario benchmark driver (real Chrome via puppeteer-core, headed so vsync/GPU behave like a user's browser).
// Usage: node src/sim/tools/sim-bench.mjs <baseUrl> <outDir> [--tiers lite,balanced,high,ultra] [--reps 2] [--w 1280 --h 720] [--selftest] [--shots <dir>]
// For each tier and rep: one run without the flood layer and one with ?flood=1&fscale=600 (the full cloudburst plays during the 20 s orbit),
// each saved as <outDir>/<tier>_<flood|base>_<rep>.json. The flood run also runs window.__flood.selfTest() when --selftest is given.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
const a = process.argv.slice(2), base = a[0] || "http://localhost:5174/", outDir = a[1] || "../results/_runs_sim";
const flag = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const tiers = flag("--tiers", "lite,balanced,high,ultra").split(","), reps = +flag("--reps", 2), W = +flag("--w", 1280), H = +flag("--h", 720);
const selftest = a.includes("--selftest"), shots = flag("--shots", "");
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
fs.mkdirSync(outDir, { recursive: true }); if (shots) fs.mkdirSync(shots, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: process.env.HEADED ? false : "new", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", `--window-size=${W},${H + 90}`] });
for (const tier of tiers) for (let rep = 1; rep <= reps; rep++) for (const flood of [false, true]) {
  const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  const logs = []; page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(`${m.type()}: ${m.text()}`); }); page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
  const url = `${base}?bench=1&q=${tier}${flood ? "&flood=1&fscale=600" : ""}`;
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction("window.__city && window.__city.ready", { timeout: 180000 });
  await page.bringToFront();
  await page.waitForFunction("window.__benchDone === true", { timeout: 180000 });
  const bench = await page.evaluate("window.__bench");
  let st = null, shot = "";
  if (flood) {
    if (shots && rep === 1) { shot = `${shots}/sim_${tier}.png`; await page.evaluate(() => { document.getElementById("benchBar").hidden = true; }); await page.screenshot({ path: shot }); }
    if (selftest) st = await page.evaluate(async () => await window.__flood.selfTest({ parityIters: 150 }));
  }
  const res = { url, tier, flood, rep, chrome: await browser.version(), bench, selfTest: st, consoleIssues: logs };
  fs.writeFileSync(`${outDir}/${tier}_${flood ? "flood" : "base"}_${rep}.json`, JSON.stringify(res, null, 1));
  console.log(tier, flood ? "flood" : "base ", rep, "p50", bench.frameMs.p50.toFixed(2), "p95", bench.frameMs.p95.toFixed(2), "fps avg", bench.fps.avg.toFixed(1), "valid", bench.valid, logs.length ? "ISSUES " + logs.slice(0, 2).join(" | ") : "");
  await page.close();
}
await browser.close();
