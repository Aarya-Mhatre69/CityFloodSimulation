import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: "new", args: ["--use-angle=d3d11", "--enable-gpu"] });
const p = await b.newPage(); await p.setViewport({ width: 1100, height: 700 });
const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
await p.goto("http://127.0.0.1:4174/?q=lite&debug=1"); await p.waitForFunction("window.__city&&window.__city.ready"); await new Promise((r) => setTimeout(r, 1500));
await p.evaluate(() => { window.__marker = 1; });
const out = [];
for (const t of ["high", "lite", "ultra", "balanced"]) {
  await p.select("#optQuality", t); await new Promise((r) => setTimeout(r, 1500));
  out.push({ t, marker: await p.evaluate(() => window.__marker), stats: await p.evaluate(() => document.getElementById("statsText").textContent.split("\n").slice(2, 5).join(" | ")) });
}
console.log(JSON.stringify({ out, errs }, null, 1)); await b.close();
