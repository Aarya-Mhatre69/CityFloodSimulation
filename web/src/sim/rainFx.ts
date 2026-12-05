// Rain streaks: line segments positioned entirely in the vertex shader (no per-frame CPU work). The streak volume is a box that
// follows the camera focus and scales with view distance, so rain is visible from a 2 km orbit as well as from street level.
import * as THREE from "three";
import { U } from "../env";

export interface RainHandle {
  mesh: THREE.LineSegments;
  update(focus: THREE.Vector3, size: number, amount: number, time: number): void;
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
  const mesh = new THREE.LineSegments(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 7; mesh.visible = false;
  return {
    mesh,
    update(focus, size, amount, time) { uniforms.uFocus.value.copy(focus); uniforms.uS.value = size; uniforms.uAmt.value = amount; uniforms.uRainTime.value = time; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
