// Manifest + fetching for the pipeline output (docs/chunk-format.md, schema citytwin-manifest/1).
// Static-host requirements:
//  - Default: the app fetches the raw `*.bin` files (no special headers needed; serve as application/octet-stream).
//  - `?br=1`: fetches `*.bin.br`. The host MUST send `Content-Encoding: br` for those so the browser
//    returns raw bytes; if it does not, the magic check fails and the loader transparently falls back to the raw `.bin`.
//  - Chunks cacheable (Cache-Control: public, max-age=...), manifest.json short-lived. Same-origin: no CORS needed.
//  The vite dev/preview server serves ../out and adds Content-Encoding: br for *.br (see vite.config.ts).
import { fetchWithTimeout } from "./net";

export interface Landmark { name: string; lat: number; lon: number; osm?: string }
export interface ChunkRef { cx: number; cy: number; url: string; urlBr: string; n: number }
export interface TerrainRef { cx: number; cy: number; url: string; urlBr: string }
export interface SourceInfo { id: string; name: string; licence: string; attribution: string; url?: string; pin?: string }
export interface CityManifest {
  id: string; name: string;
  bbox: [number, number, number, number];
  origin: [number, number]; mPerDeg: [number, number];
  chunkM: number; grid: { nx: number; ny: number };
  chunks: ChunkRef[];
  terrain: { n: number; chunks: TerrainRef[] };
  buildingCount: number | null;
  /** Share of buildings with heightSource == estimated; null when the manifest does not say. */
  estimatedShare: number | null;
  heightShares: Record<string, number> | null;
  heightModelNote: string;
  landmarks: Landmark[]; landmarkSource: string;
  attributionShort: string;
  sources: SourceInfo[];
  licence: Record<string, string>;
  buildDate: string;
  /** Names of Overture footprint sub-sources present in this build (from manifest.sources). */
  overtureSubsources: string[];
  /** Ground map (surface + road classes) and tree points, when the build has them. */
  scenery: { groundUrl: string; treesUrl: string; sizeM: [number, number] } | null;
}

const cityModules = import.meta.glob("../cities/*.json", { eager: true, import: "default" }) as Record<string, any>;
const P = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
const useBrotli = P.get("br") === "1";

