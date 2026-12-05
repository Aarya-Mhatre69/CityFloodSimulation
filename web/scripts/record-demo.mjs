// Records a short demo video of the app (orbit, time of day, flood scenario) frame by frame, so the result is smooth
// regardless of machine speed. Needs a running server and ffmpeg on PATH.
// Usage: node scripts/record-demo.mjs http://localhost:4174 ../docs/media/demo   ->  demo.mp4 + demo.gif
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const [base = "http://localhost:4174", outPrefix = "../docs/media/demo"] = process.argv.slice(2);
const W = 1280, H = 720, FPS = 24;
const frames = path.resolve(outPrefix + "_frames"); fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true });
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await puppeteer.launch({ executablePath: chrome, headless: "new", protocolTimeout: 600000,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", `--window-size=${W},${H}`, "--disable-background-timer-throttling", "--disable-renderer-backgrounding"] });
const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
let n = 0;
const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const shot = async () => { await settle(); await page.screenshot({ path: path.join(frames, `f${String(n++).padStart(4, "0")}.jpg`), type: "jpeg", quality: 92 }); };
const hour = (h) => page.evaluate((h) => { const t = document.getElementById("tod"); t.value = h; t.dispatchEvent(new Event("input")); }, h);
const view = (y, d, p) => page.evaluate((y, d, p) => window.__city.setView(y, d, p), y, d, p);
const ease = (t) => t * t * (3 - 2 * t);

await page.goto(`${base}/?q=high`, { waitUntil: "load" });
await page.waitForFunction("window.__city && window.__city.ready", { timeout: 120000 });
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Controls")?.click()); // hide the side panel
await new Promise((r) => setTimeout(r, 4000)); // let nearby chunks stream in

// 1) afternoon orbit with shadows (5 s)
await hour(15.5);
for (let i = 0; i < FPS * 5; i++) { const t = ease(i / (FPS * 5)); await view(20 + 70 * t, 1700 - 700 * t, 36 - 4 * t); await shot(); }
// 2) afternoon to night (4 s)
for (let i = 0; i < FPS * 4; i++) { const t = i / (FPS * 4); await hour(15.5 + 6.5 * ease(t)); await view(90 + 30 * t, 1000 + 900 * t, 32 + 6 * t); await shot(); }
// 3) flood scenario at midday: 6 s of video = ~3 simulated hours
await hour(12); await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Flood demo")?.click());
await page.waitForFunction("window.__flood", { timeout: 60000 }); await page.evaluate(() => window.__flood.api.setEnabled(true));
await page.waitForFunction("window.__flood.solver", { timeout: 120000 }); await page.evaluate(() => { window.__flood.setPlaying(false); window.__flood.reset(); });
for (let i = 0; i < FPS * 6; i++) { const t = i / (FPS * 6); await page.evaluate(() => window.__flood.fastForward(75)); await view(120 + 40 * t, 2100 - 400 * t, 40); await shot(); }
await browser.close();

const mp4 = outPrefix + ".mp4", gif = outPrefix + ".gif";
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(frames, "f%04d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-movflags", "+faststart", mp4]);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", "fps=10,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", gif]);
fs.rmSync(frames, { recursive: true, force: true });
console.log(`wrote ${mp4} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB) and ${gif} (${(fs.statSync(gif).size / 1e6).toFixed(1)} MB), ${n} frames`);
