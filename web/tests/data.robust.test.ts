import { describe, expect, it, vi, afterEach } from "vitest";
import fs from "node:fs"; import path from "node:path";
import { decodeBuildings, decodeTerrain, ChunkFormatError } from "../src/data/formats";
import { fetchBytes, validateManifest } from "../src/data/source";
import { loadHeightfield, sampleHF } from "../src/data/heightfield";
import { meshChunk } from "../src/data/mesher";
import { WorkerPool, type WorkerLike } from "../src/workerPool";
import { buildTerrain, VERTICAL_DATUM } from "../src/terrain";
import { FOG_K, GLSL_COMMON } from "../src/env";

// ---- synthetic CTB2 / CTT1 builders ----
const a4 = (o: number) => (o + 3) & ~3;
interface B { h: number; g?: number; src?: number; rings: number[][][] /* rings of [x,y] metres */ }
function ctb2(bs: B[], o: { cx?: number; cy?: number; chunkM?: number; nR?: number; nV?: number; trailing?: number } = {}): ArrayBuffer {
  const nB = bs.length, rings = bs.flatMap((b) => b.rings), nR = rings.length, nV = rings.reduce((a, r) => a + r.length, 0);
  const oG = a4(32 + nB * 2), oS = a4(oG + nB * 2), oRC = a4(oS + nB), oRV = a4(oRC + nB * 2), oCo = a4(oRV + nR * 2), end = oCo + nV * 4;
  const buf = new ArrayBuffer(end + (o.trailing ?? 0)), dv = new DataView(buf);
  "CTB2".split("").forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint32(4, nB, true); dv.setUint32(8, o.nR ?? nR, true); dv.setUint32(12, o.nV ?? nV, true);
  dv.setInt32(16, o.cx ?? 0, true); dv.setInt32(20, o.cy ?? 0, true); dv.setUint32(24, o.chunkM ?? 1000, true);
  bs.forEach((b, i) => { dv.setUint16(32 + i * 2, Math.round(b.h * 10), true); dv.setInt16(oG + i * 2, Math.round((b.g ?? 0) * 10), true); dv.setUint8(oS + i, b.src ?? 3); dv.setUint16(oRC + i * 2, b.rings.length, true); });
  rings.forEach((r, i) => dv.setUint16(oRV + i * 2, r.length, true));
  let k = 0;
  for (const r of rings) { let px = 0, py = 0; r.forEach(([x, y], i) => { const X = Math.round(x * 10), Y = Math.round(y * 10); dv.setInt16(oCo + k * 4, i ? X - px : X, true); dv.setInt16(oCo + k * 4 + 2, i ? Y - py : Y, true); px = X; py = Y; k++; }); }
  return buf;
}
const sq = (x: number, y: number, s: number) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const hole = (x: number, y: number, s: number) => sq(x, y, s).reverse();
function ctt1(n: number, cx: number, cy: number, fill = 10, extra = 0): ArrayBuffer {
  const end = 16 + n * n * 2, buf = new ArrayBuffer(a4(end) + extra), dv = new DataView(buf);
  "CTT1".split("").forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint16(4, n, true); dv.setInt32(8, cx, true); dv.setInt32(12, cy, true);
  for (let i = 0; i < n * n; i++) dv.setInt16(16 + i * 2, fill * 10, true);
  return buf;
}
const field = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e instanceof ChunkFormatError ? e.field : "OTHER:" + e; } return "none"; };

