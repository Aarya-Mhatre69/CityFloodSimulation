import type { Mesh } from "three";
import { afterEach, expect, it, vi } from "vitest";
import type { CityManifest } from "../src/data/source";
import { loadScenery } from "../src/scenery";

afterEach(() => { vi.unstubAllGlobals(); });

it("packs every tree kind and scale into the shader's aT.w attribute", async () => {
  const records = [0, 1, 2].flatMap(kind => [0.7, 1, 1.15, 1.3].map(scale => [1, 1, kind, scale]));
  const binary = new Float32Array(records.flat());
  const manifest = { scenery: { groundUrl: "ground.png", treesUrl: "trees.bin", sizeM: [2, 2] } } as CityManifest;
  const hf = { w: 2, h: 2, minE: 0, minN: 0, step: 1, data: new Float32Array(4).fill(5) };

  vi.stubGlobal("fetch", async (url: string) => new Response(url === "trees.bin" ? binary.buffer : null));
  vi.stubGlobal("createImageBitmap", async () => ({ width: 2, height: 2 }));
  const scenery = await loadScenery(manifest, hf);
  try {
    expect(scenery?.count).toBe(records.length);
    const mesh = scenery!.trees.children[0] as Mesh;
    const packed = mesh.geometry.getAttribute("aT");
    records.forEach(([, , kind, scale], i) => {
      // Decode the Float32 value as the vertex shader does. The top fraction
      // is capped at 0.99 so the largest tree stays in its original kind.
      const w = packed.getW(i);
      expect(Math.floor(w)).toBe(kind);
      expect(0.7 + (w - Math.floor(w)) * 0.6).toBeCloseTo(Math.min(scale, 1.294), 5);
    });
  } finally {
    scenery?.dispose();
  }
});
