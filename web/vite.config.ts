import { defineConfig, type Plugin } from "vite";
// Serve ../out as the site root and send Content-Encoding: br for *.br (what a production static host must also do).
const brHeaders = (): Plugin => ({
  name: "br-headers",
  configureServer(s) { s.middlewares.use(brMw); },
  configurePreviewServer(s) { s.middlewares.use(brMw); },
});
function brMw(req: any, res: any, next: any) {
  if (req.url && /\.br(\?|$)/.test(req.url)) { res.setHeader("Content-Encoding", "br"); res.setHeader("Content-Type", "application/octet-stream"); }
  next();
}
// Content-Security-Policy meta tag, injected for production builds only (vite dev needs inline HMR scripts).
const csp = (): Plugin => ({
  name: "csp-meta", apply: "build",
  transformIndexHtml: (html) => html.replace("<head>", `<head>\n  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" />`),
});
// Security headers a <meta> CSP cannot carry. Emitted as dist/_headers (Netlify / Cloudflare Pages format); other hosts must set the same.
const headersFile = (): Plugin => ({
  name: "security-headers-file", apply: "build",
  generateBundle() {
    const lines = ["/*", "  X-Content-Type-Options: nosniff", "  Referrer-Policy: no-referrer", "  Content-Security-Policy: frame-ancestors 'none'", "  Strict-Transport-Security: max-age=31536000; includeSubDomains", ""];
    this.emitFile({ type: "asset", fileName: "_headers", source: lines.join("\n") });
  },
});
// Release gate (audit F5): publicDir copies out/** (incl. unverified terrain tiles) into dist. A release build must opt in explicitly.
const releaseGate = (): Plugin => ({
  name: "terrain-licence-gate", apply: "build",
  buildStart() {
    if (process.env.CITYTWIN_RELEASE === "1" && process.env.CITYTWIN_TERRAIN_LICENCE_OK !== "1")
      throw new Error("Release build refused: set CITYTWIN_TERRAIN_LICENCE_OK=1 to confirm you keep the Copernicus notices that ship in NOTICE.txt and the About panel (see docs/data-licences.md section 3).");
    if (process.env.CITYTWIN_TERRAIN_LICENCE_OK !== "1") this.warn("dist includes out/** Copernicus-derived terrain tiles: publishing needs the notices in NOTICE.txt (set CITYTWIN_TERRAIN_LICENCE_OK=1 for a release build).");
  },
});
export default defineConfig({
  publicDir: "../out",
  plugins: [brHeaders(), csp(), headersFile(), releaseGate()],
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 900 },
  test: { environment: "node" },
} as any);
