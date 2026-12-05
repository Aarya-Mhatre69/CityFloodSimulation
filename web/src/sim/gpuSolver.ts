// WebGL2 GPU solver: the same equations as cpuSolver.ts, as two full-screen passes per step on RGBA32F ping-pong targets.
//   flux pass : reads state (depth), previous fluxes, terrain  -> new outflow fluxes (E, W, N, S)
//   depth pass: reads state, new fluxes, terrain               -> new state (depth d, drained G, sea exchange B, peak depth)
// Statistics (flooded area, max depth, mass balance) come from two 8x8 block-reduction passes and a small readback.
import * as THREE from "three";
import { DEEP_M, EDGE_C, FLOOD_THRESHOLD_M, GRAV, HMIN, THETA } from "./params";
import type { SimGrid } from "./grid";
import { massBalanceOf, type SimStats } from "./cpuSolver";

const COMMON = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D tState, tFlux, tTerr;
uniform ivec2 uSize;
uniform float uDt, uDx, uTide;
bool inb(ivec2 p){ return p.x >= 0 && p.y >= 0 && p.x < uSize.x && p.y < uSize.y; }
`;
const VERT = "void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }";

// Copies a depth field into the state (depth, drained 0, sea 0, peak = depth); used to show a loaded FloodResult.
const LOAD_FRAG = /* glsl */ `
${COMMON}
uniform sampler2D tSrc;
void main(){ ivec2 p = ivec2(gl_FragCoord.xy); float d = texelFetch(tTerr, p, 0).z > 0.5 ? 0.0 : max(texelFetch(tSrc, p, 0).x, 0.0); gl_FragColor = vec4(d, 0.0, 0.0, d); }`;

const FLUX_FRAG = /* glsl */ `
${COMMON}
uniform float uN2;
const float EDGE_C = ${EDGE_C.toFixed(2)}; const float GRAV = ${GRAV.toFixed(2)}; const float HMIN = ${HMIN.toExponential(1)}; const float THETA = ${THETA.toFixed(2)};
float faceQ(ivec2 c, ivec2 dir, int o, int opp){ return texelFetch(tFlux, c, 0)[o] - texelFetch(tFlux, c + dir, 0)[opp]; }
float faceOut(ivec2 p, int o, int opp, ivec2 dir, float b, float psi, float Hi, bool sea){
  ivec2 q = p + dir;
  if (!inb(q)) return sea ? 0.0 : EDGE_C * uDx * psi * sqrt(GRAV) * pow(max(Hi - b, 0.0), 1.5);   // map edge: free outflow weir
  vec4 Tn = texelFetch(tTerr, q, 0);
  bool seaN = Tn.z > 0.5;
  if (sea && seaN) return 0.0;
  float Hj = Tn.x + (seaN ? max(uTide - Tn.x, 0.0) : texelFetch(tState, q, 0).x);
  float hf = max(Hi, Hj) - max(b, Tn.x);
  if (hf <= HMIN) return 0.0;
  float c = min(psi, Tn.y);
  float q0 = faceQ(p, dir, o, opp);
  float qb = inb(p - dir) ? faceQ(p - dir, dir, o, opp) : q0;
  float qf = inb(q + dir) ? faceQ(q, dir, o, opp) : q0;
  float fo = THETA * q0 + (1.0 - THETA) * 0.5 * (qb + qf);
  float num = fo + uDt * GRAV * hf * c * (Hi - Hj);
  float fr = 1.0 + uDt * GRAV * uN2 * (abs(fo) / uDx) / pow(hf, 7.0 / 3.0);
  return max(0.0, num / fr);
}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 T = texelFetch(tTerr, p, 0);
  bool sea = T.z > 0.5;
  float d = sea ? max(uTide - T.x, 0.0) : texelFetch(tState, p, 0).x;
  float Hi = T.x + d;
  vec4 o = vec4(
    faceOut(p, 0, 1, ivec2( 1, 0), T.x, T.y, Hi, sea),
    faceOut(p, 1, 0, ivec2(-1, 0), T.x, T.y, Hi, sea),
    faceOut(p, 2, 3, ivec2( 0, 1), T.x, T.y, Hi, sea),
    faceOut(p, 3, 2, ivec2( 0,-1), T.x, T.y, Hi, sea));
  float sum = o.x + o.y + o.z + o.w, K = 1.0;
  if (!sea) { float V = d * T.y * uDx * uDx; if (sum * uDt > V) K = V / (sum * uDt); }
  gl_FragColor = o * K;
}`;

const DEPTH_FRAG = /* glsl */ `
${COMMON}
uniform float uRain, uDrain;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 T = texelFetch(tTerr, p, 0);
  if (T.z > 0.5) { gl_FragColor = vec4(0.0); return; }
  vec4 S = texelFetch(tState, p, 0), F = texelFetch(tFlux, p, 0);
  float A = uDx * uDx, inflow = 0.0, seaNet = 0.0;
  ivec2 pe = p + ivec2(1, 0), pw = p + ivec2(-1, 0), pn = p + ivec2(0, 1), ps = p + ivec2(0, -1);
  if (inb(pe)) { float i = texelFetch(tFlux, pe, 0).y; inflow += i; if (texelFetch(tTerr, pe, 0).z > 0.5) seaNet += F.x - i; } else seaNet += F.x;
  if (inb(pw)) { float i = texelFetch(tFlux, pw, 0).x; inflow += i; if (texelFetch(tTerr, pw, 0).z > 0.5) seaNet += F.y - i; } else seaNet += F.y;
  if (inb(pn)) { float i = texelFetch(tFlux, pn, 0).w; inflow += i; if (texelFetch(tTerr, pn, 0).z > 0.5) seaNet += F.z - i; } else seaNet += F.z;
  if (inb(ps)) { float i = texelFetch(tFlux, ps, 0).z; inflow += i; if (texelFetch(tTerr, ps, 0).z > 0.5) seaNet += F.w - i; } else seaNet += F.w;
  float outflow = F.x + F.y + F.z + F.w, psi = T.y;
  float d1 = max(0.0, S.x + uDt * (inflow - outflow) / (psi * A));
  float d2 = d1 + uRain * uDt / psi;
  float loss = min(d2, uDrain * uDt / psi);
  float d3 = d2 - loss;
  gl_FragColor = vec4(d3, S.y + loss * psi, S.z + seaNet * uDt / A, max(S.w, d3));
}`;

const STATS_FRAG = /* glsl */ `
${COMMON}
uniform float uThr; uniform int uMode;
void main(){
  ivec2 b0 = ivec2(gl_FragCoord.xy) * 8; vec4 acc = vec4(0.0);
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
    ivec2 c = b0 + ivec2(x, y);
    if (!inb(c)) continue;
    vec4 T = texelFetch(tTerr, c, 0);
    if (T.z > 0.5) continue;
    vec4 S = texelFetch(tState, c, 0);
    if (uMode == 0) { acc.x += S.x > uThr ? 1.0 : 0.0; acc.y = max(acc.y, S.x); acc.z += S.x * T.y; acc.w += S.x > ${DEEP_M.toFixed(2)} ? 1.0 : 0.0; }
    else { acc.x += S.y; acc.y += S.z; acc.z += S.w > uThr ? 1.0 : 0.0; acc.w = max(acc.w, S.w); }
  }
  gl_FragColor = acc;
}`;

const mkRT = (w: number, h: number) => new THREE.WebGLRenderTarget(w, h, {
  type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  depthBuffer: false, stencilBuffer: false, generateMipmaps: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
});

export function floatTargetsSupported(renderer: THREE.WebGLRenderer): boolean {
  return renderer.capabilities.isWebGL2 && renderer.extensions.has("EXT_color_buffer_float");
}

export class GpuSolver {
  readonly w: number; readonly h: number; readonly dx: number;
  readonly terrTex: THREE.DataTexture;
  private state: THREE.WebGLRenderTarget[]; private flux: THREE.WebGLRenderTarget[]; private cur = 0;
  private statsRT: THREE.WebGLRenderTarget[]; private sw: number; private sh: number;
  private pending: { set: number; rainCumM: number; initialM: number } | null = null; private nextSet = 0;
  private scene = new THREE.Scene(); private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); private quad: THREE.Mesh;
  private fluxMat: THREE.ShaderMaterial; private depthMat: THREE.ShaderMaterial; private statsMat: THREE.ShaderMaterial;
  private buf0: Float32Array; private buf1: Float32Array;
  tide = 0; rainCumM = 0; initialM = 0;

  constructor(private renderer: THREE.WebGLRenderer, readonly grid: SimGrid, public manning = 0.04) {
    this.w = grid.w; this.h = grid.h; this.dx = grid.dx;
    const n = this.w * this.h, t = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) { t[k * 4] = grid.b[k]; t[k * 4 + 1] = grid.psi[k]; t[k * 4 + 2] = grid.sea[k]; t[k * 4 + 3] = grid.coverage[k]; }
    this.terrTex = new THREE.DataTexture(t, this.w, this.h, THREE.RGBAFormat, THREE.FloatType);
    this.terrTex.minFilter = this.terrTex.magFilter = THREE.NearestFilter; this.terrTex.needsUpdate = true;
    this.state = [mkRT(this.w, this.h), mkRT(this.w, this.h)]; this.flux = [mkRT(this.w, this.h), mkRT(this.w, this.h)];
    this.sw = Math.ceil(this.w / 8); this.sh = Math.ceil(this.h / 8);
    this.statsRT = [0, 1, 2, 3].map(() => mkRT(this.sw, this.sh));
    this.buf0 = new Float32Array(this.sw * this.sh * 4); this.buf1 = new Float32Array(this.sw * this.sh * 4);
    const u = () => ({ tState: { value: null }, tFlux: { value: null }, tTerr: { value: this.terrTex }, uSize: { value: new THREE.Vector2(this.w, this.h) }, uDt: { value: 1 }, uDx: { value: this.dx }, uTide: { value: 0 } });
    const mk = (frag: string, extra: Record<string, any>) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms: { ...u(), ...extra }, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.fluxMat = mk(FLUX_FRAG, { uN2: { value: manning * manning } });
    this.depthMat = mk(DEPTH_FRAG, { uRain: { value: 0 }, uDrain: { value: 0 } });
    this.statsMat = mk(STATS_FRAG, { uThr: { value: FLOOD_THRESHOLD_M }, uMode: { value: 0 } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fluxMat); this.quad.frustumCulled = false; this.scene.add(this.quad);
    this.reset();
  }

  get stateTexture() { return this.state[this.cur].texture; }
  get fluxTexture() { return this.flux[this.cur].texture; }

  /** Run one full-screen pass into `rt` with material `mat`; render state (target, clear, autoClear) is restored. */
  private pass(mat: THREE.ShaderMaterial, rt: THREE.WebGLRenderTarget) {
    this.quad.material = mat; this.renderer.setRenderTarget(rt); this.renderer.render(this.scene, this.cam);
  }
  private withState<T>(fn: () => T): T {
    const r = this.renderer, prev = r.getRenderTarget(), ac = r.autoClear; r.autoClear = false;
    try { return fn(); } finally { r.setRenderTarget(prev); r.autoClear = ac; }
  }

  reset() {
    this.withState(() => {
      const r = this.renderer, cc = new THREE.Color(), ca = r.getClearAlpha(); r.getClearColor(cc); r.setClearColor(0x000000, 0);
      for (const rt of [...this.state, ...this.flux]) { r.setRenderTarget(rt); r.clear(true, false, false); }
      r.setClearColor(cc, ca);
    });
    this.cur = 0; this.rainCumM = 0; this.initialM = 0; this.pending = null;
  }

  /** Replace the water with `depth` (w*h, metres; sea cells ignored). Resets counters; initialM keeps the mass check honest. */
  loadDepth(depth: Float32Array) {
    if (depth.length !== this.w * this.h) throw new Error(`loadDepth: expected ${this.w * this.h} values, got ${depth.length}`);
    this.reset();
    const n = this.w * this.h, rgba = new Float32Array(n * 4); let init = 0;
    for (let k = 0; k < n; k++) { const d = this.grid.sea[k] ? 0 : Math.max(0, depth[k] || 0); rgba[k * 4] = d; init += d * this.grid.psi[k]; }
    const src = new THREE.DataTexture(rgba, this.w, this.h, THREE.RGBAFormat, THREE.FloatType);
    src.minFilter = src.magFilter = THREE.NearestFilter; src.needsUpdate = true;
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: LOAD_FRAG, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tSrc: { value: src }, tTerr: { value: this.terrTex }, tState: { value: null }, tFlux: { value: null }, uSize: { value: new THREE.Vector2(this.w, this.h) }, uDt: { value: 0 }, uDx: { value: this.dx }, uTide: { value: 0 } } });
    this.withState(() => this.pass(mat, this.state[this.cur]));
    mat.dispose(); src.dispose();
    this.initialM = init;
  }

  /** One time step. rain and drain in m/s; dt in s. Order and arithmetic mirror CpuSolver.step. */
  step(dt: number, rain: number, drain: number) {
    const nxt = 1 - this.cur;
    for (const m of [this.fluxMat, this.depthMat]) { m.uniforms.uDt.value = dt; m.uniforms.uTide.value = this.tide; }
    this.fluxMat.uniforms.uN2.value = this.manning * this.manning;
    this.depthMat.uniforms.uRain.value = rain; this.depthMat.uniforms.uDrain.value = drain;
    this.withState(() => {
      this.fluxMat.uniforms.tState.value = this.state[this.cur].texture; this.fluxMat.uniforms.tFlux.value = this.flux[this.cur].texture;
      this.pass(this.fluxMat, this.flux[nxt]);
      this.depthMat.uniforms.tState.value = this.state[this.cur].texture; this.depthMat.uniforms.tFlux.value = this.flux[nxt].texture;
      this.pass(this.depthMat, this.state[nxt]);
    });
    this.cur = nxt; this.rainCumM += rain * dt;
  }

  private submitStats(set: number) {
    this.withState(() => {
      this.statsMat.uniforms.tState.value = this.state[this.cur].texture;
      this.statsMat.uniforms.uMode.value = 0; this.pass(this.statsMat, this.statsRT[set * 2]);
      this.statsMat.uniforms.uMode.value = 1; this.pass(this.statsMat, this.statsRT[set * 2 + 1]);
    });
  }
  private collectStats(set: number): SimStats {
    this.withState(() => {
      this.renderer.readRenderTargetPixels(this.statsRT[set * 2], 0, 0, this.sw, this.sh, this.buf0);
      this.renderer.readRenderTargetPixels(this.statsRT[set * 2 + 1], 0, 0, this.sw, this.sh, this.buf1);
    });
    let fc = 0, mx = 0, W = 0, nl = 0, G = 0, B = 0, pf = 0, pm = 0;
    for (let k = 0; k < this.sw * this.sh; k++) {
      const a = this.buf0, b = this.buf1, o = k * 4;
      fc += a[o]; if (a[o + 1] > mx) mx = a[o + 1]; W += a[o + 2]; nl += a[o + 3];
      G += b[o]; B += b[o + 1]; pf += b[o + 2]; if (b[o + 3] > pm) pm = b[o + 3];
    }
    return { floodedCells: fc, maxDepth: mx, storedM: W, drainedM: G, seaNetM: B, peakFloodedCells: pf, peakMaxDepth: pm, nLand: this.grid.nLand, deepCells: nl };
  }

  /** Block-reduce on the GPU (8x8 blocks), read ~(w/8 x h/8) texels twice, finish on the CPU. Synchronous: flushes the GPU queue. */
  readStats(): SimStats { this.submitStats(0); return this.collectStats(0); }

  /** Non-stalling variant for the live HUD: reads the reduction submitted by the previous call (so the GPU has long finished it),
   *  then submits a new one. Returns null on the first call. The result describes the state at the previous call; rainCumM is
   *  the cumulative rain at that moment, so mass balance stays consistent. */
  pollStats(): { stats: SimStats; rainCumM: number; initialM: number } | null {
    let res: { stats: SimStats; rainCumM: number; initialM: number } | null = null;
    if (this.pending) res = { stats: this.collectStats(this.pending.set), rainCumM: this.pending.rainCumM, initialM: this.pending.initialM };
    this.nextSet = 1 - this.nextSet; const set = this.nextSet;
    this.submitStats(set); this.pending = { set, rainCumM: this.rainCumM, initialM: this.initialM };
    return res;
  }

  massBalance(s = this.readStats(), rainCumM = this.rainCumM, initialM = this.initialM) { return massBalanceOf(s, rainCumM, initialM); }

  /** Full depth field read-back (for parity tests only; large). */
  readDepth(): Float32Array {
    const out = new Float32Array(this.w * this.h * 4);
    this.withState(() => this.renderer.readRenderTargetPixels(this.state[this.cur], 0, 0, this.w, this.h, out));
    const d = new Float32Array(this.w * this.h); for (let k = 0; k < d.length; k++) d[k] = out[k * 4];
    return d;
  }

  dispose() { for (const rt of [...this.state, ...this.flux, ...this.statsRT]) rt.dispose(); this.terrTex.dispose(); for (const m of [this.fluxMat, this.depthMat, this.statsMat]) m.dispose(); this.quad.geometry.dispose(); }
}