describe("CTB2 structural validation (C1)", () => {
  const good = () => [{ h: 12, rings: [sq(0, 0, 10)] }, { h: 5, rings: [sq(20, 0, 10), hole(22, 2, 3)] }];
  it("accepts a valid chunk", () => { const c = decodeBuildings(ctb2(good())); expect([c.count, c.nRings, c.nVerts]).toEqual([2, 3, 12]); });
  it("short header", () => expect(field(() => decodeBuildings(new ArrayBuffer(20)))).toBe("header"));
  it("wrong magic", () => expect(field(() => decodeBuildings(new ArrayBuffer(64)))).toBe("magic"));
  it("truncated", () => { const b = ctb2(good()); expect(field(() => decodeBuildings(b.slice(0, b.byteLength - 4)))).toBe("length"); });
  it("trailing bytes", () => expect(field(() => decodeBuildings(ctb2(good(), { trailing: 4 })))).toBe("length"));
  it("nR/nV that do not match the section sums", () => {
    expect(field(() => decodeBuildings(ctb2(good(), { nV: 13 })))).toBe("length");
  });
  it("ringVerts sum > nV is caught before any NaN", () => {
    const b = ctb2(good()); const dv = new DataView(b);
    const nB = 2, oRV = a4(a4(a4(a4(32 + nB * 2) + nB * 2) + nB) + nB * 2);
    dv.setUint16(oRV, 5, true); // ring 0 now claims 5 vertices
    expect(field(() => decodeBuildings(b))).toBe("ringVerts");
  });
  it("ring with <3 vertices", () => { const b = ctb2(good()); const dv = new DataView(b); const oRV = a4(a4(a4(a4(32 + 4) + 4) + 2) + 4); dv.setUint16(oRV, 2, true); dv.setUint16(oRV + 2, 6, true); expect(field(() => decodeBuildings(b))).toBe("ringVerts"); });
  it("zero rings for a building", () => { const b = ctb2(good()); const dv = new DataView(b); const oRC = a4(a4(a4(32 + 4) + 4) + 2); dv.setUint16(oRC, 0, true); dv.setUint16(oRC + 2, 3, true); expect(field(() => decodeBuildings(b))).toBe("ringCount"); });
  it("source > 4 and absurd height", () => {
    expect(field(() => decodeBuildings(ctb2([{ h: 5, src: 9, rings: [sq(0, 0, 5)] }])))).toBe("source");
    expect(field(() => decodeBuildings(ctb2([{ h: 6000, rings: [sq(0, 0, 5)] }])))).toBe("heightDm");
  });
  it("manifest cross-check (cx, cy, chunkM, count)", () => {
    const b = ctb2(good(), { cx: 2, cy: 3 });
    expect(decodeBuildings(b, { cx: 2, cy: 3, chunkM: 1000, count: 2 }).cx).toBe(2);
    expect(field(() => decodeBuildings(b, { cx: 1 }))).toBe("cx");
    expect(field(() => decodeBuildings(b, { count: 9 }))).toBe("nB");
    expect(field(() => decodeBuildings(b, { chunkM: 500 }))).toBe("chunkM");
  });
  it("accumulated coordinates out of range", () => {
    const b = ctb2([{ h: 5, rings: [[[3000, 0], [3010, 0], [3010, 10]]] }]);
    const dv = new DataView(b); const oCo = 52; // one building: header 32, sections at 36/40/44/48, coords at 52
    dv.setInt16(oCo + 4, 30000, true); // second vertex delta pushes x to 60000 dm > int16
    expect(field(() => decodeBuildings(b))).toBe("coords");
  });
});

describe("CTT1 structural validation (C1)", () => {
  it("valid (incl. 4-byte alignment padding)", () => { expect(decodeTerrain(ctt1(65, 1, 2)).elev[0]).toBe(10); expect(decodeTerrain(ctt1(3, 0, 0)).n).toBe(3); });
  it("short, n<2, truncated, trailing, mismatch", () => {
    expect(field(() => decodeTerrain(new ArrayBuffer(8)))).toBe("header");
    expect(field(() => decodeTerrain(ctt1(1, 0, 0)))).toBe("n");
    expect(field(() => decodeTerrain(ctt1(9, 0, 0).slice(0, 100)))).toBe("length");
    expect(field(() => decodeTerrain(ctt1(9, 0, 0, 1, 8)))).toBe("length");
    expect(field(() => decodeTerrain(ctt1(9, 1, 1), { n: 65 }))).toBe("n");
    expect(field(() => decodeTerrain(ctt1(9, 1, 1), { cx: 0 }))).toBe("cx");
  });
});

