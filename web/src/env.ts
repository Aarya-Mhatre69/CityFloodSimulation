// Time-of-day environment: shared uniforms + GLSL helpers used by sky, terrain, water and buildings.
import * as THREE from "three";

export const U = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color() },      // already multiplied by intensity
  uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
  uMoonColor: { value: new THREE.Color() },
  uAmbSky: { value: new THREE.Color() },
  uAmbGround: { value: new THREE.Color() },
  uZenith: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uFogColor: { value: new THREE.Color() },
  uFogDensity: { value: 0.0003 },
  uNight: { value: 0 },
  uTime: { value: 0 },
  uSunVis: { value: 1 },
  uEstMode: { value: 1 },
  // sun shadow map (shadows.ts); uShadowOn = 0 on Lite/Balanced, at night, or before the first pass
  uShadowMap: { value: null as THREE.Texture | null },
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowP: { value: new THREE.Vector3(1 / 2048, 1e-4, 1) }, // texel (uv), depth bias, texel (m)
  uShadowOn: { value: 0 },
};

/** 0.98 fog at 0.9*D needs (0.9*D*k)^2 = ln(50) => k = 2.198/D. */
export const FOG_K = 2.2;

const c = (hex: string) => new THREE.Color(hex);
type Stop = [number, THREE.Color];
const ZENITH: Stop[] = [[-0.3, c("#03050c")], [-0.1, c("#0a1030")], [0, c("#27346b")], [0.12, c("#3668b0")], [0.5, c("#2c68c0")]];
const HORIZON: Stop[] = [[-0.3, c("#080d18")], [-0.1, c("#2a2448")], [0, c("#e98a58")], [0.12, c("#e6c3a0")], [0.5, c("#b6d0e8")]];
const AMB_SKY: Stop[] = [[-0.3, c("#16233f")], [-0.05, c("#222a50")], [0.05, c("#6a5a7a")], [0.25, c("#4a6283")], [0.6, c("#566f94")]];
const SUN: Stop[] = [[-0.1, c("#ff6a30")], [0.05, c("#ff9a52")], [0.25, c("#ffd9b0")], [0.6, c("#fff2e0")]];

function grad(stops: Stop[], e: number, out: THREE.Color) {
  if (e <= stops[0][0]) return out.copy(stops[0][1]);
  for (let i = 1; i < stops.length; i++) {
    if (e <= stops[i][0]) { const t = (e - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]); return out.copy(stops[i - 1][1]).lerp(stops[i][1], t); }
  }
  return out.copy(stops[stops.length - 1][1]);
}
const ss = (a: number, b: number, x: number) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export const PRESETS: { id: string; label: string; hour: number }[] = [
  { id: "dawn", label: "Dawn", hour: 6.3 },
  { id: "noon", label: "Noon", hour: 12.5 },
  { id: "dusk", label: "Dusk", hour: 17.6 },
  { id: "night", label: "Night", hour: 22 },
];

/** Sun: rises east at 06:00, sets west at 18:00, 62 degree noon elevation (illustrative, not a solar ephemeris). */
export function setHour(hour: number, drawDistance: number): void {
  const h = ((hour % 24) + 24) % 24;
  const sinE = Math.sin((Math.PI * (h - 6)) / 12) * Math.sin((62 * Math.PI) / 180);
  const elev = Math.asin(sinE), az = ((90 + (h - 6) * 15) * Math.PI) / 180; // 90 = east, 180 = south
  const ce = Math.cos(elev);
  // az measured clockwise from north: east = +x, north = -z
  U.uSunDir.value.set(Math.sin(az) * ce, sinE, -Math.cos(az) * ce).normalize();
  U.uMoonDir.value.set(-U.uSunDir.value.x * 0.8 + 0.1, Math.max(0.35, -sinE * 0.9 + 0.2), -U.uSunDir.value.z * 0.8).normalize();
  const sunI = ss(-0.05, 0.07, sinE) * 1.5, moonI = (1 - ss(-0.2, 0.0, sinE)) * 0.28;
  grad(SUN, sinE, U.uSunColor.value).multiplyScalar(sunI);
  U.uMoonColor.value.set("#8fa6d8").multiplyScalar(moonI);
  grad(ZENITH, sinE, U.uZenith.value); grad(HORIZON, sinE, U.uHorizon.value);
  grad(AMB_SKY, sinE, U.uAmbSky.value);
  U.uAmbGround.value.copy(U.uAmbSky.value).multiplyScalar(0.35).lerp(c("#2a2420"), 0.35);
  U.uFogColor.value.copy(U.uHorizon.value).lerp(U.uZenith.value, 0.12);
  U.uFogDensity.value = FOG_K / drawDistance * 0.7; // f = 1-exp(-(d*k)^2) >= 0.98 at 0.9*drawDistance, so culling is invisible
  U.uNight.value = 1 - ss(-0.14, 0.03, sinE);
  U.uSunVis.value = ss(-0.1, 0.02, sinE);
}

export const GLSL_COMMON = /* glsl */ `
uniform vec3 uSunDir, uSunColor, uMoonDir, uMoonColor, uAmbSky, uAmbGround, uZenith, uHorizon, uFogColor;
uniform float uFogDensity, uNight, uTime, uSunVis;
uniform sampler2D uShadowMap; uniform mat4 uShadowMat; uniform vec3 uShadowP; uniform float uShadowOn;
float gSun = 1.0; // sun visibility for lightLambert; set with gSun = sunShadow(vW, n)
float sunShadow(vec3 w, vec3 n){
  if (uShadowOn < 0.5) return 1.0;
  vec4 p = uShadowMat * vec4(w + n * uShadowP.z * 1.5, 1.0);
  vec2 e = min(p.xy, 1.0 - p.xy);
  if (min(e.x, e.y) <= 0.0) return 1.0;
  float s = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
    s += step(p.z - uShadowP.y, texture2D(uShadowMap, p.xy + vec2(float(i), float(j)) * uShadowP.x).r);
  return mix(1.0, s / 9.0, smoothstep(0.0, 0.08, min(e.x, e.y))); // fade out at the map edge
}

vec3 skyColor(vec3 d){
  float up = clamp(d.y, -1.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(max(up, 0.0), 0.5));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunColor * (pow(sd, 6.0) * 0.12 + pow(sd, 64.0) * 0.35) * uSunVis;
  col = mix(col, uHorizon * 0.55, 1.0 - smoothstep(-0.25, 0.0, up));
  return col;
}
vec3 applyFog(vec3 col, float dist){
  float f = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  return mix(col, uFogColor, clamp(f, 0.0, 1.0));
}
vec3 lightLambert(vec3 n, vec3 albedo){
  float hs = n.y * 0.5 + 0.5;
  vec3 amb = mix(uAmbGround, uAmbSky, hs);
  vec3 l = amb + uSunColor * gSun * max(dot(n, uSunDir), 0.0) + uMoonColor * max(dot(n, uMoonDir), 0.0);
  return albedo * l;
}
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), f.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), f.x), f.y); }
`;
