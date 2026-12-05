// Simulation grid: terrain downsample, sea mask, building porosity. Pure TS (type-only imports from data/).
import type { BuildingsChunk } from "../data/formats";
import type { Heightfield } from "../data/heightfield";
import { PSI_MIN } from "./params";

/** Cells are the nodes of the DEM grid (cell centres). Row 0 is south, column 0 is west. */
export interface SimGrid {
  w: number; h: number; dx: number; minE: number; minN: number;
  b: Float32Array;        // ground elevation (m)
  psi: Float32Array;      // free-area fraction in [PSI_MIN, 1] (1 - building coverage)
  sea: Uint8Array;        // 1 = fixed-head sea cell
  nLand: number;
  coverage: Float32Array; // building coverage fraction (diagnostic)
}

export function makeGrid(w: number, h: number, dx: number, b: Float32Array, minE = 0, minN = 0, seaThreshold = 0): SimGrid {
  const sea = seaMask(b, w, h, seaThreshold);
  let nLand = 0; for (let i = 0; i < sea.length; i++) if (!sea[i]) nLand++;
  return { w, h, dx, minE, minN, b, psi: new Float32Array(w * h).fill(1), sea, nLand, coverage: new Float32Array(w * h) };
}

/** Downsample by an integer factor with box averaging (factor 1 = copy). */
export function gridFromHeightfield(hf: Heightfield, factor: number): SimGrid {
  const f = Math.max(1, Math.round(factor));
  const w = Math.floor((hf.w - 1) / f) + 1, h = Math.floor((hf.h - 1) / f) + 1;
  const b = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (f === 1) { b[j * w + i] = hf.data[j * hf.w + i]; continue; }
    const i0 = Math.max(0, i * f - (f >> 1)), i1 = Math.min(hf.w - 1, i * f + ((f - 1) >> 1));
    const j0 = Math.max(0, j * f - (f >> 1)), j1 = Math.min(hf.h - 1, j * f + ((f - 1) >> 1));
    let s = 0, n = 0;
    for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) { s += hf.data[jj * hf.w + ii]; n++; }
    b[j * w + i] = s / n;
  }
  return makeGrid(w, h, hf.step * f, b, hf.minE, hf.minN);
}

/** Sea = cells with ground <= threshold that are 4-connected to a domain-edge cell with ground <= threshold.
 *  Inland depressions below the threshold are land (they fill from rain); they are not infinite water sources. */
export function seaMask(b: Float32Array, w: number, h: number, threshold = 0): Uint8Array {
  const sea = new Uint8Array(w * h), stack: number[] = [];
  const push = (k: number) => { if (!sea[k] && b[k] <= threshold) { sea[k] = 1; stack.push(k); } };
  for (let i = 0; i < w; i++) { push(i); push((h - 1) * w + i); }
  for (let j = 0; j < h; j++) { push(j * w); push(j * w + w - 1); }
  while (stack.length) {
    const k = stack.pop()!, i = k % w, j = (k / w) | 0;
    if (i > 0) push(k - 1);
    if (i < w - 1) push(k + 1);
    if (j > 0) push(k - w);
    if (j < h - 1) push(k + w);
  }
  return sea;
}

type ChunkLike = Pick<BuildingsChunk, "cx" | "cy" | "chunkM" | "count" | "ringCount" | "ringVerts" | "xy">;

/** Rasterise building footprints into per-cell coverage (scanline, 4x4 sub-samples per cell), then psi = max(PSI_MIN, 1 - coverage).
 *  Rings are even-odd (exterior + holes). Building heights are not used: only where buildings stand matters here.
 *  Returns the number of footprints rasterised. */
export function applyBuildings(grid: SimGrid, chunks: ChunkLike[]): number {
  const { w, h, dx } = grid, S = 4, sdx = dx / S, cov = grid.coverage; cov.fill(0);
  const x0 = grid.minE - dx / 2, y0 = grid.minN - dx / 2;  // lower-left corner of cell (0,0)
  const sub = 1 / (S * S);
  let nBuild = 0;
  for (const c of chunks) {
    let ri = 0, vi = 0; const oE = c.cx * c.chunkM, oN = c.cy * c.chunkM;
    for (let bI = 0; bI < c.count; bI++) {
      const nr = c.ringCount[bI]; const rings: [number, number][] = []; // [first vertex, vertex count]
      let minY = Infinity, maxY = -Infinity;
      for (let r = 0; r < nr; r++) {
        const nv = c.ringVerts[ri++]; rings.push([vi, nv]);
        for (let v = 0; v < nv; v++) { const y = oN + c.xy[(vi + v) * 2 + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        vi += nv;
      }
      nBuild++;
      const r0 = Math.max(0, Math.ceil((minY - y0) / sdx - 0.5)), r1 = Math.min(h * S - 1, Math.floor((maxY - y0) / sdx - 0.5));
      for (let sr = r0; sr <= r1; sr++) {
        const y = y0 + (sr + 0.5) * sdx, xs: number[] = [];
        for (const [s, nv] of rings) {
          for (let v = 0; v < nv; v++) {
            const a = s + v, bb = s + ((v + 1) % nv);
            const ay = oN + c.xy[a * 2 + 1], by = oN + c.xy[bb * 2 + 1];
            if ((ay <= y) === (by <= y)) continue;
            const ax = oE + c.xy[a * 2], bx = oE + c.xy[bb * 2];
            xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
          }
        }
        if (xs.length < 2) continue;
        xs.sort((p, q) => p - q);
        const cj = (sr / S) | 0;
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const sc0 = Math.max(0, Math.ceil((xs[k] - x0) / sdx - 0.5)), sc1 = Math.min(w * S - 1, Math.floor((xs[k + 1] - x0) / sdx - 0.5));
          for (let sc = sc0; sc <= sc1; sc++) cov[cj * w + ((sc / S) | 0)] += sub;
        }
      }
    }
  }
  for (let k = 0; k < cov.length; k++) { cov[k] = Math.min(1, cov[k]); grid.psi[k] = grid.sea[k] ? 1 : Math.max(PSI_MIN, 1 - cov[k]); }
  return nBuild;
}
