import type { CityManifest } from "./data/source";

export const $ = (id: string) => document.getElementById(id)!;

/** Safe DOM helpers: all data goes through textContent / createTextNode, never innerHTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e;
}
function link(href: string, text: string) {
  const a = el("a", text);
  try { const u = new URL(href); if (u.protocol === "https:") { a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer"; } } catch { /* not a URL: plain text */ }
  return a;
}
function para(label: string, text: string, url?: string) {
  const p = el("p"); if (label) p.append(el("strong", label + ". ")); p.append(document.createTextNode(text));
  if (url) { p.append(" "); p.append(link(url, "Source")); }
  return p;
}
function table(rows: string[][]) { const t = el("table"); for (const r of rows) { const tr = el("tr"); for (const c of r) tr.append(el("td", c)); t.append(tr); } return t; }

export class Loading {
  private rows = new Map<string, { li: HTMLElement; val: HTMLElement }>();
  private frac = new Map<string, number>();
  private ids: string[];
  constructor(stages: [string, string][], private weights: number[]) {
    const ol = $("stages"); this.ids = stages.map((s) => s[0]);
    for (const [id, label] of stages) {
      const val = el("span", "waiting"), li = el("li"); li.append(el("span", label), val);
      ol.appendChild(li); this.rows.set(id, { li, val }); this.frac.set(id, 0);
    }
  }
  private paint() { let p = 0; this.ids.forEach((id, i) => (p += (this.frac.get(id) ?? 0) * this.weights[i])); $("loadBar").style.width = `${(p * 100).toFixed(1)}%`; }
  start(id: string) { const r = this.rows.get(id)!; r.li.className = "active"; r.val.textContent = "working"; this.paint(); }
  progress(id: string, f: number, text: string) { this.frac.set(id, Math.min(1, Math.max(0, f))); this.rows.get(id)!.val.textContent = text; this.paint(); }
  finish(id: string, text: string) { this.frac.set(id, 1); const r = this.rows.get(id)!; r.li.className = "done"; r.val.textContent = text; this.paint(); }
  hide() { $("loadBar").style.width = "100%"; $("loading").classList.add("done"); }
  error(msg: string, retry = true) {
    $("loading").classList.remove("done");
    const e = $("loadErr"); e.hidden = false; e.textContent = msg;
    const b = $("loadRetry"); b.hidden = !retry; b.onclick = () => location.reload();
  }
}

export function renderAbout(m: CityManifest, tier: string, renderer: string, onToggle: (open: boolean) => void = () => {}) {
  const body = $("aboutBody"); body.replaceChildren();
  const pc = (v: number) => `${(v * 100).toFixed(2)}%`;
  body.append(el("p", `An interactive 3D model of ${m.name} built only from open data. Not a survey, not for navigation or engineering decisions.`), el("h3", "Data and licences"));
  for (const a of m.sources) body.append(para(a.name, `${a.attribution} Licence: ${a.licence}.${a.pin ? ` Pin: ${a.pin}.` : ""}`, a.url));
  for (const [k, v] of Object.entries(m.licence)) body.append(para(k.replace(/_/g, " "), String(v)));
  body.append(el("h3", "Building heights"));
  if (m.estimatedShare == null) body.append(el("p", "The manifest does not state how heights were obtained. Treat all heights as approximate."));
  else {
    body.append(el("p", `${pc(m.estimatedShare)} of buildings have an estimated height (share from manifest.json): from satellite machine-learning estimates where available, otherwise a guess from footprint size. Footprints come from the data; most heights are approximate. ${m.heightModelNote} Estimated buildings are drawn desaturated with hatched roofs; measured ones in amber (toggle: Mark estimated heights).`));
    if (m.heightShares) body.append(table(Object.entries(m.heightShares).map(([k, v]) => [k, pc(v)])));
  }
  body.append(el("h3", "Terrain"), el("p", "Copernicus DEM is a surface model (it includes buildings and trees); the pipeline lowers it under built-up pixels. See the build notes for the measured effect."));
  if (m.buildingCount != null) body.append(el("h3", "Coverage"), el("p", `${m.buildingCount.toLocaleString("en")} buildings in ${m.chunks.length} chunks. Build date ${m.buildDate}.`));
  if (m.landmarks.length) body.append(el("h3", "Landmarks"), el("p", `Coordinates from OpenStreetMap (ODbL)${m.landmarkSource ? `: ${m.landmarkSource}` : ""}.`), table(m.landmarks.map((l) => [l.name, `${l.lat.toFixed(5)}, ${l.lon.toFixed(5)}`, l.osm ?? ""])));
  // FLOOD-SCENARIO HOOK: honesty note for the optional flood demo (src/sim/)
  body.append(el("h3", "Flood scenario (demo)"), el("p", "The optional Flood demo is a simple, uncalibrated shallow-water scenario on the terrain above: uniform rain, one assumed drain capacity, a fixed tide level. It is not a forecast. Footprints act as partial obstacles; drains, pumps, creek bunds and sea defences are not modelled."));
  body.append(el("h3", "Software"), el("p", `three.js (MIT), earcut (ISC). Quality tier: ${tier}. GPU: ${renderer}.`));
  const about = $("about"), open = $("aboutBtn"), close = $("aboutClose");
  const hide = () => { about.hidden = true; onToggle(false); open.focus(); };
  open.onclick = () => { about.hidden = false; onToggle(true); close.focus(); };
  about.addEventListener("keydown", (e: KeyboardEvent) => {      // focus trap while the dialog is open
    if (e.key !== "Tab") return;
    const f = [...about.querySelectorAll<HTMLElement>("a[href], button")].filter((x) => !x.hidden);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1], cur = document.activeElement;
    if (e.shiftKey && (cur === first || !about.contains(cur))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (cur === last || !about.contains(cur))) { e.preventDefault(); first.focus(); }
  });
  close.onclick = hide; about.addEventListener("click", (e) => { if (e.target === about) hide(); });
  addEventListener("keydown", (e: KeyboardEvent) => { if (e.key === "Escape" && !about.hidden) hide(); });
}
