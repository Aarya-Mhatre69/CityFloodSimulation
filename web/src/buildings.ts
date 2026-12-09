import * as THREE from "three";
import { SHADOW_LAYER } from "./shadows";
import { GLSL_COMMON, U } from "./env";
import { fetchBuildings, type CityManifest, type ChunkRef } from "./data/source";
import { WorkerPool, type WorkerLike } from "./workerPool";
import type { QualitySettings } from "./quality";

const MAX_FAILS = 4;

type State = "idle" | "loading" | "ready" | "failed";
interface Slot { ref: ChunkRef; state: State; fails: number; mesh?: THREE.Mesh; lod: number; lodCounts: number[]; cx: number; cy: number; minE: number; minN: number; buildings: number }

/** LOD with 8% hysteresis so a chunk sitting on a boundary does not flip every frame. */
export function pickLod(d: number, cur: number, lod1: number, lod2: number, h = 0.08): number {
  const t1 = cur >= 1 ? lod1 * (1 - h) : lod1 * (1 + h);
  const t2 = cur >= 2 ? lod2 * (1 - h) : lod2 * (1 + h);
  return d < t1 ? 0 : d < t2 ? 1 : 2;
}

export function createBuildingMaterial(windows: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uLod: { value: new THREE.Vector2(1e9, 1e9) }, uFade: { value: 1 } },
    defines: { WINDOWS: windows ? 1 : 0 },
    vertexShader: /* glsl */ `
      attribute vec4 aN; attribute vec3 aInfo;
      varying vec3 vW; varying vec3 vN; varying vec3 vInfo; varying float vEst;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz; vN = normalize(aN.xyz); vInfo = aInfo; vEst = aN.w;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vW; varying vec3 vN; varying vec3 vInfo; varying float vEst;
      uniform float uEstMode; uniform vec2 uLod; uniform float uFade;
      void main(){
        // distance dissolve: smaller buildings thin out (35% kept past lod1, 10% past lod2) with a pixel dither,
        // so the chunk-level draw-range switch (done only after the fade has finished) is invisible.
        float dd = length(vW - cameraPosition);
        float keep = 1.0 - 0.65 * smoothstep(uLod.x * 0.85, uLod.x * 1.15, dd) - 0.25 * smoothstep(uLod.y * 0.85, uLod.y * 1.15, dd);
        float dith = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        if (uFade > 0.5 && keep < 0.999 && vInfo.z > keep + dith * 0.1) discard;
        vec3 n = normalize(vN);
        float seed = vInfo.x, v = vInfo.y;
        float dist = length(vW - cameraPosition);
        bool wall = n.y < 0.5;
        // concrete palette: cool grey to warm sand, a few tinted facades
        // Indian city palette: whitewash, sand, ochre, terracotta, pale blue/green wash, a few grey concrete blocks
        float pk = fract(seed * 7.13), pj = fract(seed * 3.7);
        vec3 base = pk < 0.25 ? vec3(0.62, 0.60, 0.55) : pk < 0.45 ? vec3(0.66, 0.56, 0.42) : pk < 0.6 ? vec3(0.62, 0.40, 0.30) : pk < 0.72 ? vec3(0.68, 0.62, 0.38) : pk < 0.84 ? vec3(0.46, 0.55, 0.58) : vec3(0.40, 0.40, 0.41);
        base *= 0.85 + 0.3 * pj;
        if (!wall) base = mix(vec3(0.34, 0.33, 0.32), base * 0.7, step(0.55, fract(seed * 5.9)));
        if (uEstMode > 0.5) {
          if (vEst > 0.5) {
            // estimated height: flat, desaturated slate; roofs hatched so the height is visibly 'not real'
            base = mix(vec3(dot(base, vec3(0.333))), vec3(0.27, 0.30, 0.34), 0.55) * 0.92;
            if (!wall) { float hs = fract((vW.x + vW.z) / 3.0); base *= 1.0 - 0.28 * smoothstep(0.45, 0.5, hs) * (1.0 - smoothstep(0.0, 1500.0, length(vW - cameraPosition)) * 0.8); }
          } else {
            base = mix(base, vec3(0.86, 0.52, 0.20), 0.65); // measured height: warm amber
          }
        }
        vec3 emissive = vec3(0.0);
        float glass = 0.0;
        #if WINDOWS
        if (wall) {
          vec2 t2 = vec2(-n.z, n.x);
          float u = dot(vW.xz, t2) / 3.2;
          float f = v / 3.0;
          vec2 cell = vec2(floor(u), floor(f));
          vec2 fr = vec2(fract(u), fract(f));
          float win = step(0.22, fr.x) * step(fr.x, 0.78) * step(0.3, fr.y) * step(fr.y, 0.8) * step(0.0, v);
          float detail = 1.0 - smoothstep(350.0, 1200.0, dist);
          float winRaw = win;
          float r = hash12(cell + floor(seed * 400.0));
          float lit = step(r, 0.18 + 0.5 * fract(seed * 11.0));
          glass = winRaw * detail;
          vec3 warm = vec3(1.0, 0.72, 0.4);
          vec3 near = winRaw * lit * (0.7 + 0.8 * hash12(cell + 91.0)) * 1.6 * warm;
          // beyond window resolution: average glow per building so towers still read as lit from afar
          vec3 far = warm * (0.18 + 0.5 * fract(seed * 11.0)) * (0.35 + 0.65 * fract(seed * 5.3)) * 0.9 * step(0.0, v);
          emissive = mix(far, near, detail) * uNight;
        }
        #endif
        // ground-contact darkening and tall-wall gradient (cheap fake AO)
        float ao = wall ? mix(0.62, 1.0, smoothstep(-2.0, 6.0, v)) : 1.0;
        vec3 albedo = mix(base, vec3(0.03, 0.05, 0.08), glass * 0.75) * ao;
        gSun = sunShadow(vW, n);
        vec3 col = lightLambert(n, albedo);
        // glass catches a little sky
        col += glass * skyColor(reflect(normalize(vW - cameraPosition), n)) * 0.12;
        col += emissive;
        col = applyFog(col, dist);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export class BuildingManager {
  readonly group = new THREE.Group();
  private slots = new Map<string, Slot>();
  private pool: WorkerPool;
  private material: THREE.ShaderMaterial;
  private inflight = 0;
  private disposed = false;
  bytes = 0;

  constructor(private m: CityManifest, private q: QualitySettings, windows: boolean) {
    this.material = createBuildingMaterial(windows); this.material.uniforms.uLod.value.set(q.lod1, q.lod2);
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
    this.pool = new WorkerPool(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike, n);
    for (const ref of m.chunks) this.slots.set(`${ref.cx}_${ref.cy}`, { ref, state: "idle", fails: 0, lod: 0, lodCounts: [], cx: ref.cx, cy: ref.cy, minE: ref.cx * m.chunkM, minN: ref.cy * m.chunkM, buildings: 0 });
  }

  setQuality(q: QualitySettings, windows: boolean) { this.q = q; this.material.uniforms.uLod.value.set(q.lod1, q.lod2); this.material.defines.WINDOWS = windows ? 1 : 0; this.material.needsUpdate = true; }

  get loaded() { let n = 0; for (const s of this.slots.values()) if (s.state === "ready") n++; return n; }
  get failedNow() { let n = 0; for (const s of this.slots.values()) if (s.state === "failed") n++; return n; }
  get total() { return this.slots.size; }
  get visible() { let n = 0; for (const s of this.slots.values()) if (s.mesh?.visible) n++; return n; }
  get buildingsLoaded() { let n = 0; for (const s of this.slots.values()) if (s.state === "ready") n += s.buildings; return n; }

  private dist2D(s: Slot, e: number, n: number) {
    const c = this.m.chunkM;
    const dx = Math.max(s.minE - e, 0, e - (s.minE + c)), dn = Math.max(s.minN - n, 0, n - (s.minN + c));
    return Math.hypot(dx, dn);
  }

  /** Streaming + LOD pass; camera in world metres. Returns number of chunks still wanted but not ready. */
  update(cam: THREE.Vector3, radius = this.q.loadRadius): number {
    const e = cam.x, n = -cam.z;
    const want: Slot[] = [];
    for (const s of this.slots.values()) {
      const d = this.dist2D(s, e, n);
      if (s.state === "ready") {
        if (d > radius * 1.3 + 500) this.unload(s);
        else {
          const lod = pickLod(d, s.lod, this.q.lod1 * 1.15, this.q.lod2 * 1.15); // only prune once the shader fade is complete
          if (lod !== s.lod || !s.mesh!.visible) { s.lod = lod; s.mesh!.geometry.setDrawRange(0, s.lodCounts[lod]); }
          s.mesh!.visible = d < this.q.drawDistance;
        }
      } else if ((s.state === "idle") && d <= radius) want.push(s);
    }
    want.sort((a, b) => this.dist2D(a, e, n) - this.dist2D(b, e, n));
    for (const s of want) { if (this.inflight >= 4) break; this.load(s); }
    let outstanding = 0;
    for (const s of this.slots.values()) if ((s.state === "idle" || s.state === "loading") && this.dist2D(s, e, n) <= radius) outstanding++;
    return outstanding;
  }

  private async load(s: Slot) {
    s.state = "loading"; this.inflight++;
    const id = `${s.cx}_${s.cy}`;
    try {
      const buf = await fetchBuildings(s.ref); this.bytes += buf.byteLength;
      if (this.disposed) throw new Error("disposed");
      const r = await this.pool.run(id, buf, { cx: s.cx, cy: s.cy, chunkM: this.m.chunkM, n: s.ref.n });
      if (this.disposed) throw new Error("disposed"); // finished after dispose(): do not add to a dead manager
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(r.position, 3));
      g.setAttribute("aN", new THREE.BufferAttribute(r.normal, 4, true));
      g.setAttribute("aInfo", new THREE.BufferAttribute(r.info, 3));
      g.setIndex(new THREE.BufferAttribute(r.index, 1));
      const b = r.bbox;
      g.boundingBox = new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5]));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      g.setDrawRange(0, r.lod[0]);
      const mesh = new THREE.Mesh(g, this.material);
      mesh.position.set(s.minE, 0, -s.minN);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.layers.enable(SHADOW_LAYER);
      s.mesh = mesh; s.lodCounts = r.lod; s.lod = 0; s.state = "ready"; s.buildings = r.count;
      this.group.add(mesh);
    } catch (err) {
      if (!this.disposed) {
        console.warn("chunk failed", id, err); s.state = "failed"; s.fails++;
        if (s.fails < MAX_FAILS) setTimeout(() => { if (!this.disposed && s.state === "failed") s.state = "idle"; }, 1500 * s.fails); // retry with back-off
      }
    }
    this.inflight--;
  }

  private unload(s: Slot) {
    if (!s.mesh) return; this.group.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh = undefined; s.state = "idle";
  }

  dispose() {
    this.disposed = true;
    this.pool.dispose(); // terminates workers and rejects in-flight jobs
    for (const s of this.slots.values()) { if (s.mesh) { this.group.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh = undefined; } s.state = "idle"; }
    this.slots.clear();
    this.group.clear();
    this.material.dispose();
  }
}
