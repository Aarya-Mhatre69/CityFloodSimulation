// Chunk mesher (pure, no worker globals so it is unit-testable): CTB2 decode -> earcut -> one merged indexed mesh per chunk.
// World: x = east, y = up, z = -north (metres from city origin); x/z positions are relative to the chunk origin, y is absolute.
import earcut from "earcut";
import { decodeBuildings, isEstimatedSource, type BuildingsExpect } from "./formats";

export interface MeshResult {
  id: string; count: number;
  position: Float32Array; normal: Int8Array; info: Float32Array; index: Uint32Array;
  lod: number[];            // index counts for LOD0 (all), LOD1 (large), LOD2 (largest)
  bbox: [number, number, number, number, number, number];
  tris: number; ms: number; estimated: number;
  /** Buildings dropped because the exterior ring has ~zero area (no walls or roof emitted). */
  degenerate: number;
  /** Buildings whose triangulated roof area deviated >2% from the footprint area (hole-less fallback or no roof used). */
  roofIssues: number;
}

export const SKIRT = 2.5;      // walls extend below the base so slopes never show gaps
/** Minimum drawn height. Pipeline minimum is 0.1 m; below ~0.3 m a box is a z-fighting sliver, so it is lifted to this. */
export const MIN_HEIGHT_M = 0.3;
const LOD_FRAC = [1, 0.35, 0.1];
const MIN_AREA_M2 = 0.01;

const ringArea = (flat: ArrayLike<number>, from: number, nv: number) => {
  let a = 0;
  for (let i = 0; i < nv; i++) { const j = (i + 1) % nv; a += flat[(from + i) * 2] * flat[(from + j) * 2 + 1] - flat[(from + j) * 2] * flat[(from + i) * 2 + 1]; }
  return a / 2;
};
const triArea = (flat: number[], tri: ArrayLike<number>) => {
  let a = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const p = tri[i] * 2, q = tri[i + 1] * 2, r = tri[i + 2] * 2;
    a += Math.abs((flat[q] - flat[p]) * (flat[r + 1] - flat[p + 1]) - (flat[r] - flat[p]) * (flat[q + 1] - flat[p + 1])) / 2;
  }
  return a;
};

