// Flood water surface: a grid mesh over the simulation cells. The vertex shader lifts vertices to ground + water depth read
// from the solver's state texture; the fragment shader re-samples depth bilinearly per pixel (smooth wet/dry edge), tints by
// depth, and adds ripples, rain rings and foam. Lighting reuses the shared time-of-day uniforms from env.ts.
import * as THREE from "three";
import { GLSL_COMMON, U } from "../env";
import { DEPTH_STOPS, FLOOD_THRESHOLD_M } from "./params";
import type { SimGrid } from "./grid";

function rampGlsl(): string {
  const s = DEPTH_STOPS;
  let g = "vec3 depthRamp(float d){\n";
  g += `  if (d <= ${s[0].d.toFixed(2)}) return vec3(${s[0].rgb.join(",")});\n`;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    g += `  if (d <= ${b.d.toFixed(2)}) return mix(vec3(${a.rgb.join(",")}), vec3(${b.rgb.join(",")}), (d - ${a.d.toFixed(2)}) / ${(b.d - a.d).toFixed(2)});\n`;
  }
  return g + `  return vec3(${s[s.length - 1].rgb.join(",")});\n}\n`;
}

export interface WaterHandle {
  mesh: THREE.Mesh;
  setTextures(state: THREE.Texture, flux: THREE.Texture): void;
  uniforms: Record<string, THREE.IUniform>;
  triangles: number;
  dispose(): void;
}

