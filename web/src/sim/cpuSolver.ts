// CPU reference solver. The GPU solver (gpuSolver.ts) implements the same equations pass for pass; this class is what the
// unit tests, the mass-conservation check and the GPU parity check run against.
//
// Scheme (documented in README "Flood scenario (demo)"):
//   per cell, four outflow volume fluxes (m3/s) toward E, W, N, S (virtual pipes, Mei et al. 2007 storage layout). For each
//   face the signed flux Q = out_ij - out_ji is advanced with the local-inertial update of de Almeida et al. (2012) and
//   semi-implicit Manning friction, then split back into one non-negative outflow (so both cells compute the same Q):
//     hf = max(H_i, H_j) - max(b_i, b_j)               flow depth over the face sill
//     Q' = (Q + dt g hf c (H_i - H_j)) / (1 + dt g n^2 (|Q|/dx) / hf^(7/3));   out_ij = max(Q', 0)
//     c  = min(psi_i, psi_j)                           building porosity: conveyance factor
//   outflow limiter: if sum(Q') dt > stored volume V_i = d_i psi_i dx^2, scale all four by V_i/(sum(Q') dt)  (depth stays >= 0)
//   depth: d1 = d + dt (in - out) / (psi dx^2);  d2 = d1 + rain dt / psi;  loss = min(d2, drain dt / psi);  d = d2 - loss
//   sea cells: fixed head H = max(tide, b), unlimited supply/sink; land cells on the map edge lose water over a weir (free outflow, nothing enters).
// Bookkeeping per land cell (ground-area-equivalent depths, m): W = psi d (stored), G = cumulative drain/infiltration loss,
//   B = cumulative net outflow to sea cells and over the map edge.  Exact identity: sum(W + G + B) = cumulative rain * nLand + initial water.
import { GRAV, HMIN, FLOOD_THRESHOLD_M, EDGE_C, DEEP_M, THETA } from "./params";
import type { SimGrid } from "./grid";

export interface SimStats {
  floodedCells: number; maxDepth: number; storedM: number; drainedM: number; seaNetM: number;
  peakFloodedCells: number; peakMaxDepth: number; nLand: number; deepCells: number;
}

const OFF: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // E, W, N, S
const OPP = [1, 0, 3, 2];
const OUT = new Float64Array(4);

export class CpuSolver {
  readonly w: number; readonly h: number; readonly dx: number;
  d: Float32Array; G: Float32Array; B: Float32Array; peak: Float32Array;
  private f: Float32Array[]; private f2: Float32Array[];
  tide = 0; time = 0; rainCumM = 0; steps = 0; initialM = 0;
  constructor(readonly grid: SimGrid, public manning = 0.04) {
    this.w = grid.w; this.h = grid.h; this.dx = grid.dx;
    const n = grid.w * grid.h;
    this.d = new Float32Array(n); this.G = new Float32Array(n); this.B = new Float32Array(n); this.peak = new Float32Array(n);
    this.f = [0, 1, 2, 3].map(() => new Float32Array(n)); this.f2 = [0, 1, 2, 3].map(() => new Float32Array(n));
  }

  reset() {
    for (const a of [this.d, this.G, this.B, this.peak, ...this.f, ...this.f2]) a.fill(0);
    this.time = 0; this.rainCumM = 0; this.steps = 0; this.initialM = 0;
  }

  /** Set an initial water depth (m) on a land cell, for tests. */
  setDepth(i: number, j: number, depth: number) { const k = j * this.w + i; this.initialM += (depth - this.d[k]) * this.grid.psi[k]; this.d[k] = depth; }

  private head(k: number): number {
    const b = this.grid.b[k];
    return this.grid.sea[k] ? Math.max(this.tide, b) : b + this.d[k];
  }