export const DEFAULT_CITY = "navi_mumbai";
/** Only cities that have a config in src/cities/ may be requested via ?city= (stops arbitrary path injection). */
export const KNOWN_CITIES = Object.keys(cityModules).map((k) => k.replace(/^.*\//, "").replace(/\.json$/, ""));
export function cityIdFromUrl(): string { const c = P.get("city"); return c && KNOWN_CITIES.includes(c) ? c : DEFAULT_CITY; }

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isPair = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && x.every(isNum);
/** Throws a readable error naming the first bad manifest field. Exported for tests. */
export function validateManifest(m: any): void {
  const bad = (f: string): never => { throw new Error(`manifest invalid: ${f}`); };
  if (!m || typeof m !== "object") bad("not an object");
  if (m.schema !== "citytwin-manifest/1") throw new Error(`unsupported manifest schema ${m.schema}`);
  if (!Array.isArray(m.bbox) || m.bbox.length !== 4 || !m.bbox.every(isNum)) bad("bbox");
  if (!isPair(m.projection?.origin_lonlat)) bad("projection.origin_lonlat");
  if (!isPair(m.projection?.m_per_deg) || m.projection.m_per_deg.some((v: number) => v <= 0)) bad("projection.m_per_deg");
  if (!isNum(m.chunk_m) || m.chunk_m < 100 || m.chunk_m > 100000) bad("chunk_m");
  if (!Number.isInteger(m.grid?.nx) || !Number.isInteger(m.grid?.ny) || m.grid.nx < 1 || m.grid.ny < 1) bad("grid");
  if (!m.buildings || !Array.isArray(m.buildings.chunks)) bad("buildings.chunks");
  if (!Number.isInteger(m.terrain?.grid_n) || m.terrain.grid_n < 2 || !Array.isArray(m.terrain.chunks)) bad("terrain");
  for (const kind of ["buildings", "terrain"] as const) {
    for (const c of m[kind].chunks) {
      if (!Number.isInteger(c?.cx) || !Number.isInteger(c?.cy) || typeof c.file !== "string") bad(`${kind}.chunks[] cx/cy/file`);
      if (c.cx < 0 || c.cy < 0 || c.cx >= m.grid.nx || c.cy >= m.grid.ny) bad(`${kind} chunk ${c.cx}_${c.cy} outside grid`);
    }
  }
}

export async function loadManifest(id: string, base: string = import.meta.env.BASE_URL): Promise<CityManifest> {
  const root = `${base}${id}/`;
  const { res, value: m } = await fetchWithTimeout(root + "manifest.json", (r) => (r.ok ? r.json() : Promise.resolve(null)), { cache: "no-cache" });
  if (!res.ok) throw new Error(`manifest.json for "${id}": HTTP ${res.status}`);
  validateManifest(m);
  const q = m.build_date ? `?v=${encodeURIComponent(String(m.build_date))}` : ""; // cache-bust chunk URLs per build
  const b = m.buildings, shares: Record<string, number> | null = b.height_source_shares ?? null;
  // not measured = footprint-prior estimates plus satellite-ML estimates
  const est = shares && typeof shares.estimated === "number" ? shares.estimated + (shares.satellite_ml ?? 0) : null;
  const cfg = cityModules[`../cities/${id}.json`] ?? {};
  const hm = m.height_model;
  return {
    id, name: m.title ?? m.name,
    bbox: m.bbox, origin: m.projection.origin_lonlat, mPerDeg: m.projection.m_per_deg,
    chunkM: m.chunk_m, grid: m.grid,
    chunks: b.chunks.map((c: any) => ({ cx: c.cx, cy: c.cy, n: c.n, url: root + c.file + q, urlBr: root + c.file_br + q })),
    terrain: { n: m.terrain.grid_n, chunks: m.terrain.chunks.map((c: any) => ({ cx: c.cx, cy: c.cy, url: root + c.file + q, urlBr: root + c.file_br + q })) },
    buildingCount: b.count ?? null, estimatedShare: est, heightShares: shares,
    heightModelNote: hm ? `Height model: ${hm.selected ?? "?"}${hm.calibrated === false ? " (not calibrated)" : ""}, fitted on ${hm.n_tagged ?? "?"} tagged buildings.` : "",
    landmarks: m.landmarks ?? cfg.landmarks ?? [], landmarkSource: cfg.source ?? "",
    attributionShort: m.attribution?.ui ?? "© OpenStreetMap contributors, Overture Maps Foundation, Copernicus WorldDEM-30",
    sources: m.sources ?? [], licence: m.licence ?? {}, buildDate: m.build_date ?? "",
    scenery: m.groundmap?.file && m.groundmap?.trees_file ? { groundUrl: root + m.groundmap.file + q, treesUrl: root + m.groundmap.trees_file + q, sizeM: [(m.bbox[2] - m.bbox[0]) * m.projection.m_per_deg[0], (m.bbox[3] - m.bbox[1]) * m.projection.m_per_deg[1]] } : null,
    overtureSubsources: Object.keys(((m.sources ?? []).find((x: any) => x.id === "overture") ?? {}).footprint_dataset_counts ?? {}).filter((n) => n !== "OpenStreetMap"),
  };
}

/** Fetch a chunk file as raw bytes. Brotli only if requested; falls back to the raw file if the bytes are not the expected format. */
export async function fetchBytes(ref: { url: string; urlBr: string }, expectMagic: string, timeoutMs?: number): Promise<ArrayBuffer> {
  const isMagic = (b: ArrayBuffer) => b.byteLength >= 4 && String.fromCharCode(...new Uint8Array(b, 0, 4)) === expectMagic;
  // every attempt is bounded by a 15 s timeout (request + body), so a stalled connection cannot hold a slot forever
  const get = (url: string) => fetchWithTimeout(url, (r) => (r.ok ? r.arrayBuffer() : Promise.resolve(null)), {}, timeoutMs);
  if (useBrotli) {
    try { const { value } = await get(ref.urlBr); if (value && isMagic(value)) return value; } catch { /* fall back */ }
  }
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { res, value } = await get(ref.url);
      if (value) {
        if (isMagic(value)) return value;
        last = `bad magic (not a ${expectMagic} file; SPA fallback?)`; break; // a different file will not appear on retry
      }
      last = `HTTP ${res.status}`; if (res.status === 404) break; // missing file: retrying will not help
    } catch (e: any) { last = String(e?.message ?? e); }
    if (attempt < 2) await new Promise((res) => setTimeout(res, 400 * 2 ** attempt));
  }
  throw new Error(`${ref.url} failed (${last}) after retries`);
}

export const fetchBuildings = (ref: ChunkRef) => fetchBytes(ref, "CTB2");
