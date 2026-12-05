// Smoke test of UI behaviours in real Chrome: about panel, mobile layout, fly mode keys, stats panel, quality override persistence.
import puppeteer from "puppeteer-core";
import fs from "node:fs";
const base = process.argv[2] || "http://127.0.0.1:4174/";
const outDir = process.argv[3] || "../results/shots";
const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: "new", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const results = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(w, h, mobile, q = "") {
  const p = await browser.newPage(); await p.setViewport({ width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  await p.goto(base + (q ? "?" + q : ""), { waitUntil: "load" });
  await p.waitForFunction("window.__city && window.__city.ready", { timeout: 60000 }); await wait(1500);
  return { p, errs };
}
// desktop
{
  const { p, errs } = await open(1280, 720, false, "debug=1&q=balanced");
  results.attributionVisibleOnLoad = await p.evaluate(() => { const r = document.getElementById("attrib").getBoundingClientRect(); return r.height > 0 && r.bottom <= innerHeight + 1 && getComputedStyle(document.getElementById("attrib")).visibility === "visible"; });
  results.attributionText = await p.evaluate(() => document.getElementById("attribText").textContent);
  await p.click("#aboutBtn"); await wait(300);
  results.aboutOpen = await p.evaluate(() => !document.getElementById("about").hidden);
  results.aboutHasLicences = await p.evaluate(() => /ODbL/.test(document.getElementById("aboutBody").textContent) && /Copernicus/.test(document.getElementById("aboutBody").textContent));
  await p.screenshot({ path: `${outDir}/ui_about.png` });
  await p.keyboard.press("Escape"); await wait(200);
  results.aboutClosedByEsc = await p.evaluate(() => document.getElementById("about").hidden);
  // fly mode via key F, move with W
  await p.focus("#gl"); await p.keyboard.press("KeyF"); await wait(200);
  const mode1 = await p.evaluate(() => document.getElementById("modeFly").getAttribute("aria-pressed"));
  const y0 = await p.evaluate(() => 0);
  await p.keyboard.down("KeyW"); await wait(800); await p.keyboard.up("KeyW");
  results.flyModeOnF = mode1 === "true";
  await p.screenshot({ path: `${outDir}/ui_fly.png` });
  results.statsText = await p.evaluate(() => document.getElementById("statsText").textContent);
  results.estBadge = await p.evaluate(() => document.getElementById("estText").textContent);
  results.consoleErrors = errs; void y0;
  // quality persistence
  await p.select("#optQuality", "lite"); await wait(600);
  results.storedPref = await p.evaluate(() => localStorage.getItem("citytwin.quality"));
  await p.close();
}
// mobile
{
  const { p, errs } = await open(390, 844, true, "debug=1");
  results.mobileHorizontalOverflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  results.mobileAttribVisible = await p.evaluate(() => { const r = document.getElementById("attrib").getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.height > 0; });
  results.mobileTierFromProbe = await p.evaluate(() => window.__city.tier);
  await p.screenshot({ path: `${outDir}/ui_mobile.png` });
  await p.tap("#menuBtn"); await wait(300);
  await p.screenshot({ path: `${outDir}/ui_mobile_menu.png` });
  results.mobileErrors = errs; await p.close();
}
console.log(JSON.stringify(results, null, 1));
await browser.close();