export function meshChunk(id: string, buf: ArrayBuffer, expect: BuildingsExpect = {}): MeshResult {
  const t0 = performance.now();
  const ch = decodeBuildings(buf, expect);
  const ringStart = new Uint32Array(ch.count + 1), vertStart = new Uint32Array(ch.count + 1);
  { let r = 0, v = 0; for (let b = 0; b < ch.count; b++) { ringStart[b] = r; vertStart[b] = v; for (let k = 0; k < ch.ringCount[b]; k++) v += ch.ringVerts[r + k]; r += ch.ringCount[b]; } ringStart[ch.count] = r; vertStart[ch.count] = v; }
  const order: { b: number; key: number }[] = [];
  let degenerate = 0;
  for (let b = 0; b < ch.count; b++) {
    // decode guarantees ringCount >= 1 and ringVerts >= 3. LOD key = exterior footprint area (holes do not change visual weight).
    const a = Math.abs(ringArea(ch.xy, vertStart[b], ch.ringVerts[ringStart[b]]));
    if (a < MIN_AREA_M2) { degenerate++; continue; }
    order.push({ b, key: a * (1 + ch.heightM[b] / 10) });
  }
  order.sort((p, q) => q.key - p.key);
  const nVert = ch.nVerts * 5;
  const position = new Float32Array(nVert * 3), normal = new Int8Array(nVert * 4), info = new Float32Array(nVert * 3);
  // upper bound: 6 indices per wall edge, roof <= 3*(nV + 2*nR) (earcut with holes)
  const index = new Uint32Array(ch.nVerts * 9 + ch.nRings * 6 + 16); let ni = 0;
  const lodCounts = [0, 0, 0]; const lodLimit = LOD_FRAC.map((f) => Math.max(1, Math.ceil(order.length * f)));
  let p = 0, estimated = 0, roofIssues = 0, minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
  const flat: number[] = [], holes: number[] = [];
  let curRank = 0; // 0 = largest building in the chunk, 1 = smallest; drives the distance dissolve
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, nw: number, seed: number, v: number, rank = curRank) => {
    position[p * 3] = x; position[p * 3 + 1] = y; position[p * 3 + 2] = z;
    normal[p * 4] = nx; normal[p * 4 + 1] = ny; normal[p * 4 + 2] = nz; normal[p * 4 + 3] = nw;
    info[p * 3] = seed; info[p * 3 + 1] = v; info[p * 3 + 2] = rank;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    return p++;
  };
  for (let oi = 0; oi < order.length; oi++) {
    const b = order[oi].b, H = Math.max(ch.heightM[b], MIN_HEIGHT_M), est = isEstimatedSource(ch.source[b]) ? 127 : 0;
    if (est) estimated++;
    curRank = oi / Math.max(1, order.length);
    const yTop = ch.groundM[b] + H, yBot = ch.groundM[b] - SKIRT;
    const s0 = Math.sin((ch.cx * 73 + ch.cy * 131 + b) * 12.9898 + ch.xy[vertStart[b] * 2] * 0.37) * 43758.5453; const seed = s0 - Math.floor(s0);
    flat.length = 0; holes.length = 0;
    let v = vertStart[b], outerN = 0, expectArea = 0;
    for (let k = 0; k < ch.ringCount[b]; k++) {
      const nv = ch.ringVerts[ringStart[b] + k];
      if (k > 0) holes.push(flat.length / 2); else outerN = nv;
      expectArea += k === 0 ? Math.abs(ringArea(ch.xy, v, nv)) : -Math.abs(ringArea(ch.xy, v, nv));
      for (let i = 0; i < nv; i++) {
        const j = (i + 1) % nv;
        const e0 = ch.xy[(v + i) * 2], n0 = ch.xy[(v + i) * 2 + 1], e1 = ch.xy[(v + j) * 2], n1 = ch.xy[(v + j) * 2 + 1];
        flat.push(e0, n0);
        const de = e1 - e0, dn = n1 - n0, len = Math.hypot(de, dn) || 1, nx = (dn / len) * 127, nz = (de / len) * 127;
        const a = put(e0, yBot, -n0, nx, 0, nz, est, seed, -SKIRT);
        put(e1, yBot, -n1, nx, 0, nz, est, seed, -SKIRT); put(e1, yTop, -n1, nx, 0, nz, est, seed, H); put(e0, yTop, -n0, nx, 0, nz, est, seed, H);
        index[ni++] = a; index[ni++] = a + 1; index[ni++] = a + 2; index[ni++] = a; index[ni++] = a + 2; index[ni++] = a + 3;
      }
      v += nv;
    }
    const roofBase = p;
    for (let i = 0; i < flat.length / 2; i++) put(flat[i * 2], yTop, -flat[i * 2 + 1], 0, 127, 0, est, seed, H);
    // roof: earcut, verified against the shoelace area; fall back to the exterior ring alone, else no roof
    let tri: ArrayLike<number> = earcut(flat, holes.length ? holes : undefined);
    const ok = (t: ArrayLike<number>, area: number, fl: number[]) => t.length >= 3 && Math.abs(triArea(fl, t) - area) <= 0.02 * Math.max(area, 1e-6);
    if (!ok(tri, expectArea, flat)) {
      roofIssues++;
      const outer = flat.slice(0, outerN * 2), oArea = Math.abs(ringArea(outer, 0, outerN));
      const t2 = earcut(outer);
      tri = ok(t2, oArea, outer) ? t2 : tri.length >= 3 && holes.length === 0 ? tri : [];
    }
    for (let i = 0; i < tri.length; i++) index[ni++] = roofBase + tri[i];
    for (let l = 0; l < 3; l++) if (oi < lodLimit[l]) lodCounts[l] = ni;
  }
  if (p === 0) { minX = minY = minZ = maxX = maxY = maxZ = 0; }
  const idx = index.slice(0, ni);
  return {
    id, count: order.length, estimated, degenerate, roofIssues,
    position: position.slice(0, p * 3), normal: normal.slice(0, p * 4), info: info.slice(0, p * 3), index: idx,
    lod: lodCounts, bbox: [minX, minY, minZ, maxX, maxY, maxZ], tris: idx.length / 3, ms: performance.now() - t0,
  };
}
