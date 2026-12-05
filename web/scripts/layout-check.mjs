// Real-Chrome checks: panel/timebar overlap at 800x600 + 1280x720, 375x812 touch (orbit, pinch, no h-scroll, footer one line),
// WebGL-unavailable screen, failed-chunk notice + retry, About focus trap, keyboard camera. Prints JSON.
import puppeteer from "puppeteer-core";
const base = process.argv[2] || "http://127.0.0.1:4174/", shots = process.argv[3] || "../results/shots";
const exe = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const res = {};
const gpuArgs = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"];
let browser = await puppeteer.launch({ executablePath: exe, headless: "new", args: gpuArgs });
async function open(w, h, mobile, q = "q=balanced&debug=1", setup) {
  const p = await browser.newPage(); await p.setViewport({ width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const errs = []; p.on("pageerror", (e) => errs.push(e.message));
  if (setup) await setup(p);
  await p.goto(base + "?" + q, { waitUntil: "load" });
  await p.waitForFunction("window.__city && window.__city.ready", { timeout: 60000 }); await wait(1800);
  return { p, errs };
}
const rects = (p) => p.evaluate(() => { const g = (id) => { const e = document.getElementById(id); const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height, vis: getComputedStyle(e).display !== "none" }; }; return { panel: g("panel"), timebar: g("timebar"), attrib: g("attrib"), scrollW: document.documentElement.scrollWidth, innerW: innerWidth }; });
const overlap = (a, b) => a.vis && b.vis && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

for (const [w, h] of [[800, 600], [1280, 720]]) {
  const { p, errs } = await open(w, h, false);
  const r = await rects(p);
  res[`desktop_${w}x${h}`] = { panelOverlapsTimebar: overlap(r.panel, r.timebar), panelOverlapsAttrib: overlap(r.panel, r.attrib), panelBottom: Math.round(r.panel.bottom), timebarTop: Math.round(r.timebar.top), panelScrollable: await p.evaluate(() => { const e = document.getElementById("panel"); return e.scrollHeight > e.clientHeight; }), errs };
  await p.screenshot({ path: `${shots}/layout_${w}x${h}.png` });
  await p.click("#menuBtn"); await wait(200);
  res[`desktop_${w}x${h}`].panelCollapsedByButton = await p.evaluate(() => getComputedStyle(document.getElementById("panel")).display === "none");
  if (w === 1280) {
    // keyboard camera + About focus trap
    await p.focus("#gl"); const v0 = await p.evaluate(() => window.__city.view());
    await p.keyboard.down("ArrowLeft"); await wait(500); await p.keyboard.up("ArrowLeft");
    await p.keyboard.down("Equal"); await wait(500); await p.keyboard.up("Equal");
    const v1 = await p.evaluate(() => window.__city.view());
    res.keyboardCamera = { yawChangedDeg: +(v1.yawDeg - v0.yawDeg).toFixed(1), distBefore: Math.round(v0.dist), distAfter: Math.round(v1.dist) };
    await p.click("#aboutBtn"); await wait(200);
    let inside = true; for (let i = 0; i < 8; i++) { await p.keyboard.press("Tab"); inside = inside && (await p.evaluate(() => document.getElementById("about").contains(document.activeElement))); }
    await p.keyboard.down("Shift"); for (let i = 0; i < 4; i++) { await p.keyboard.press("Tab"); inside = inside && (await p.evaluate(() => document.getElementById("about").contains(document.activeElement))); } await p.keyboard.up("Shift");
    res.aboutFocusTrapHolds = inside;
    res.aboutLinksHttpsOnly = await p.evaluate(() => [...document.querySelectorAll("#about a")].every((a) => a.href.startsWith("https:")));
    await p.keyboard.press("Escape");
    res.footerText = await p.evaluate(() => document.getElementById("attribText").textContent);
    // tier switch shows rebuild notice and does not reload
    await p.evaluate(() => (window.__m = 1));
    await p.select("#optQuality", "ultra"); await wait(10);
    res.tierSwitch = { noticeSeen: await p.evaluate(() => !document.getElementById("notice").hidden), reloaded: !(await p.evaluate(() => window.__m === 1)) };
    await wait(1500); res.tierSwitch.noticeGone = await p.evaluate(() => document.getElementById("notice").hidden);
  }
  await p.close();
}
// mobile touch
{
  const { p, errs } = await open(375, 812, true);
  const r = await rects(p);
  res.mobile = { horizontalScroll: r.scrollW > r.innerW, footerHeightPx: Math.round(r.attrib.h), panelOpenByDefault: r.panel.vis, errs };
  await p.screenshot({ path: `${shots}/layout_375x812.png` });
  await p.tap("#menuBtn"); await wait(300);
  const r2 = await rects(p);
  res.mobile.sheetOverlapsAttrib = overlap(r2.panel, r2.attrib); res.mobile.sheetBottom = Math.round(r2.panel.bottom); res.mobile.attribTop = Math.round(r2.attrib.top);
  await p.screenshot({ path: `${shots}/layout_375x812_sheet.png` });
  await p.tap("#menuBtn"); await wait(200);
  const cdp = await p.createCDPSession();
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((q, i) => ({ x: q[0], y: q[1], id: i })) });
  const v0 = await p.evaluate(() => window.__city.view());
  await touch("touchStart", [[180, 400]]); for (let i = 1; i <= 10; i++) await touch("touchMove", [[180 + i * 12, 400]]); await touch("touchEnd", []);
  await wait(300);
  const v1 = await p.evaluate(() => window.__city.view());
  await touch("touchStart", [[120, 400], [260, 400]]); for (let i = 1; i <= 10; i++) await touch("touchMove", [[120 - i * 8, 400], [260 + i * 8, 400]]); await touch("touchEnd", []);
  await wait(300);
  const v2 = await p.evaluate(() => window.__city.view());
  res.mobile.oneFingerOrbit = { yawBefore: +v0.yawDeg.toFixed(1), yawAfter: +v1.yawDeg.toFixed(1) };
  res.mobile.twoFingerPinchOut = { distBefore: Math.round(v1.dist), distAfter: Math.round(v2.dist) };
  await p.close();
}
// failed chunk: first 6 requests for one chunk file fail, then succeed
{
  let n = 0;
  const { p } = await open(1100, 700, false, "q=lite", async (pg) => {
    await pg.setRequestInterception(true);
    pg.on("request", (rq) => { if (/buildings\/2_2\.bin$/.test(rq.url()) && n++ < 6) rq.respond({ status: 503, body: "x" }); else rq.continue(); });
  });
  await wait(300);
  res.failedChunk = { attempts: n, noticeShown: await p.evaluate(() => !document.getElementById("notice").hidden), text: await p.evaluate(() => document.getElementById("notice").textContent) };
  await wait(9000);
  res.failedChunk.noticeGoneAfterRetry = await p.evaluate(() => document.getElementById("notice").hidden); res.failedChunk.totalAttempts = n;
  await p.close();
}
// terrain tile failure -> error screen with retry
{
  const p = await browser.newPage(); await p.setViewport({ width: 900, height: 600 });
  await p.setRequestInterception(true); p.on("request", (rq) => (/terrain\/\d+_\d+\.bin$/.test(rq.url()) ? rq.respond({ status: 500, body: "x" }) : rq.continue()));
  await p.goto(base + "?q=lite", { waitUntil: "load" }); await wait(6000);
  res.terrainFailure = { errorShown: await p.evaluate(() => !document.getElementById("loadErr").hidden), text: await p.evaluate(() => document.getElementById("loadErr").textContent.slice(0, 120)), retryVisible: await p.evaluate(() => !document.getElementById("loadRetry").hidden) };
  await p.screenshot({ path: `${shots}/error_terrain.png` }); await p.close();
}
// ?city= allowlist
{
  const { p } = await open(900, 600, false, "city=..%2F..%2Fetc&q=lite");
  res.cityAllowlist = { loadedCity: await p.evaluate(() => window.__city.manifest.id) }; await p.close();
}
await browser.close();
// WebGL unavailable
browser = await puppeteer.launch({ executablePath: exe, headless: "new", args: ["--disable-gpu", "--disable-3d-apis", "--disable-webgl", "--disable-webgl2"] });
{
  const p = await browser.newPage(); await p.setViewport({ width: 900, height: 600 }); await p.goto(base, { waitUntil: "load" }); await wait(1500);
  res.noWebGL = { errorText: await p.evaluate(() => document.getElementById("loadErr").textContent.slice(0, 90)), errorVisible: await p.evaluate(() => !document.getElementById("loadErr").hidden) };
  await p.screenshot({ path: `${shots}/error_nowebgl.png` });
}
await browser.close();
console.log(JSON.stringify(res, null, 1));