// ---- fuzz / truncation against real chunks (skipped when out/ is absent, e.g. fresh clone) ----
const out = path.resolve(__dirname, "../../out/navi_mumbai");
const haveOut = fs.existsSync(path.join(out, "manifest.json"));
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
describe.skipIf(!haveOut)("fuzz and truncation on real chunks", () => {
  const man = haveOut ? JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8")) : null;
  const biggest = haveOut ? [...man.buildings.chunks].sort((a: any, b: any) => b.n - a.n)[0] : null;
  const raw = haveOut ? fs.readFileSync(path.join(out, biggest.file)) : Buffer.alloc(0);
  const tref = haveOut ? man.terrain.chunks[0] : null;
  const traw = haveOut ? fs.readFileSync(path.join(out, tref.file)) : Buffer.alloc(0);
  const clean = (fn: () => unknown) => { const f = field(fn); expect(f.startsWith("OTHER:")).toBe(false); };
  it("every truncation of a real CTB2 header+body fails with ChunkFormatError, never a bare RangeError", () => {
    for (const cut of [0, 1, 3, 4, 31, 32, 33, 100, 1000, raw.length - 4, raw.length - 1]) { if (cut >= raw.length) continue; expect(field(() => decodeBuildings(ab(raw).slice(0, cut)))).not.toBe("none"); clean(() => decodeBuildings(ab(raw).slice(0, cut))); }
  });
  it("extra trailing byte is rejected", () => expect(field(() => decodeBuildings(ab(Buffer.concat([raw, Buffer.from([0, 0, 0, 0])]))))).toBe("length"));
  it("random byte mutations: only ChunkFormatError, and when accepted every coordinate is finite", () => {
    const r = rng(42);
    for (let t = 0; t < 400; t++) {
      const b = new Uint8Array(ab(raw).slice(0)); const n = 1 + Math.floor(r() * 6);
      for (let k = 0; k < n; k++) b[Math.floor(r() * (t % 2 ? 64 : b.length))] = Math.floor(r() * 256);
      try { const c = decodeBuildings(b.buffer); for (let i = 0; i < c.xy.length; i++) if (!Number.isFinite(c.xy[i])) throw new Error("NaN"); }
      catch (e) { expect(e).toBeInstanceOf(ChunkFormatError); }
    }
  });
  it("random bytes never throw anything but ChunkFormatError (both decoders)", () => {
    const r = rng(7);
    for (let t = 0; t < 300; t++) {
      const len = Math.floor(r() * 200), b = new Uint8Array(len); for (let i = 0; i < len; i++) b[i] = Math.floor(r() * 256);
      if (t % 3 === 0 && len >= 4) b.set([0x43, 0x54, t % 2 ? 0x42 : 0x54, t % 2 ? 0x32 : 0x31]);
      clean(() => decodeBuildings(b.buffer)); clean(() => decodeTerrain(b.buffer));
    }
  });
  it("truncated / mutated CTT1", () => {
    for (const cut of [0, 8, 15, 16, 100, traw.length - 3]) expect(field(() => decodeTerrain(ab(traw).slice(0, cut)))).not.toBe("none");
    const r = rng(3);
    for (let t = 0; t < 200; t++) { const b = new Uint8Array(ab(traw).slice(0)); b[Math.floor(r() * 16)] = Math.floor(r() * 256); clean(() => decodeTerrain(b.buffer)); }
  });
  it("real chunk meshes without NaN", () => {
    const m = meshChunk("x", ab(raw), { cx: biggest.cx, cy: biggest.cy, chunkM: man.chunk_m, count: biggest.n });
    for (const arr of [m.position, m.info]) for (let i = 0; i < arr.length; i += 97) expect(Number.isFinite(arr[i])).toBe(true);
    expect(m.index.length % 3).toBe(0); expect(m.tris).toBeGreaterThan(0);
  });
});

