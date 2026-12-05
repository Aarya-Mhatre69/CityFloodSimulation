// Usage: node scripts/bench-headless.mjs "<url>" <out.json> [--headed] [--shots prefix] [--w 1280 --h 720]
// Drives real Chrome (ANGLE/D3D11 GPU), waits for the app's ?bench=1 run, saves window.__bench plus load info.
// --profile swiftshader : software GPU (ANGLE SwiftShader). A worst case for "no usable GPU"; slower than any integrated GPU.
// --profile mobile      : phone-sized viewport (390x844 @3x), touch, mobile UA and 4x CPU throttling. The GPU is still this
//                         machine's, so this is NOT a phone measurement; it shows layout, tier choice and CPU-side cost only.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
const a = process.argv.slice(2);
const url = a[0], out = a[1];
const flag = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const profile = flag("--profile", "gpu");
const mobile = profile === "mobile";
const headed = a.includes("--headed"), shots = flag("--shots", ""), W = +flag("--w", mobile ? 390 : 1280), H = +flag("--h", mobile ? 844 : 720);
const gpuArgs = profile === "swiftshader" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"];
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await puppeteer.launch({
  executablePath: chrome, headless: headed ? false : "new",
  args: [...gpuArgs, `--window-size=${W},${H + 90}`, "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
});
const page = await browser.newPage();
if (mobile) {
  await page.setUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36");
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const cdp = await page.createCDPSession(); await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
} else await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
const logs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(`${m.type()}: ${m.text()}`); });
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
const t0 = Date.now();
await page.goto(url, { waitUntil: "load" });
await page.waitForFunction("window.__city && window.__city.ready", { timeout: 120000 });
const wallLoadMs = Date.now() - t0;
const city = await page.evaluate(() => { const c = window.__city; return { stageMs: c.stageMs, tier: c.tier, renderer: c.renderer, totalLoadMs: c.totalLoadMs, probeMs: c.probeMs, info: c.info() }; });
const click = flag("--click", "");
if (click) { await page.evaluate((t) => [...document.querySelectorAll('#landmarks button')].find((b) => b.textContent === t)?.click(), click); await new Promise((r) => setTimeout(r, 3500)); }
if (shots) for (const [name, hour] of [["sunrise", 6.3], ["midday", 12.5], ["golden", 17.6], ["night", 22]]) {
  await page.evaluate((h) => { const t = document.getElementById("tod"); t.value = h; t.dispatchEvent(new Event("input")); }, hour);
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({ path: `${shots}_${name}.png` });
}
let bench = null;
if (url.includes("bench=1")) {
  await page.waitForFunction("window.__benchDone === true", { timeout: 120000 });
  bench = await page.evaluate("window.__bench");
}
const nav = await page.evaluate(() => JSON.parse(JSON.stringify(performance.getEntriesByType("navigation")[0])));
const res = { url, headed, profile, viewport: { width: W, height: H, deviceScaleFactor: mobile ? 3 : 1, cpuThrottle: mobile ? 4 : 1 }, chrome: await browser.version(), wallLoadMs, domContentLoadedMs: nav.domContentLoadedEventEnd, loadEventMs: nav.loadEventEnd, city, bench, consoleIssues: logs };
if (out) fs.writeFileSync(out, JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 1).slice(0, 3500));
await browser.close();
