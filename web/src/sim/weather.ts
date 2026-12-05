// Weather modulation of the shared time-of-day uniforms (env.ts): overcast sky, dimmer sun, denser fog while it rains.
// Call after every setHour(), because setHour recomputes all of these from scratch. uNight is untouched, so building
// window lights are unaffected by the weather.
import * as THREE from "three";
import { U } from "../env";

const tmp = new THREE.Color();
const lum = (c: THREE.Color) => c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
function overcast(c: THREE.Color, w: number, gray: number, scale: number) {
  const l = lum(c) * gray; tmp.setRGB(l, l * 1.03, l * 1.1); c.lerp(tmp, w).multiplyScalar(1 - (1 - scale) * w);
}

/** w in [0, 1]: 0 = clear, 1 = heavy rain. */
export function applyWeather(w: number) {
  if (w <= 0.001) return;
  overcast(U.uZenith.value, 0.7 * w, 0.9, 0.7);
  overcast(U.uHorizon.value, 0.7 * w, 0.95, 0.78);
  overcast(U.uAmbSky.value, 0.5 * w, 1.0, 0.85);
  U.uSunColor.value.multiplyScalar(1 - 0.72 * w);
  U.uMoonColor.value.multiplyScalar(1 - 0.35 * w);
  U.uSunVis.value *= 1 - 0.85 * w;
  U.uFogColor.value.copy(U.uHorizon.value).lerp(U.uZenith.value, 0.12);
  U.uFogDensity.value *= 1 + 0.5 * w;
}