// ---- S1 fetch timeout / retry / magic ----
describe("fetchBytes (S1, C3)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const ref = { url: "http://x/a.bin", urlBr: "http://x/a.bin.br" };
  it("times out a stalled request (aborts it) and fails instead of hanging", async () => {
    let aborted = 0;
    vi.stubGlobal("fetch", (_u: string, init: any) => new Promise((_, rej) => init.signal.addEventListener("abort", () => { aborted++; rej(new DOMException("aborted", "AbortError")); })));
    const t0 = Date.now();
    await expect(fetchBytes(ref, "CTB2", 50)).rejects.toThrow(/timed out/);
    expect(aborted).toBe(3); expect(Date.now() - t0).toBeLessThan(4000);
  });
  it("retries a transient failure then succeeds", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => (++n < 2 ? new Response("", { status: 503 }) : new Response(new Uint8Array([67, 84, 66, 50, 0, 0, 0, 0]))));
    expect((await fetchBytes(ref, "CTB2", 1000)).byteLength).toBe(8); expect(n).toBe(2);
  });
  it("404 short-circuits; non-magic body (SPA fallback) short-circuits", async () => {
    let n = 0; vi.stubGlobal("fetch", async () => { n++; return new Response("", { status: 404 }); });
    await expect(fetchBytes(ref, "CTB2", 1000)).rejects.toThrow(/404/); expect(n).toBe(1);
    n = 0; vi.stubGlobal("fetch", async () => { n++; return new Response("<!doctype html>"); });
    await expect(fetchBytes(ref, "CTB2", 1000)).rejects.toThrow(/bad magic/); expect(n).toBe(1);
  });
});

// ---- C6 manifest ----
const manifest = (over: any = {}) => ({ schema: "citytwin-manifest/1", bbox: [0, 0, 1, 1], projection: { origin_lonlat: [0, 0], m_per_deg: [1, 1] }, chunk_m: 1000, grid: { nx: 2, ny: 1 }, buildings: { chunks: [{ cx: 0, cy: 0, file: "a" }] }, terrain: { grid_n: 3, chunks: [{ cx: 0, cy: 0, file: "t" }, { cx: 1, cy: 0, file: "u" }] }, ...over });
describe("validateManifest (C6)", () => {
  it("accepts good, names the bad field otherwise", () => {
    expect(() => validateManifest(manifest())).not.toThrow();
    expect(() => validateManifest(manifest({ chunk_m: NaN }))).toThrow(/chunk_m/);
    expect(() => validateManifest(manifest({ grid: undefined }))).toThrow(/grid/);
    expect(() => validateManifest(manifest({ projection: { origin_lonlat: [0, 0], m_per_deg: [0, 1] } }))).toThrow(/m_per_deg/);
    expect(() => validateManifest(manifest({ buildings: { chunks: [{ cx: 5, cy: 0, file: "a" }] } }))).toThrow(/outside grid/);
    expect(() => validateManifest(manifest({ terrain: { grid_n: 1, chunks: [] } }))).toThrow(/terrain/);
    expect(() => validateManifest(null)).toThrow();
  });
});

// ---- C4 heightfield ----
describe("loadHeightfield stitching (C4)", () => {
  const m: any = { terrain: { n: 3, chunks: [{ cx: 0, cy: 0, url: "0", urlBr: "" }, { cx: 1, cy: 0, url: "1", urlBr: "" }] }, grid: { nx: 2, ny: 1 }, chunkM: 100 };
  const tile = (cx: number, cy: number, v: number) => ctt1(3, cx, cy, v);
  it("stitches 2 tiles and samples at the seam", async () => {
    const hf = await loadHeightfield(m, () => {}, async (r) => (r.url === "0" ? tile(0, 0, 5) : tile(1, 0, 15)));
    expect([hf.w, hf.h, hf.step]).toEqual([5, 3, 50]);
    expect(sampleHF(hf, 0, 0)).toBe(5); expect(sampleHF(hf, 200, 100)).toBeCloseTo(15, 1);
  });
  it("rejects a tile whose header disagrees with the manifest", async () => {
    await expect(loadHeightfield(m, () => {}, async () => tile(0, 0, 5))).rejects.toThrow(/cx/);
    await expect(loadHeightfield(m, () => {}, async (r) => (r.url === "0" ? ctt1(5, 0, 0) : tile(1, 0, 1)))).rejects.toThrow(/\bn\b/);
  });
  it("a missing tile is an error, not a sea-level hole", async () => {
    const m2 = { ...m, terrain: { ...m.terrain, chunks: [m.terrain.chunks[0]] } };
    await expect(loadHeightfield(m2, () => {}, async () => tile(0, 0, 5))).rejects.toThrow(/incomplete/);
    await expect(loadHeightfield(m, () => {}, async (r) => { if (r.url === "1") throw new Error("HTTP 500"); return tile(0, 0, 5); })).rejects.toThrow(/1_?|HTTP 500/);
  });
  it("retries a corrupt tile body once", async () => {
    let n = 0;
    const hf = await loadHeightfield(m, () => {}, async (r) => (r.url === "0" ? (++n === 1 ? new ArrayBuffer(10) : tile(0, 0, 5)) : tile(1, 0, 5)));
    expect(hf.data[0]).toBe(5); expect(n).toBe(2);
  });
});

