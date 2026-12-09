// Pure parsers for docs/chunk-format.md (CTB2 buildings, CTT1 terrain). No DOM, usable in workers and tests.
// Input must be the raw (already brotli-decoded) bytes.

export const HEIGHT_SOURCES = ["osm_height", "osm_levels", "overture", "estimated", "satellite_ml"] as const;
export const SRC_ESTIMATED = 3;
/** Heights that are not measured (a footprint prior or a satellite-ML estimate): drawn as "estimated". */
export const isEstimatedSource = (s: number) => s >= SRC_ESTIMATED;

export interface BuildingsChunk {
  cx: number; cy: number; chunkM: number;
  count: number; nRings: number; nVerts: number;
  heightM: Float32Array;      // above own base
  groundM: Float32Array;      // base elevation
  source: Uint8Array;         // 0 osm_height, 1 osm_levels, 2 overture, 3 estimated, 4 satellite_ml
  ringCount: Uint16Array;     // rings per building (ring 0 exterior, rest holes)
  ringVerts: Uint16Array;     // vertices per ring
  xy: Float32Array;           // metres relative to the chunk origin (east, north), unclosed rings
}

const align4 = (o: number) => (o + 3) & ~3;
const magicAt = (dv: DataView) => String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));

/** Thrown for any structurally invalid chunk; `field` names the first offending header/section field. */
export class ChunkFormatError extends Error {
  constructor(readonly format: "CTB2" | "CTT1", readonly field: string, detail: string) {
    super(`${format} chunk invalid (${field}): ${detail}`);
    this.name = "ChunkFormatError";
  }
}

export const MAX_HEIGHT_DM = 10000;   // 1000 m: far above any real building, far below the u16 limit
export const MAX_COORD_DM = 32767;

export interface BuildingsExpect { cx?: number; cy?: number; chunkM?: number; count?: number }

