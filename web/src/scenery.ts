import * as THREE from "three";
import { GLSL_COMMON, U } from "./env";
import { sampleHF, type Heightfield } from "./data/heightfield";
import type { CityManifest } from "./data/source";

/** Ground-map uniforms shared with the terrain shader: R = surface class, G = road class (see pipeline/landmap.py). */
export const GU = {
  uGround: { value: null as THREE.Texture | null },
  uGSize: { value: new THREE.Vector2(1, 1) },
  uGOn: { value: 0 },
};

export interface Scenery { trees: THREE.Group; setTier(drawDistance: number, on: boolean): void; update(cam: THREE.Vector3): void; count: number; dispose(): void }

const CELL = 500;

/** Loads ground.png + trees.bin named in the manifest. Resolves null when the build has none or a file is missing (the viewer then keeps its plain terrain). */
export async function loadScenery(m: CityManifest, hf: Heightfield): Promise<Scenery | null> {
  const s = m.scenery; if (!s) return null;
  try {
    const [img, bin] = await Promise.all([
      fetch(s.groundUrl).then((r) => { if (!r.ok) throw new Error(`ground ${r.status}`); return r.blob(); }).then((b) => createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" })),
      fetch(s.treesUrl).then((r) => { if (!r.ok) throw new Error(`trees ${r.status}`); return r.arrayBuffer(); }),
    ]);
    const tex = new THREE.Texture(img as unknown as HTMLImageElement);
    tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.flipY = false; tex.needsUpdate = true;
    GU.uGround.value = tex; GU.uGSize.value.set(s.sizeM[0], s.sizeM[1]); GU.uGOn.value = 1;
    return buildTrees(new Float32Array(bin), hf, tex);
  } catch (e) { console.warn("scenery unavailable", e); return null; }
}

function buildTrees(a: Float32Array, hf: Heightfield, tex: THREE.Texture): Scenery {
  const cells = new Map<string, number[]>();
  for (let i = 0; i + 3 < a.length; i += 4) {
    const e = a[i], n = a[i + 1], y = sampleHF(hf, e, n);
    if (!(y > 0.2)) continue; // nothing in the sea or on the mud line
    const k = `${Math.floor(e / CELL)}_${Math.floor(n / CELL)}`;
    let l = cells.get(k); if (!l) cells.set(k, (l = []));
    l.push(e, y, -n, a[i + 2] + Math.min(0.99, Math.max(0, (a[i + 3] - 0.7) / 0.6))); // w = kind (integer part) + scale (fraction)
  }
  const base = new THREE.IcosahedronGeometry(1, 1);
  const material = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      attribute vec4 aT; varying vec3 vW; varying vec3 vN; varying float vS; varying float vH;
      void main(){
        vec3 p = position;
        float kd = floor(aT.w), scale = 0.7 + (aT.w - kd) * 0.6;
        vec3 size = kd < 0.5 ? vec3(4.2, 4.6, 4.2) : kd < 1.5 ? vec3(1.9, 6.5, 1.9) : vec3(1.8, 1.4, 1.8);
        float lift = kd < 0.5 ? 4.2 : kd < 1.5 ? 8.0 : 0.9;
        vec3 w = aT.xyz + vec3(p.x * size.x, p.y * size.y + lift, p.z * size.z) * scale;
        vW = w; vN = normalize(position); vS = fract(aT.x * 0.173 + aT.z * 0.291); vH = kd;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vW; varying vec3 vN; varying float vS; varying float vH;
      void main(){
        vec3 n = normalize(vN);
        vec3 leaf = mix(vec3(0.05, 0.16, 0.05), vec3(0.13, 0.26, 0.07), vS);
        if (vH > 0.5 && vH < 1.5) leaf = mix(vec3(0.07, 0.2, 0.08), vec3(0.16, 0.3, 0.1), vS);
        if (vH > 1.5) leaf = mix(vec3(0.16, 0.2, 0.08), vec3(0.24, 0.26, 0.1), vS);
        leaf *= 0.7 + 0.3 * smoothstep(-0.6, 1.0, n.y);
        gSun = 1.0;
        vec3 col = lightLambert(n, leaf);
        col = applyFog(col, length(vW - cameraPosition));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const group = new THREE.Group();
  const meshes: THREE.Mesh[] = [];
  let count = 0;
  for (const [k, l] of cells) {
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index; g.setAttribute("position", base.getAttribute("position"));
    g.setAttribute("aT", new THREE.InstancedBufferAttribute(new Float32Array(l), 4));
    g.instanceCount = l.length / 4; count += g.instanceCount;
    const [cx, cy] = k.split("_").map(Number);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3((cx + 0.5) * CELL, 20, -(cy + 0.5) * CELL), CELL * 0.8 + 60);
    const mesh = new THREE.Mesh(g, material); mesh.frustumCulled = true; meshes.push(mesh); group.add(mesh);
  }
  let range = 2500, on = true;
  return {
    trees: group, count,
    setTier(dd, enabled) { range = Math.min(dd * 0.3, 3000); on = enabled; group.visible = enabled; },
    update(cam) { if (!on) return; for (const m of meshes) m.visible = m.geometry.boundingSphere!.center.distanceTo(cam) < range + CELL; },
    dispose() { group.removeFromParent(); for (const m of meshes) m.geometry.dispose(); material.dispose(); base.dispose(); tex.dispose(); GU.uGOn.value = 0; GU.uGround.value = null; },
  };
}