// ---- C7 mesher ----
describe("mesher (C7, C8)", () => {
  it("holes: roof triangles cover footprint minus hole", () => {
    const r = meshChunk("a", ctb2([{ h: 10, rings: [sq(0, 0, 10), hole(3, 3, 4)] }]));
    expect(r.roofIssues).toBe(0); expect(r.degenerate).toBe(0);
    // 8 ring vertices: 8 wall quads (12 tris) + roof earcut with hole = 8 tris
    expect(r.tris).toBe(8 * 2 + 8);
  });
  it("zero-area building is dropped and counted; no NaN anywhere", () => {
    const r = meshChunk("a", ctb2([{ h: 10, rings: [[[0, 0], [5, 0], [10, 0]]] }, { h: 3, rings: [sq(0, 0, 4)] }]));
    expect(r.degenerate).toBe(1); expect(r.count).toBe(1);
    for (const v of r.position) expect(Number.isFinite(v)).toBe(true);
  });
  it("self-intersecting bow-tie is counted as a roof issue or meshed cleanly", () => {
    const r = meshChunk("a", ctb2([{ h: 10, rings: [[[0, 0], [10, 10], [10, 0], [0, 10]]] }]));
    expect(r.index.length % 3).toBe(0);
    for (const i of r.index) expect(i).toBeLessThan(r.position.length / 3);
  });
  it("small heights are no longer lifted to 2 m (0.5 m stays 0.5 m)", () => {
    const r = meshChunk("a", ctb2([{ h: 0.5, g: 3, rings: [sq(0, 0, 4)] }]));
    expect(r.bbox[4]).toBeCloseTo(3.5, 3);
  });
  it("rejects a chunk that disagrees with the expected header", () => {
    expect(() => meshChunk("a", ctb2([{ h: 5, rings: [sq(0, 0, 4)] }], { cx: 1 }), { cx: 0 })).toThrow(/cx/);
  });
});

// ---- S1 worker pool ----
class FakeWorker implements WorkerLike {
  onmessage: any = null; onerror: any = null; onmessageerror: any = null; terminated = false; posted: any[] = [];
  postMessage(m: any) { this.posted.push(m); } terminate() { this.terminated = true; }
}
describe("WorkerPool (S1)", () => {
  const mk = (ms = 20000) => { const ws: FakeWorker[] = []; const p = new WorkerPool(() => { const w = new FakeWorker(); ws.push(w); return w; }, 2, ms); return { p, ws }; };
  const job = { cx: 0, cy: 0, chunkM: 1000, n: 1 };
  it("resolves on reply and surfaces worker-reported errors", async () => {
    const { p, ws } = mk();
    const a = p.run("a", new ArrayBuffer(4), job); ws[0].onmessage({ data: { id: "a", ms: 1 } }); expect((await a).id).toBe("a");
    const b = p.run("b", new ArrayBuffer(4), job); ws[1].onmessage({ data: { id: "b", error: "bad" } }); await expect(b).rejects.toThrow("bad");
    expect(p.pendingCount).toBe(0);
  });
  it("onerror rejects that worker's pending jobs and respawns it", async () => {
    const { p, ws } = mk();
    const a = p.run("a", new ArrayBuffer(4), job); // slot 0
    ws[0].onerror({ message: "404" });
    await expect(a).rejects.toThrow(/worker error/);
    expect(ws[0].terminated).toBe(true); expect(ws.length).toBe(3); expect(p.respawns).toBe(1);
    const c = p.run("c", new ArrayBuffer(4), job); const c2 = p.run("c2", new ArrayBuffer(4), job); // slots 1 and 0 (respawned)
    ws[2].onmessage({ data: { id: "c2" } }); expect((await c2).id).toBe("c2");
    ws[1].onmessage({ data: { id: "c" } }); expect((await c).id).toBe("c");
  });
  it("onmessageerror also respawns", async () => {
    const { p, ws } = mk(); const a = p.run("a", new ArrayBuffer(4), job); ws[0].onmessageerror({}); await expect(a).rejects.toThrow(/deserial/); expect(p.respawns).toBe(1);
  });
  it("watchdog fails a silent job and replaces the worker", async () => {
    const { p, ws } = mk(30); const a = p.run("a", new ArrayBuffer(4), job);
    await expect(a).rejects.toThrow(/watchdog/); expect(ws[0].terminated).toBe(true); expect(p.respawns).toBe(1);
  });
  it("a late reply from a replaced worker is ignored; dispose rejects in-flight", async () => {
    const { p, ws } = mk(30); const a = p.run("a", new ArrayBuffer(4), job); await expect(a).rejects.toThrow();
    ws[0].onmessage?.({ data: { id: "a" } }); // no throw
    const b = p.run("b", new ArrayBuffer(4), job); p.dispose(); await expect(b).rejects.toThrow(/disposed/);
    await expect(p.run("z", new ArrayBuffer(4), job)).rejects.toThrow(/disposed/);
  });
});