  /** One time step. rain and drain in m/s. */
  step(dt: number, rain: number, drain: number) {
    const { w, h, dx, grid } = this, A = dx * dx, b = grid.b, psi = grid.psi, sea = grid.sea;
    const f = this.f, f2 = this.f2, n2 = this.manning * this.manning;
    // pass 1: face fluxes
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i, isSea = sea[k] === 1, Hi = this.head(k);
      let sum = 0; const out = OUT; out.fill(0);
      for (let o = 0; o < 4; o++) {
        const ni = i + OFF[o][0], nj = j + OFF[o][1];
        if (ni < 0 || nj < 0 || ni >= w || nj >= h) {   // map edge: free outflow over a weir (land cells only)
          if (!isSea) { const q = EDGE_C * dx * psi[k] * Math.sqrt(GRAV) * Math.pow(this.d[k], 1.5); out[o] = q; sum += q; }
          continue;
        }
        const kn = nj * w + ni;
        if (isSea && sea[kn] === 1) continue;
        const Hj = this.head(kn), sill = Math.max(b[k], b[kn]), hf = Math.max(Hi, Hj) - sill;
        if (hf <= HMIN) continue;
        const c = Math.min(psi[k], psi[kn]);
        // signed old face flux toward the neighbour, theta-smoothed along the flow direction (Bates et al. 2010) against grid-scale noise
        const q0 = f[o][k] - f[OPP[o]][kn];
        const bi = i - OFF[o][0], bj = j - OFF[o][1], ai = ni + OFF[o][0], aj = nj + OFF[o][1];
        const qBack = bi >= 0 && bj >= 0 && bi < w && bj < h ? f[o][bj * w + bi] - f[OPP[o]][k] : q0;
        const qFwd = ai >= 0 && aj >= 0 && ai < w && aj < h ? f[o][kn] - f[OPP[o]][aj * w + ai] : q0;
        const fo = THETA * q0 + ((1 - THETA) * (qBack + qFwd)) / 2;
        const num = fo + dt * GRAV * hf * c * (Hi - Hj);
        const fr = 1 + (dt * GRAV * n2 * (Math.abs(fo) / dx)) / Math.pow(hf, 7 / 3);
        const q = Math.max(0, num / fr);
        out[o] = q; sum += q;
      }
      let K = 1;
      if (!isSea) { const V = this.d[k] * psi[k] * A; if (sum * dt > V) K = V / (sum * dt); }
      for (let o = 0; o < 4; o++) f2[o][k] = out[o] * K;
    }
    // pass 2: depth update + bookkeeping
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i;
      if (sea[k]) continue;
      let inflow = 0, outflow = 0, seaNet = 0;
      for (let o = 0; o < 4; o++) {
        const ni = i + OFF[o][0], nj = j + OFF[o][1];
        const own = f2[o][k]; outflow += own;
        if (ni < 0 || nj < 0 || ni >= w || nj >= h) { seaNet += own; continue; }   // map-edge outflow is booked with the sea exchange
        const kn = nj * w + ni, inn = f2[OPP[o]][kn];
        inflow += inn;
        if (sea[kn]) seaNet += own - inn;
      }
      const p = psi[k];
      const d1 = Math.max(0, this.d[k] + (dt * (inflow - outflow)) / (p * A));
      const d2 = d1 + (rain * dt) / p;
      const loss = Math.min(d2, (drain * dt) / p);
      const d3 = d2 - loss;
      this.d[k] = d3; this.G[k] += loss * p; this.B[k] += (seaNet * dt) / A;
      if (d3 > this.peak[k]) this.peak[k] = d3;
    }
    // swap flux buffers
    this.f = f2; this.f2 = f;
    this.time += dt; this.rainCumM += rain * dt; this.steps++;
  }

  stats(thr = FLOOD_THRESHOLD_M): SimStats {
    const { grid } = this, n = this.w * this.h;
    let fc = 0, mx = 0, W = 0, G = 0, B = 0, pf = 0, pm = 0, dc = 0;
    for (let k = 0; k < n; k++) {
      if (grid.sea[k]) continue;
      const d = this.d[k]; if (d > thr) fc++; if (d > DEEP_M) dc++; if (d > mx) mx = d;
      W += d * grid.psi[k]; G += this.G[k]; B += this.B[k];
      if (this.peak[k] > thr) pf++; if (this.peak[k] > pm) pm = this.peak[k];
    }
    return { floodedCells: fc, maxDepth: mx, storedM: W, drainedM: G, seaNetM: B, peakFloodedCells: pf, peakMaxDepth: pm, nLand: grid.nLand, deepCells: dc };
  }

  massBalance() { return massBalanceOf(this.stats(), this.rainCumM, this.initialM); }
}

/** Relative mass-balance residual: |stored + drained + net sea outflow - rain| / max(rain, stored, drained, |sea|). Shared by both solvers. */
export function massBalanceOf(s: SimStats, rainCumM: number, initialM: number): { residualM: number; relative: number; rainM: number } {
  const rain = rainCumM * s.nLand + initialM, lhs = s.storedM + s.drainedM + s.seaNetM;
  const scale = Math.max(rain, s.storedM, s.drainedM, Math.abs(s.seaNetM), 1e-12);
  return { residualM: lhs - rain, relative: Math.abs(lhs - rain) / scale, rainM: rain };
}
