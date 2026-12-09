import * as THREE from "three";
import { SHADOW_LAYER } from "./shadows";
import { GLSL_COMMON, U } from "./env";
import { GU } from "./scenery";
import { hfExtent, sampleHF, type Heightfield } from "./data/heightfield";

export interface TerrainHandle {
  group: THREE.Group;
  stepPx: number;
  /** Water RENDER quality tier 0-3 (shader detail). NOT a height: the flood sim must use waterSurfaceY. */
  waterQuality: number;
  setWaterQuality(q: number): void;
  /** World Y (metres, same vertical datum as the terrain) of the rendered water surface plane. */
  readonly waterSurfaceY: number;
  setWaterSurfaceY(y: number): void;
  dispose(): void;
  extent: ReturnType<typeof hfExtent>;
}

const SEA_FLOOR = -3;
/** Terrain heights are Copernicus WorldDEM-30 orthometric heights above the EGM2008 geoid, NOT local mean sea level or a tide-gauge chart datum. */
export const VERTICAL_DATUM = "EGM2008 (WorldDEM-30); not local MSL or chart datum";
/** The land skirt extends this far beyond the DEM edge so the terrain never ends in a visible cliff (fog hides it). */
export const SKIRT_M = 15000;

export function buildTerrain(hf: Heightfield, stepPx: number, waterQuality: number, waterSurfaceY = 0): TerrainHandle {
  const ex = hfExtent(hf);
  const step = ex.pxMetres * stepPx;
  const gw = Math.floor((ex.maxE - ex.minE) / step) + 1, gh = Math.floor((ex.maxN - ex.minN) / step) + 1;
  const sx = (ex.maxE - ex.minE) / (gw - 1), sy = (ex.maxN - ex.minN) / (gh - 1);
  const pos = new Float32Array(gw * gh * 3), hs = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const e = ex.minE + i * sx, n = ex.minN + j * sy;
    let h = sampleHF(hf, e, n);
    h = Math.max(h, SEA_FLOOR);
    const k = j * gw + i; hs[k] = h; pos[k * 3] = e; pos[k * 3 + 1] = h; pos[k * 3 + 2] = -n;
  }
  const idx = new Uint32Array((gw - 1) * (gh - 1) * 6); let q = 0;
  for (let j = 0; j < gh - 1; j++) for (let i = 0; i < gw - 1; i++) {
    const a = j * gw + i, b = a + 1, c = a + gw, d = c + 1; // north (j+1) is -z
    idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c;
  }
  // normals: central differences
  const nor = new Float32Array(gw * gh * 3);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const hl = hs[j * gw + Math.max(i - 1, 0)], hr = hs[j * gw + Math.min(i + 1, gw - 1)];
    const hd = hs[Math.max(j - 1, 0) * gw + i], hu = hs[Math.min(j + 1, gh - 1) * gw + i];
    const dx = (hr - hl) / (2 * sx), dn = (hu - hd) / (2 * sy);
    const l = Math.hypot(dx, dn, 1), k = (j * gw + i) * 3;
    nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = dn / l; // z = -north => d/dz = -dn, normal z = +dn
  }
  // outer skirt ring: perimeter vertices pushed outward at their own (clamped) height, so land continues into the fog
  const per: number[] = [];
  for (let i = 0; i < gw; i++) per.push(i);
  for (let j = 1; j < gh; j++) per.push(j * gw + gw - 1);
  for (let i = gw - 2; i >= 0; i--) per.push((gh - 1) * gw + i);
  for (let j = gh - 2; j >= 1; j--) per.push(j * gw);
  const P = per.length, nInner = gw * gh;
  const posAll = new Float32Array((nInner + P) * 3), norAll = new Float32Array((nInner + P) * 3), idxAll = new Uint32Array(idx.length + P * 6);
  posAll.set(pos); norAll.set(nor); idxAll.set(idx);
  for (let t = 0; t < P; t++) {
    const k = per[t], i = k % gw, j = (k / gw) | 0;
    const ox = i === 0 ? -1 : i === gw - 1 ? 1 : 0, oy = j === 0 ? -1 : j === gh - 1 ? 1 : 0; // outward in (east, north)
    const o = nInner + t;
    posAll[o * 3] = pos[k * 3] + ox * SKIRT_M; posAll[o * 3 + 1] = pos[k * 3 + 1]; posAll[o * 3 + 2] = pos[k * 3 + 2] - oy * SKIRT_M; // z = -north
    norAll[o * 3] = 0; norAll[o * 3 + 1] = 1; norAll[o * 3 + 2] = 0;
    const k1 = per[(t + 1) % P], o1 = nInner + ((t + 1) % P); // perimeter runs counter-clockwise (east,north), outside on the right
    let w = idx.length + t * 6;
    idxAll[w++] = k; idxAll[w++] = o; idxAll[w++] = k1; idxAll[w++] = k1; idxAll[w++] = o; idxAll[w++] = o1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(posAll, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(norAll, 3));
  geo.setIndex(new THREE.BufferAttribute(idxAll, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3((ex.minE + ex.maxE) / 2, 0, -(ex.minN + ex.maxN) / 2), Math.hypot(ex.maxE - ex.minE, ex.maxN - ex.minN) / 2 + SKIRT_M * 1.5);

  const tex = new THREE.DataTexture(toHalf(hs), gw, gh, THREE.RedFormat, THREE.HalfFloatType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.needsUpdate = true;
  const ext = { value: new THREE.Vector4(ex.minE, ex.minN, ex.maxE - ex.minE, ex.maxN - ex.minN) };
  const uWaterY = { value: waterSurfaceY };

  const tmat = new THREE.ShaderMaterial({
    uniforms: { ...U, ...GU },
    vertexShader: `varying vec3 vW; varying vec3 vN; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vN = normal; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform sampler2D uGround; uniform vec2 uGSize; uniform float uGOn;
      varying vec3 vW; varying vec3 vN;
      vec3 surf(int k){
        if (k == 1) return vec3(0.17, 0.27, 0.085);   // grass / park
        if (k == 2) return vec3(0.055, 0.15, 0.06);   // forest
        if (k == 3) return vec3(0.52, 0.45, 0.30);    // sand
        if (k == 4) return vec3(0.33, 0.27, 0.20);    // bare / construction
        if (k == 5) return vec3(0.09, 0.17, 0.10);    // wetland / mangrove
        if (k == 6) return vec3(0.30, 0.27, 0.23);    // residential ground
        if (k == 7) return vec3(0.27, 0.27, 0.28);    // industrial / commercial
        if (k == 9) return vec3(0.22, 0.25, 0.10);    // farmland
        return vec3(0.0);
      }
      void main(){
        vec3 n = normalize(vN);
        float h = vW.y, slope = 1.0 - n.y;
        float nz = vnoise(vW.xz * 0.012) * 0.6 + vnoise(vW.xz * 0.09) * 0.4;
        vec3 floorC = vec3(0.035, 0.07, 0.075);
        vec3 mud = vec3(0.22, 0.19, 0.145);
        vec3 low = mix(vec3(0.115, 0.125, 0.095), vec3(0.15, 0.15, 0.12), nz);
        vec3 hill = mix(vec3(0.07, 0.13, 0.07), vec3(0.11, 0.16, 0.085), nz);
        vec3 rock = vec3(0.2, 0.19, 0.175);
        vec3 c = mix(floorC, mud, smoothstep(-1.5, 0.3, h));
        c = mix(c, low, smoothstep(0.8, 3.5, h));
        c = mix(c, hill, smoothstep(25.0, 60.0, h));
        c = mix(c, rock, smoothstep(0.18, 0.5, slope));
        float gh = 0.0, wet = 0.0;
        if (uGOn > 0.5) {
          vec2 guv = vec2(vW.x / uGSize.x, 1.0 + vW.z / uGSize.y);
          if (guv.x > 0.0 && guv.x < 1.0 && guv.y > 0.0 && guv.y < 1.0) {
            vec3 g = texture2D(uGround, guv).rgb * 255.0 + 0.5;
            int k = int(g.r), rd = int(g.g);
            // bilinear coverage of the road mask removes the stair-stepping of the 3 m texels
            vec2 px = guv * uGSize / 3.0 - 0.5, fp = fract(px); vec2 b = (floor(px) + 0.5) * 3.0 / uGSize;
            vec2 o = 3.0 / uGSize;
            vec4 r4 = vec4(texture2D(uGround, b).g, texture2D(uGround, b + vec2(o.x, 0.0)).g, texture2D(uGround, b + vec2(0.0, o.y)).g, texture2D(uGround, b + o).g);
            vec4 rm = step(0.5 / 255.0, r4);
            float cov = mix(mix(rm.x, rm.y, fp.x), mix(rm.z, rm.w, fp.x), fp.y);
            float rcov = smoothstep(0.35, 0.65, cov);
            if (rd == 0) { float mx = max(max(r4.x, r4.y), max(r4.z, r4.w)); rd = int(mx * 255.0 + 0.5); }
            if (k > 0 && k != 8 && h > -0.5) { c = mix(c, surf(k) * (0.9 + 0.3 * nz), 0.92); gh = 1.0; }
            if (k == 8 && h > 0.4) { c = vec3(0.06, 0.17, 0.17); wet = 1.0; }
            if (rd > 0 && k != 8) {
              vec3 rc = rd == 1 ? vec3(0.4, 0.36, 0.3) : rd == 5 ? vec3(0.16, 0.15, 0.14) : rd == 4 ? vec3(0.19, 0.19, 0.2) : vec3(0.23, 0.23, 0.24);
              c = mix(c, rc, rcov * (rd == 1 ? 0.7 : 0.95));
            }
          }
        }
        // faint 100 m survey grid near the camera
        vec2 g = abs(fract(vW.xz / 100.0 - 0.5) - 0.5) / fwidth(vW.xz / 100.0);
        float line = 1.0 - min(min(g.x, g.y), 1.0);
        float dist = length(vW - cameraPosition);
        c += vec3(0.03, 0.035, 0.04) * line * (1.0 - gh) * (1.0 - smoothstep(400.0, 2500.0, dist)) * step(0.0, h);
        gSun = sunShadow(vW, n);
        vec3 col = lightLambert(n, c);
        col = applyFog(col, dist);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const terrain = new THREE.Mesh(geo, tmat); terrain.layers.enable(SHADOW_LAYER);

  const wmat = new THREE.ShaderMaterial({
    uniforms: { ...U, uHeightTex: { value: tex }, uExt: ext, uWaterY },
    defines: { WQ: waterQuality },
    transparent: true, depthWrite: false,
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform sampler2D uHeightTex; uniform vec4 uExt; uniform float uWaterY;
      varying vec3 vW;
      vec3 waveN(vec2 p, float dist){
        float t = uTime;
        vec2 g = vec2(0.0);
        float fade = exp(-dist / 2500.0);
        g += vec2(0.8, 0.6) * cos(dot(vec2(0.8, 0.6), p) * 0.30 + t * 1.1) * 0.10;
        g += vec2(-0.5, 0.86) * cos(dot(vec2(-0.5, 0.86), p) * 0.55 + t * 1.5) * 0.07;
        #if WQ >= 2
        g += vec2(0.2, -0.98) * cos(dot(vec2(0.2, -0.98), p) * 1.10 + t * 2.1) * 0.045;
        #endif
        #if WQ >= 3
        g += (vec2(vnoise(p * 0.9 + t * 0.7), vnoise(p * 0.9 - t * 0.6 + 17.0)) - 0.5) * 0.16;
        #endif
        return normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
      }
      void main(){
        vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
        vec3 N = vec3(0.0, 1.0, 0.0);
        #if WQ >= 1
        N = waveN(vW.xz, dist);
        #endif
        float cosv = clamp(dot(N, V), 0.0, 1.0);
        float F = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
        vec3 R = reflect(-V, N); R.y = abs(R.y);
        vec3 refl = skyColor(R);
        float depth = 12.0;
        vec2 uv = (vW.xz * vec2(1.0, -1.0) - uExt.xy) / uExt.zw;
        #if WQ >= 2
        if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) depth = max(uWaterY - texture2D(uHeightTex, uv).r, 0.0);
        #else
        depth = 6.0;
        #endif
        vec3 light = uAmbSky * 0.7 + uSunColor * 0.25 + uMoonColor * 0.6;
        vec3 shallow = vec3(0.10, 0.30, 0.29), deep = vec3(0.012, 0.06, 0.095);
        vec3 body = mix(shallow, deep, 1.0 - exp(-depth * 0.22)) * light;
        vec3 col = mix(body, refl, F);
        float alpha = clamp(1.0 - exp(-depth * 0.55) + F * 0.6, 0.0, 1.0);
        #if WQ >= 1
        col += uSunColor * pow(max(dot(R, uSunDir), 0.0), 300.0) * 2.5 + uMoonColor * pow(max(dot(R, uMoonDir), 0.0), 300.0) * 6.0;
        #endif
        #if WQ >= 2
        float nz = vnoise(vW.xz * 0.35 + vec2(uTime * 0.25, -uTime * 0.18));
        float edge = depth + (nz - 0.5) * 0.45 + 0.12 * sin(uTime * 1.2 + vW.x * 0.08 + vW.z * 0.05);
        float foam = (1.0 - smoothstep(0.0, 0.55, edge)) * smoothstep(0.25, 0.7, vnoise(vW.xz * 1.3 + uTime * 0.3));
        foam += (1.0 - smoothstep(0.0, 0.18, edge)) * 0.6;
        foam = clamp(foam, 0.0, 1.0) * step(depth, 11.0);
        vec3 foamC = vec3(0.85, 0.9, 0.92) * (uAmbSky * 0.9 + uSunColor * 0.25 + uMoonColor * 0.8);
        col = mix(col, foamC, foam);
        alpha = max(alpha, foam);
        #endif
        col = applyFog(col, dist);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(120000, 120000), wmat);
  water.rotation.x = -Math.PI / 2; water.position.set((ex.minE + ex.maxE) / 2, waterSurfaceY, -(ex.minN + ex.maxN) / 2);
  water.frustumCulled = false; water.renderOrder = 5;

  const group = new THREE.Group(); group.add(terrain, water);
  let surfY = waterSurfaceY, quality = waterQuality;
  return {
    group, extent: ex, stepPx,
    get waterQuality() { return quality; },
    setWaterQuality(l) { quality = l; wmat.defines.WQ = l; wmat.needsUpdate = true; },
    get waterSurfaceY() { return surfY; },
    setWaterSurfaceY(y) { surfY = y; uWaterY.value = y; water.position.y = y; },
    dispose() { group.removeFromParent(); geo.dispose(); tmat.dispose(); wmat.dispose(); tex.dispose(); water.geometry.dispose(); },
  };
}

function toHalf(a: Float32Array) {
  const o = new Uint16Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = THREE.DataUtils.toHalfFloat(a[i]);
  return o;
}
