// Usage: node bench.mjs <url> <w> <h> <label>   (headless Chrome, real GPU via ANGLE/D3D11, puppeteer-core)
import puppeteer from "../web/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js";
const [url,W,H,label]=[process.argv[2],+process.argv[3],+process.argv[4],process.argv[5]||""];
const b=await puppeteer.launch({executablePath:"C:/Program Files/Google/Chrome/Application/chrome.exe",headless:"new",
  args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--disable-background-timer-throttling","--disable-renderer-backgrounding","--disable-backgrounding-occluded-windows","--disable-frame-rate-limit=false"]});
const pg=await b.newPage(); await pg.setViewport({width:W,height:H,deviceScaleFactor:1});
const t0=Date.now(); await pg.goto(url,{waitUntil:"load"});
await pg.waitForFunction("window.__result&&window.__result.ready",{timeout:120000});
const wallLoad=Date.now()-t0;
const res=await pg.evaluate("window.__result");
const info=await pg.evaluate(()=>{const c=document.createElement("canvas").getContext("webgl2");const e=c.getExtension("WEBGL_debug_renderer_info");return {gpu:e?c.getParameter(e.UNMASKED_RENDERER_WEBGL):"?",ua:navigator.userAgent}});
const nav=await pg.evaluate("JSON.parse(JSON.stringify(performance.getEntriesByType('navigation')[0]))");
// baseline rAF on idle blank canvas page
const bench=await pg.evaluate("window.runBench(20)");
console.log(JSON.stringify({label,url,viewport:[W,H],wallLoadMs:wallLoad,res,info,domContentLoadedMs:nav.domContentLoadedEventEnd,bench}));
await b.close();
