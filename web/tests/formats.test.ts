import { describe, expect, it } from "vitest";
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
import { decodeBuildings, decodeTerrain, HEIGHT_SOURCES } from "../src/data/formats";

const out = path.resolve(__dirname, "../../out/navi_mumbai");
// out/ is gitignored: real-data blocks run only when a local build exists; formats.synthetic.test.ts always runs.
const HAVE_OUT = fs.existsSync(path.join(out, "manifest.json"));
const man: any = HAVE_OUT ? JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8")) : { buildings: { chunks: [{}] }, terrain: { chunks: [{}] } };
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const biggest = [...man.buildings.chunks].sort((a: any, b: any) => b.n - a.n)[0];

describe.skipIf(!HAVE_OUT)("CTB2 buildings parser (real chunk)", () => {
  const raw = HAVE_OUT ? fs.readFileSync(path.join(out, biggest.file)) : Buffer.alloc(0);
  const c: ReturnType<typeof decodeBuildings> = HAVE_OUT ? decodeBuildings(ab(raw)) : (null as any);
  it("header matches the manifest", () => {
    expect([c.cx, c.cy, c.chunkM]).toEqual([biggest.cx, biggest.cy, man.chunk_m]);
    expect([c.count, c.nRings, c.nVerts]).toEqual([biggest.n, biggest.rings, biggest.verts]);
  });
  it("section lengths are consistent", () => {
    expect(c.ringCount.reduce((a, b) => a + b, 0)).toBe(c.nRings);
    expect(c.ringVerts.reduce((a, b) => a + b, 0)).toBe(c.nVerts);
    expect(c.xy.length).toBe(c.nVerts * 2);
    expect(Math.min(...c.ringVerts)).toBeGreaterThanOrEqual(3);
  });
  it("heights, sources and footprints are plausible", () => {
    expect(Math.min(...c.heightM)).toBeGreaterThan(0);
    expect(Math.max(...c.source)).toBeLessThan(HEIGHT_SOURCES.length);
    for (const v of c.xy) expect(Math.abs(v)).toBeLessThan(3276.7);
    // exterior ring 0 of building 0 is CCW (positive shoelace area)
    const n = c.ringVerts[0]; let a = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += c.xy[i * 2] * c.xy[j * 2 + 1] - c.xy[j * 2] * c.xy[i * 2 + 1]; }
    expect(a).toBeGreaterThan(0);
  });
  it("brotli file decodes to the identical bytes", () => {
    const br = zlib.brotliDecompressSync(fs.readFileSync(path.join(out, biggest.file_br)));
    expect(Buffer.compare(br, raw)).toBe(0);
  });
  it("estimated share over all chunks equals manifest counts", () => {
    let est = 0, n = 0;
    for (const r of man.buildings.chunks) { const k = decodeBuildings(ab(fs.readFileSync(path.join(out, r.file)))); n += k.count; est += k.source.filter((s) => s >= 3).length; }
    expect(n).toBe(man.buildings.count);
    const c = man.buildings.height_source_counts; expect(est).toBe(c.estimated + (c.satellite_ml ?? 0));
  });
  it("rejects wrong magic", () => { expect(() => decodeBuildings(new ArrayBuffer(64))).toThrow(/CTB2/); });
});

describe.skipIf(!HAVE_OUT)("CTT1 terrain parser (real chunk)", () => {
  const ref = man.terrain.chunks[Math.floor(man.terrain.chunks.length / 2)];
  const t = HAVE_OUT ? decodeTerrain(ab(fs.readFileSync(path.join(out, ref.file)))) : (null as any);
  it("matches grid and header", () => {
    expect([t.cx, t.cy, t.n]).toEqual([ref.cx, ref.cy, man.terrain.grid_n]);
    expect(t.elev.length).toBe(t.n * t.n);
  });
  it("elevations are sane metres", () => { expect(Math.min(...t.elev)).toBeGreaterThan(-60); expect(Math.max(...t.elev)).toBeLessThan(400); });
  it("shared edges between neighbours are identical", () => {
    const east = man.terrain.chunks.find((r: any) => r.cx === ref.cx + 1 && r.cy === ref.cy);
    if (!east) return;
    const e = decodeTerrain(ab(fs.readFileSync(path.join(out, east.file))));
    for (let j = 0; j < t.n; j++) expect(t.elev[j * t.n + t.n - 1]).toBeCloseTo(e.elev[j * t.n], 5);
  });
});
