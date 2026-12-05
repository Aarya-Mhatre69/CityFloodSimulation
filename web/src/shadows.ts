// Sun shadows for the custom shaders (High and Ultra tiers only).
// One orthographic depth pass from the sun around the view focus; terrain and buildings sample it via
// sunShadow() in GLSL_COMMON. Objects opt in as casters with `layers.enable(SHADOW_LAYER)`.
import * as THREE from "three";
import { U } from "./env";

export const SHADOW_LAYER = 1;
const DEPTH_RANGE = 12000; // m, near..far of the sun camera

export class SunShadow {
  private rt: THREE.WebGLRenderTarget;
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, DEPTH_RANGE);
  private mat = new THREE.MeshBasicMaterial({ colorWrite: false });
  private right = new THREE.Vector3(); private up = new THREE.Vector3(); private f = new THREE.Vector3();
  private static bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

  constructor(readonly size: number) {
    this.rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
    this.rt.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    this.cam.layers.set(SHADOW_LAYER);
    U.uShadowMap.value = this.rt.depthTexture;
  }

  /** Render the depth map covering a square of 2*half metres around focus. */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, focus: THREE.Vector3, half: number) {
    const sun = U.uSunDir.value;
    if (sun.y < 0.04) { U.uShadowOn.value = 0; return; } // sun at/below horizon: shadows off (light is near zero anyway)
    const c = this.cam;
    c.left = -half; c.right = half; c.top = half; c.bottom = -half; c.updateProjectionMatrix();
    // snap the focus to whole texels in the sun's view plane so edges do not shimmer while panning
    c.position.copy(sun).multiplyScalar(DEPTH_RANGE / 2); c.lookAt(0, 0, 0); c.updateMatrixWorld();
    this.right.setFromMatrixColumn(c.matrixWorld, 0); this.up.setFromMatrixColumn(c.matrixWorld, 1);
    const texel = (2 * half) / this.size, f = this.f.copy(focus);
    const snap = (axis: THREE.Vector3) => { const d = f.dot(axis); f.addScaledVector(axis, Math.round(d / texel) * texel - d); };
    snap(this.right); snap(this.up);
    c.position.copy(f).addScaledVector(sun, DEPTH_RANGE / 2); c.updateMatrixWorld(); c.matrixWorldInverse.copy(c.matrixWorld).invert();

    const prevOverride = scene.overrideMaterial, prevTarget = renderer.getRenderTarget();
    scene.overrideMaterial = this.mat;
    renderer.setRenderTarget(this.rt); renderer.clear(false, true, false); renderer.render(scene, c);
    renderer.setRenderTarget(prevTarget); scene.overrideMaterial = prevOverride;

    U.uShadowMat.value.multiplyMatrices(SunShadow.bias, c.projectionMatrix).multiply(c.matrixWorldInverse);
    U.uShadowP.value.set(1 / this.size, 0.8 / DEPTH_RANGE, texel);
    U.uShadowOn.value = 1;
  }

  dispose() { this.rt.dispose(); this.mat.dispose(); U.uShadowOn.value = 0; U.uShadowMap.value = null; }
}
