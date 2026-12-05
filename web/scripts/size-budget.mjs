// Bundle size budget for CI: fails when the initial JS (gzip) or any app chunk grows past the limit. Run after `npm run build`.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const dir = path.resolve(import.meta.dirname, "../dist/assets");
const LIMIT_GZ = Number(process.env.JS_BUDGET_GZ || 170 * 1024);   // main bundle was 141 KB gzip on 2026-11-23
let bad = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
  const gz = zlib.gzipSync(fs.readFileSync(path.join(dir, f))).length;
  const over = gz > LIMIT_GZ; if (over) bad++;
  console.log(`${over ? "OVER " : "ok   "} ${f} ${(gz / 1024).toFixed(1)} KB gzip (limit ${(LIMIT_GZ / 1024).toFixed(0)})`);
}
process.exit(bad ? 1 : 0);