/** Validates, then decodes. Every structural check runs before a typed-array view is created. */
export function decodeBuildings(buf: ArrayBuffer, expect: BuildingsExpect = {}): BuildingsChunk {
  const bad = (f: string, d: string): never => { throw new ChunkFormatError("CTB2", f, d); };
  if (buf.byteLength < 32) bad("header", `${buf.byteLength} bytes, need at least 32`);
  const dv = new DataView(buf);
  if (magicAt(dv) !== "CTB2") throw new ChunkFormatError("CTB2", "magic", `got "${magicAt(dv)}"; is the host sending .br without Content-Encoding?`);
  const nB = dv.getUint32(4, true), nR = dv.getUint32(8, true), nV = dv.getUint32(12, true);
  const cx = dv.getInt32(16, true), cy = dv.getInt32(20, true), chunkM = dv.getUint32(24, true);
  if (nR < nB) bad("nR", `${nR} rings for ${nB} buildings`);
  if (nV < nR * 3) bad("nV", `${nV} vertices for ${nR} rings (>=3 each)`);
  if (chunkM < 1 || chunkM > 100000) bad("chunkM", String(chunkM));
  if (expect.cx !== undefined && expect.cx !== cx) bad("cx", `${cx} != expected ${expect.cx}`);
  if (expect.cy !== undefined && expect.cy !== cy) bad("cy", `${cy} != expected ${expect.cy}`);
  if (expect.chunkM !== undefined && expect.chunkM !== chunkM) bad("chunkM", `${chunkM} != expected ${expect.chunkM}`);
  if (expect.count !== undefined && expect.count !== nB) bad("nB", `${nB} != expected ${expect.count}`);
  // section offsets (plain arithmetic, no views yet)
  const oH = 32, oG = align4(oH + nB * 2), oS = align4(oG + nB * 2), oRC = align4(oS + nB), oRV = align4(oRC + nB * 2);
  const oCo = align4(oRV + nR * 2), end = oCo + nV * 4;
  if (end > buf.byteLength) bad("length", `truncated: need ${end} bytes, have ${buf.byteLength}`);
  if (end !== buf.byteLength) bad("length", `${buf.byteLength - end} trailing bytes`);
  const heightDm = new Uint16Array(buf, oH, nB), groundDm = new Int16Array(buf, oG, nB), source = new Uint8Array(buf, oS, nB);
  const ringCount = new Uint16Array(buf, oRC, nB), ringVerts = new Uint16Array(buf, oRV, nR), co = new Int16Array(buf, oCo, nV * 2);
  let rc = 0;
  for (let i = 0; i < nB; i++) {
    if (ringCount[i] < 1) bad("ringCount", `building ${i} has no ring`);
    if (source[i] > 4) bad("source", `building ${i} source ${source[i]}`);
    if (heightDm[i] > MAX_HEIGHT_DM) bad("heightDm", `building ${i} height ${heightDm[i] / 10} m`);
    rc += ringCount[i];
  }
  if (rc !== nR) bad("ringCount", `sum ${rc} != nR ${nR}`);
  let vc = 0;
  for (let r = 0; r < nR; r++) { if (ringVerts[r] < 3) bad("ringVerts", `ring ${r} has ${ringVerts[r]} vertices`); vc += ringVerts[r]; }
  if (vc !== nV) bad("ringVerts", `sum ${vc} != nV ${nV}`);
  const heightM = new Float32Array(nB), groundM = new Float32Array(nB);
  for (let i = 0; i < nB; i++) { heightM[i] = heightDm[i] / 10; groundM[i] = groundDm[i] / 10; }
  const xy = new Float32Array(nV * 2);
  let k = 0;
  for (let r = 0; r < nR; r++) {
    let x = 0, y = 0;
    for (let i = 0; i < ringVerts[r]; i++, k++) {
      if (i === 0) { x = co[k * 2]; y = co[k * 2 + 1]; } else { x += co[k * 2]; y += co[k * 2 + 1]; }
      if (x > MAX_COORD_DM || x < -MAX_COORD_DM || y > MAX_COORD_DM || y < -MAX_COORD_DM) bad("coords", `ring ${r} vertex ${i} out of range`);
      xy[k * 2] = x / 10; xy[k * 2 + 1] = y / 10;
    }
  }
  return { cx, cy, chunkM, count: nB, nRings: nR, nVerts: nV, heightM, groundM, source: new Uint8Array(source), ringCount: new Uint16Array(ringCount), ringVerts: new Uint16Array(ringVerts), xy };
}

export interface TerrainChunk { cx: number; cy: number; n: number; elev: Float32Array /* metres, row-major, row 0 = south */ }
export interface TerrainExpect { cx?: number; cy?: number; n?: number }

export function decodeTerrain(buf: ArrayBuffer, expect: TerrainExpect = {}): TerrainChunk {
  const bad = (f: string, d: string): never => { throw new ChunkFormatError("CTT1", f, d); };
  if (buf.byteLength < 16) bad("header", `${buf.byteLength} bytes, need at least 16`);
  const dv = new DataView(buf);
  if (magicAt(dv) !== "CTT1") throw new ChunkFormatError("CTT1", "magic", `got "${magicAt(dv)}"`);
  const n = dv.getUint16(4, true), cx = dv.getInt32(8, true), cy = dv.getInt32(12, true);
  if (n < 2) bad("n", String(n));
  if (expect.n !== undefined && expect.n !== n) bad("n", `${n} != expected ${expect.n}`);
  if (expect.cx !== undefined && expect.cx !== cx) bad("cx", `${cx} != expected ${expect.cx}`);
  if (expect.cy !== undefined && expect.cy !== cy) bad("cy", `${cy} != expected ${expect.cy}`);
  const end = 16 + n * n * 2;
  if (buf.byteLength < end) bad("length", `truncated: need ${end} bytes, have ${buf.byteLength}`);
  if (buf.byteLength > align4(end)) bad("length", `${buf.byteLength - end} trailing bytes (only 4-byte alignment padding is allowed)`);
  const dm = new Int16Array(buf, 16, n * n);
  const elev = new Float32Array(n * n);
  for (let i = 0; i < elev.length; i++) elev[i] = dm[i] / 10;
  return { cx, cy, n, elev };
}
