import * as THREE from "three";
import { GLSL_COMMON, U } from "./env";

export function createSky(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        vec3 col = skyColor(d);
        // stars
        vec2 sp = d.xz / (abs(d.y) + 0.6) * 220.0;
        vec2 cell = floor(sp); float h = hash12(cell);
        float star = step(0.9965, h) * (1.0 - smoothstep(0.0, 0.35, length(fract(sp) - 0.5))) * (0.6 + 0.4 * sin(uTime * 2.0 + h * 40.0));
        col += vec3(0.8, 0.85, 1.0) * star * uNight * smoothstep(0.0, 0.25, d.y);
        // moon
        float md = dot(d, uMoonDir);
        col += vec3(0.75, 0.82, 1.0) * smoothstep(0.9993, 0.9998, md) * uNight * 0.9;
        // sun disc
        float sd = dot(d, uSunDir);
        col += uSunColor * smoothstep(0.99955, 0.9998, sd) * 3.0 * uSunVis;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  m.scale.setScalar(30000); m.frustumCulled = false; m.renderOrder = -10;
  return m;
}
