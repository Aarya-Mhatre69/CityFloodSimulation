// Regular heightfield in local metres, stitched from CTT1 terrain chunks.
import { fetchBytes, type CityManifest } from "./source";
import { decodeTerrain } from "./formats";

export interface Heightfield { data: Float32Array; w: number; h: number; minE: number; minN: number; step: number }

export function sampleHF(hf: Heightfield, east: number, north: number): number {
  let px = (east - hf.minE) / hf.step, py = (north - hf.minN) / hf.step;
  px = Math.min(Math.max(px, 0), hf.w - 1.001); py = Math.min(Math.max(py, 0), hf.h - 1.001);
  const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy, d = hf.data, w = hf.w;
  const a = d[iy * w + ix], b = d[iy * w + ix + 1], c = d[(iy + 1) * w + ix], e = d[(iy + 1) * w + ix + 1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
}

export function hfExtent(hf: Heightfield) {
  return { minE: hf.minE, maxE: hf.minE + (hf.w - 1) * hf.step, minN: hf.minN, maxN: hf.minN + (hf.h - 1) * hf.step, pxMetres: hf.step };
}

export function lonLatToLocal(m: CityManifest, lon: number, lat: number): [number, number] {
  return [(lon - m.origin[0]) * m.mPerDeg[0], (lat - m.origin[1]) * m.mPerDeg[1]];
}

type TileFetch = (r: { url: string; urlBr: string }) => Promise<ArrayBuffer>;

/** Stitches CTT1 tiles. Every tile is checked against the manifest and every grid cell must be covered (a hole would read as sea level). */
export async function loadHeightfield(
  m: CityManifest, onProgress: (done: number, total: number) => void,
  fetchTile: TileFetch = (r) => fetchBytes(r, "CTT1"),
): Promise<Heightfield> {
  const n = m.terrain.n, seg = n - 1, { nx, ny } = m.grid;
  const w = nx * seg + 1, h = ny * seg + 1, data = new Float32Array(w * h);
  const refs = m.terrain.chunks; let done = 0, next = 0, failed: Error | null = null;
  const seen = new Set<string>();
  const worker = async () => {
    while (next < refs.length && !failed) {
      const r = refs[next++];
      try {
        const opts = { cx: r.cx, cy: r.cy, n };
        let t;
        try { t = decodeTerrain(await fetchTile(r), opts); }
        catch { t = decodeTerrain(await fetchTile(r), opts); } // one tile-level retry (corrupt or short body)
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) data[(t.cy * seg + j) * w + t.cx * seg + i] = t.elev[j * n + i];
        seen.add(`${t.cx}_${t.cy}`);
        onProgress(++done, refs.length);
      } catch (e: any) { failed = failed ?? new Error(`terrain tile ${r.cx}_${r.cy}: ${e?.message ?? e}`); }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (failed) throw failed;
  if (seen.size !== nx * ny) throw new Error(`terrain incomplete: ${seen.size} of ${nx * ny} tiles (a missing tile would be flooded as sea)`);
  return { data, w, h, minE: 0, minN: 0, step: m.chunkM / seg };
}
