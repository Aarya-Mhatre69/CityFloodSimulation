// Rain streaks: line segments positioned entirely in the vertex shader (no per-frame CPU work). The streak volume is a box that
// follows the camera focus and scales with view distance, so rain is visible from a 2 km orbit as well as from street level.
import * as THREE from "three";
import { U } from "../env";

export interface RainHandle {
  mesh: THREE.Object3D;
  update(focus: THREE.Vector3, size: number, amount: number, time: number, aspect?: number): void;
  dispose(): void;
}

export function createRain(count: number): RainHandle {
  const seed = new Float32Array(count * 2 * 4), end = new Float32Array(count * 2), pos = new Float32Array(count * 2 * 3);
  let s = 12345; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < count; i++) {
    const a = rnd(), b = rnd(), c = rnd(), d = rnd();
    for (let v = 0; v < 2; v++) { const k = (i * 2 + v) * 4; seed[k] = a; seed[k + 1] = b; seed[k + 2] = c; seed[k + 3] = d; end[i * 2 + v] = v; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
  geo.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const uniforms = { ...U, uFocus: { value: new THREE.Vector3() }, uS: { value: 500 }, uAmt: { value: 0 }, uRainTime: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 aSeed; attribute float aEnd;
      uniform vec3 uFocus; uniform float uS, uAmt, uRainTime;
      varying float vA;
      void main(){
        float S = uS, H = S * 1.1;
        vec3 s = aSeed.xyz;
        float x = uFocus.x + (fract(s.x - uFocus.x / S) - 0.5) * S;
        float z = uFocus.z + (fract(s.z - uFocus.z / S) - 0.5) * S;
        float y = uFocus.y + (fract(s.y - uRainTime * 1.35 * S / H) - 0.30) * H;
        vec3 dir = normalize(vec3(0.18, -1.0, 0.07));
        vec3 head = vec3(x, y, z);
        vec3 p = head - dir * (aEnd * S * 0.05);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = length(mv.xyz);
        vA = (1.0 - aEnd * 0.9) * (0.15 + 0.35 * aSeed.w) * (1.0 - smoothstep(S * 1.1, S * 2.4, dist));
        if (aSeed.w > uAmt) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uAmbSky, uSunColor, uMoonColor; varying float vA;
      void main(){
        vec3 light = uAmbSky * 0.9 + uSunColor * 0.2 + uMoonColor * 0.8;
        gl_FragColor = vec4(vec3(0.78, 0.85, 0.92) * light * 1.6, vA);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const streaks = new THREE.LineSegments(geo, mat); streaks.frustumCulled = false; streaks.renderOrder = 7;
  // Map-wide rain: slanted streaks drawn over the whole view, so rain is visible everywhere on screen, not only in the box around the focus.
  const sheetU = { uAmt: { value: 0 }, uT: { value: 0 }, uAsp: { value: 1.5 } };
  const sheetMat = new THREE.ShaderMaterial({
    uniforms: sheetU, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: /* glsl */ `
      uniform float uAmt, uT, uAsp; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float layer(vec2 uv, float cols, float speed, float len, float seedOff){
        vec2 p = vec2((uv.x * uAsp + uv.y * 0.12) * cols, uv.y * cols * 0.5 + uT * speed);
        vec2 id = floor(p), f = fract(p);
        float r = h(id + seedOff);
        float x = abs(f.x - (0.25 + 0.5 * h(id + 7.0 + seedOff)));
        float on = step(r, uAmt) * (1.0 - smoothstep(0.0, 0.05, x)) * (1.0 - smoothstep(0.0, len, abs(f.y - 0.5)));
        return on;
      }
      void main(){
        float a = layer(vUv, 90.0, 9.0, 0.45, 0.0) * 0.16 + layer(vUv, 150.0, 13.0, 0.4, 5.0) * 0.12 + layer(vUv, 60.0, 6.0, 0.5, 9.0) * 0.2;
        gl_FragColor = vec4(0.8, 0.86, 0.93, a * 0.6);
      }`,
  });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sheetMat); sheet.frustumCulled = false; sheet.renderOrder = 9;
  const mesh = new THREE.Group(); mesh.add(streaks, sheet); mesh.visible = false;
  return {
    mesh,
    update(focus, size, amount, time, aspect = 1.5) {
      uniforms.uFocus.value.copy(focus); uniforms.uS.value = size; uniforms.uAmt.value = amount; uniforms.uRainTime.value = time;
      sheetU.uAmt.value = amount * 0.5; sheetU.uT.value = time; sheetU.uAsp.value = aspect;
    },
    dispose() { geo.dispose(); mat.dispose(); sheet.geometry.dispose(); sheetMat.dispose(); },
  };
}
