import { describe, expect, it } from "vitest";
import { ChunkFormatError, decodeBuildings, decodeTerrain } from "../src/data/formats";

// Tiny encoders written from docs/chunk-format.md (independent of the decoder), so the suite runs on a fresh clone with no out/ data.
const align4 = (o: number) => (o + 3) & ~3;
function encBuildings(b: { h: number; g: number; src: number; rings: number[][][] }[], cx = 2, cy = 3, chunkM = 500): ArrayBuffer {
  const nB = b.length, rings = b.flatMap((x) => x.rings), nR = rings.length, nV = rings.reduce((a, r) => a + r.length, 0);
  const oH = 32, oG = align4(oH + nB * 2), oS = align4(oG + nB * 2), oRC = align4(oS + nB), oRV = align4(oRC + nB * 2), oCo = align4(oRV + nR * 2), end = oCo + nV * 4;
  const buf = new ArrayBuffer(end), dv = new DataView(buf);
  "CTB2".split("").forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint32(4, nB, true); dv.setUint32(8, nR, true); dv.setUint32(12, nV, true);
  dv.setInt32(16, cx, true); dv.setInt32(20, cy, true); dv.setUint32(24, chunkM, true);
  b.forEach((x, i) => {
    dv.setUint16(oH + i * 2, Math.round(x.h * 10), true); dv.setInt16(oG + i * 2, Math.round(x.g * 10), true);
    dv.setUint8(oS + i, x.src); dv.setUint16(oRC + i * 2, x.rings.length, true);
  });
  rings.forEach((r, i) => dv.setUint16(oRV + i * 2, r.length, true));
  let k = 0;
  for (const r of rings) {
    let px = 0, py = 0;
    r.forEach(([x, y], i) => {
      const X = Math.round(x * 10), Y = Math.round(y * 10);
      dv.setInt16(oCo + k * 4, i ? X - px : X, true); dv.setInt16(oCo + k * 4 + 2, i ? Y - py : Y, true);
      px = X; py = Y; k++;
    });
  }
  return buf;
}
function encTerrain(n: number, cx: number, cy: number, f: (i: number) => number): ArrayBuffer {
  const buf = new ArrayBuffer(align4(16 + n * n * 2)), dv = new DataView(buf);
  "CTT1".split("").forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint16(4, n, true); dv.setInt32(8, cx, true); dv.setInt32(12, cy, true);
  for (let i = 0; i < n * n; i++) dv.setInt16(16 + i * 2, Math.round(f(i) * 10), true);
  return buf;
}
const sq = (x: number, y: number, s: number) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const good = () => encBuildings([
  { h: 12.5, g: 3.2, src: 3, rings: [sq(10, 10, 20)] },
  { h: 30, g: -1, src: 0, rings: [sq(-100, -100, 40), sq(-90, -90, 10).reverse()] },
]);

describe("CTB2 synthetic fixture", () => {
  it("decodes header, heights and delta-coded rings", () => {
    const c = decodeBuildings(good(), { cx: 2, cy: 3, chunkM: 500, count: 2 });
    expect([c.cx, c.cy, c.chunkM, c.count, c.nRings, c.nVerts]).toEqual([2, 3, 500, 2, 3, 12]);
    expect(Array.from(c.heightM)).toEqual([12.5, 30]);
    expect(c.groundM[1]).toBeCloseTo(-1, 5);
    expect(Array.from(c.ringCount)).toEqual([1, 2]);
    expect(Array.from(c.xy.slice(0, 8))).toEqual([10, 10, 30, 10, 30, 30, 10, 30].map((v) => Math.fround(v)));
  });
  it("rejects expectation mismatches with ChunkFormatError naming the field", () => {
    expect(() => decodeBuildings(good(), { cx: 9 })).toThrow(ChunkFormatError);
    expect(() => decodeBuildings(good(), { count: 5 })).toThrow(/nB/);
  });
  it("rejects short, truncated, trailing and bad-magic buffers", () => {
    expect(() => decodeBuildings(new ArrayBuffer(10))).toThrow(/header/);
    expect(() => decodeBuildings(good().slice(0, 60))).toThrow(/truncated/);
    const g = good(), longer = new Uint8Array(g.byteLength + 8);
    longer.set(new Uint8Array(g));
    expect(() => decodeBuildings(longer.buffer)).toThrow(/trailing/);
    expect(() => decodeBuildings(new ArrayBuffer(64))).toThrow(/CTB2/);
  });
  it("rejects inconsistent counts and absurd heights", () => {
    const mutate = (fn: (dv: DataView) => void) => { const b = good(); fn(new DataView(b)); return b; };
    expect(() => decodeBuildings(mutate((dv) => dv.setUint32(8, 1, true)))).toThrow(ChunkFormatError);   // nR < nB
    expect(() => decodeBuildings(mutate((dv) => dv.setUint16(32, 60000, true)))).toThrow(/heightDm/);
  });
  it("fuzz: random mutations either decode to finite geometry or throw ChunkFormatError, never NaN or a bare RangeError", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const base = new Uint8Array(good());
    for (let t = 0; t < 400; t++) {
      const a = base.slice(), k = 1 + Math.floor(rnd() * 4);
      for (let i = 0; i < k; i++) a[Math.floor(rnd() * a.length)] = Math.floor(rnd() * 256);
      const buf = (rnd() < 0.2 ? a.buffer.slice(0, Math.floor(rnd() * a.length)) : a.buffer) as ArrayBuffer;
      try {
        const c = decodeBuildings(buf);
        for (const v of c.xy) expect(Number.isFinite(v)).toBe(true);
        for (const v of c.heightM) expect(Number.isFinite(v)).toBe(true);
      } catch (e) { expect(e).toBeInstanceOf(ChunkFormatError); }
    }
  });
});

describe("CTT1 synthetic fixture", () => {
  it("decodes elevations in metres", () => {
    const t = decodeTerrain(encTerrain(4, -1, 2, (i) => i - 3), { cx: -1, cy: 2, n: 4 });
    expect(t.n).toBe(4);
    expect(t.elev[0]).toBeCloseTo(-3, 5);
    expect(t.elev[15]).toBeCloseTo(12, 5);
  });
  it("rejects n<2, truncation, trailing bytes, wrong expectations", () => {
    expect(() => decodeTerrain(encTerrain(1, 0, 0, () => 0))).toThrow(ChunkFormatError);
    expect(() => decodeTerrain(encTerrain(4, 0, 0, () => 0).slice(0, 30))).toThrow(/truncated/);
    expect(() => decodeTerrain(new ArrayBuffer(8))).toThrow(/header/);
    expect(() => decodeTerrain(encTerrain(4, 0, 0, () => 0), { n: 8 })).toThrow(ChunkFormatError);
    const g = encTerrain(4, 0, 0, () => 0), longer = new Uint8Array(g.byteLength + 16);
    longer.set(new Uint8Array(g));
    expect(() => decodeTerrain(longer.buffer)).toThrow(/trailing/);
  });
  it("fuzz: random bytes never throw anything but ChunkFormatError", () => {
    let seed = 99;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    for (let t = 0; t < 300; t++) {
      const a = new Uint8Array(Math.floor(rnd() * 80));
      for (let i = 0; i < a.length; i++) a[i] = Math.floor(rnd() * 256);
      try { decodeTerrain(a.buffer); } catch (e) { expect(e).toBeInstanceOf(ChunkFormatError); }
    }
  });
});
