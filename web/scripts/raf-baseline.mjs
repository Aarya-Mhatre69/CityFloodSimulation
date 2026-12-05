// Control experiment: empty page rAF loop in the same headed Chrome, to tell browser/OS stalls from app stalls.
import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: false, args: ["--use-angle=d3d11", "--enable-gpu", "--window-size=1280,810"] });
const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
await p.goto("about:blank");
const r = await p.evaluate(() => new Promise((res) => { const d = []; let l = performance.now(), t0 = l; const f = (t) => { d.push([t - l, (t - t0) / 1000]); l = t; if (t - t0 < 20000) requestAnimationFrame(f); else res(d); }; requestAnimationFrame(f); }));
const big = r.filter((x) => x[0] > 100);
console.log(JSON.stringify({ frames: r.length, stallsOver100ms: big.map((x) => ({ ms: +x[0].toFixed(1), atS: +x[1].toFixed(1) })) }));
await b.close();