export function createWaterMesh(grid: SimGrid, terrTex: THREE.Texture, stride: number, lift: number): WaterHandle {
  const nx = Math.ceil((grid.w - 1) / stride) + 1, ny = Math.ceil((grid.h - 1) / stride) + 1;
  const pos = new Float32Array(nx * ny * 3);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const ci = Math.min(i * stride, grid.w - 1), cj = Math.min(j * stride, grid.h - 1), k = (j * nx + i) * 3;
    pos[k] = grid.minE + ci * grid.dx; pos[k + 1] = 0; pos[k + 2] = -(grid.minN + cj * grid.dx);
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6); let q = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const cx = grid.minE + ((grid.w - 1) * grid.dx) / 2, cz = -(grid.minN + ((grid.h - 1) * grid.dx) / 2);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, 0, cz), Math.hypot(grid.w, grid.h) * grid.dx / 2 + 500);

  const uniforms: Record<string, THREE.IUniform> = {
    ...U,
    tState: { value: null }, tFlux: { value: null }, tTerr: { value: terrTex },
    uGrid: { value: new THREE.Vector4(grid.minE, grid.minN, grid.dx, lift) }, uSize: { value: new THREE.Vector2(grid.w, grid.h) },
    uTide: { value: 0 }, uRain: { value: 0 }, uThr: { value: FLOOD_THRESHOLD_M },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      precision highp sampler2D;
      uniform sampler2D tState, tTerr; uniform vec4 uGrid; uniform ivec2 uSize; uniform float uTide;
      varying vec3 vW;
      void main(){
        ivec2 c = clamp(ivec2(floor((position.x - uGrid.x) / uGrid.z + 0.5), floor((-position.z - uGrid.y) / uGrid.z + 0.5)), ivec2(0), uSize - 1);
        vec4 T = texelFetch(tTerr, c, 0);
        float d = T.z > 0.5 ? max(uTide - T.x, 0.0) : texelFetch(tState, c, 0).x;
        vec3 w = vec3(position.x, T.x + d + uGrid.w, position.z);
        vW = w;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      precision highp sampler2D;
      ${GLSL_COMMON}
      uniform sampler2D tState, tFlux, tTerr; uniform vec4 uGrid; uniform ivec2 uSize; uniform float uTide, uRain, uThr;
      varying vec3 vW;
      ${rampGlsl()}
      float cellDepth(ivec2 c){
        c = clamp(c, ivec2(0), uSize - 1);
        vec4 T = texelFetch(tTerr, c, 0);
        return T.z > 0.5 ? max(uTide - T.x, 0.0) : texelFetch(tState, c, 0).x;
      }
      vec2 hash22(vec2 p){ return vec2(hash12(p), hash12(p + 37.7)); }
      // gradient of expanding rain rings (one random drop per 2.2 m cell)
      vec2 rainRings(vec2 p, float density){
        vec2 q = p / 2.2, i = floor(q), f = fract(q);
        vec2 h = hash22(i);
        if (h.x > density) return vec2(0.0);
        vec2 ctr = 0.2 + 0.6 * h;
        float t = fract(uTime * (0.8 + 0.6 * h.y) + h.x * 7.0);
        vec2 dv = f - ctr; float r = length(dv);
        float ring = exp(-pow((r - t * 0.5) / 0.045, 2.0)) * (1.0 - t);
        return dv / max(r, 1e-3) * ring;
      }
      void main(){
        vec2 u = (vec2(vW.x, -vW.z) - uGrid.xy) / uGrid.z;
        ivec2 c0 = ivec2(floor(u)); vec2 f = fract(u);
        ivec2 cn = ivec2(floor(u + 0.5));
        if (cn.x >= 0 && cn.y >= 0 && cn.x < uSize.x && cn.y < uSize.y && texelFetch(tTerr, cn, 0).z > 0.5) discard;   // sea cell: the sea plane draws it
        float d = mix(mix(cellDepth(c0), cellDepth(c0 + ivec2(1, 0)), f.x), mix(cellDepth(c0 + ivec2(0, 1)), cellDepth(c0 + ivec2(1, 1)), f.x), f.y);
        if (d < uThr * 0.15) discard;
        vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
        // flow speed from the face fluxes (m/s, cell-centred estimate)
        ivec2 cc = clamp(cn, ivec2(0), uSize - 1);
        vec4 F0 = texelFetch(tFlux, cc, 0), Fe = texelFetch(tFlux, clamp(cc + ivec2(1, 0), ivec2(0), uSize - 1), 0), Fw = texelFetch(tFlux, clamp(cc - ivec2(1, 0), ivec2(0), uSize - 1), 0);
        vec4 Fn = texelFetch(tFlux, clamp(cc + ivec2(0, 1), ivec2(0), uSize - 1), 0), Fs = texelFetch(tFlux, clamp(cc - ivec2(0, 1), ivec2(0), uSize - 1), 0);
        float qx = 0.5 * ((F0.x - Fe.y) + (Fw.x - F0.y)), qy = 0.5 * ((F0.z - Fn.w) + (Fs.z - F0.w));
        float speed = length(vec2(qx, qy)) / (uGrid.z * max(d, 0.05));
        // ripples: base noise, stronger with flow speed, plus rain rings
        float fade = exp(-dist / 1800.0);
        vec2 p = vW.xz;
        vec2 g = (vec2(vnoise(p * 0.7 + uTime * 0.6), vnoise(p * 0.7 - uTime * 0.5 + 19.0)) - 0.5) * (0.10 + 0.14 * min(speed, 2.0));
        g += vec2(0.8, 0.6) * cos(dot(vec2(0.8, 0.6), p) * 0.9 + uTime * 1.6) * 0.03;
        g += rainRings(p, uRain) * 0.35 * smoothstep(0.02, 0.2, uRain);
        vec3 N = normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
        float cosv = clamp(dot(N, V), 0.0, 1.0);
        float Fr = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
        vec3 R = reflect(-V, N); R.y = abs(R.y);
        vec3 light = uAmbSky * 0.7 + uSunColor * 0.25 + uMoonColor * 0.6;
        vec3 body = depthRamp(d) * light;
        vec3 col = mix(body, skyColor(R), Fr * 0.9);
        col += uSunColor * pow(max(dot(R, uSunDir), 0.0), 220.0) * 2.0 + uMoonColor * pow(max(dot(R, uMoonDir), 0.0), 220.0) * 5.0;
        // foam: thin water at the front, and fast flow
        float nz = vnoise(p * 1.1 + vec2(uTime * 0.3, -uTime * 0.2));
        float edge = 1.0 - smoothstep(0.03, 0.22, d + (nz - 0.5) * 0.10);
        float fast = smoothstep(0.8, 2.0, speed) * smoothstep(0.35, 0.75, nz);
        float foam = clamp(edge * (0.55 + 0.45 * nz) + fast * 0.6, 0.0, 1.0);
        col = mix(col, vec3(0.86, 0.9, 0.92) * (uAmbSky * 0.9 + uSunColor * 0.25 + uMoonColor * 0.8), foam);
        float alpha = mix(0.5, 0.93, smoothstep(0.1, 1.2, d)) * smoothstep(uThr * 0.15, uThr * 0.6, d);
        alpha = clamp(max(alpha, foam * 0.85) + Fr * 0.25, 0.0, 0.97);
        col = applyFog(col, dist);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.visible = false;
  return {
    mesh, uniforms, triangles: idx.length / 3,
    setTextures(state, flux) { uniforms.tState.value = state; uniforms.tFlux.value = flux; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