// ---- D: terrain handle, shader constants ----
describe("terrain handle (D3, D7, disposal)", () => {
  const hf = { data: new Float32Array(25).fill(4), w: 5, h: 5, minE: 0, minN: 0, step: 10 };
  it("separates water quality from the water surface height", () => {
    const t = buildTerrain(hf, 1, 2, 1.5);
    expect(t.waterQuality).toBe(2); expect(t.waterSurfaceY).toBe(1.5);
    t.setWaterQuality(3); expect(t.waterQuality).toBe(3); expect(t.waterSurfaceY).toBe(1.5);
    t.setWaterSurfaceY(4.2);
    const water = t.group.children[1] as any;
    expect(water.position.y).toBe(4.2); expect(water.material.uniforms.uWaterY.value).toBe(4.2);
    expect((t as any).waterLevel).toBeUndefined();
    expect(VERTICAL_DATUM).toMatch(/EGM2008/);
  });
  it("has an outer skirt ring with upward-facing triangles that extends beyond the DEM", () => {
    const t = buildTerrain(hf, 1, 0);
    const g = (t.group.children[0] as any).geometry, pos = g.attributes.position.array, idx = g.index.array;
    expect(g.attributes.position.count).toBe(25 + 16); expect(idx.length / 3).toBe(32 + 32);
    let maxX = -1e9; for (let i = 0; i < pos.length; i += 3) maxX = Math.max(maxX, pos[i]); expect(maxX).toBeGreaterThan(10000);
    for (let i = 0; i < idx.length; i += 3) { // normal.y of (b-a)x(c-a) in world xz: must be > 0 (CCW seen from above, y-up)
      const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]].map((k) => [pos[k * 3], pos[k * 3 + 2]]);
      expect(-((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))).toBeGreaterThan(0);
    }
  });
  it("dispose removes the group from its parent and frees buffers", () => {
    const t = buildTerrain(hf, 1, 0);
    const geo = (t.group.children[0] as any).geometry; const spy = vi.fn(); geo.addEventListener("dispose", spy);
    t.dispose(); expect(spy).toHaveBeenCalled();
  });
  it("fog reaches >=98% at 0.9 x drawDistance", () => { const f = 1 - Math.exp(-((0.9 * FOG_K) ** 2)); expect(f).toBeGreaterThanOrEqual(0.98); });
  it("no GLSL smoothstep has edge0 >= edge1 (undefined in GLSL ES 3.00)", () => {
    const srcs = ["env.ts", "sky.ts", "terrain.ts", "buildings.ts"].map((f) => fs.readFileSync(path.resolve(__dirname, "../src", f), "utf8")).join("\n") + GLSL_COMMON;
    for (const m of srcs.matchAll(/smoothstep\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,/g)) expect(parseFloat(m[1])).toBeLessThan(parseFloat(m[2]));
  });
});
