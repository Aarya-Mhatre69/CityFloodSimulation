// Flood scenario controller (lazy-loaded from boot.ts). Owns the GPU solver, water mesh, rain streaks, audio, HUD and weather.
// This is a transparent scenario model, not a forecast and not FloodSense; see docs in README "Flood scenario (demo)".
import * as THREE from "three";
import { fetchBuildings, type CityManifest } from "../data/source";
import { decodeBuildings } from "../data/formats";
import type { QualitySettings, Tier } from "../quality";
import { CpuSolver, type SimStats } from "./cpuSolver";
import { GpuSolver, floatTargetsSupported } from "./gpuSolver";
import { applyBuildings, gridFromHeightfield, type SimGrid } from "./grid";
import type { Heightfield } from "../data/heightfield";
import { createHud, type Hud } from "./hud";
import { CLOUDBURST_TOTAL_MM, cflDt, DEFAULTS, FLOOD_THRESHOLD_M, MM_H, rainAt, type RainMode, type Scenario } from "./params";
import { createRain, type RainHandle } from "./rainFx";
import { RainAudio } from "./audio";
import { createWaterMesh, type WaterHandle } from "./waterMesh";
import { applyWeather } from "./weather";
import { scenarioToFloodResult, type FloodResult } from "../contract/floodresult";

export interface FloodDeps {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene;
  hf: Heightfield; manifest: CityManifest; tier: Tier; Q: QualitySettings;
  /** Camera focus point and a length scale (m) for the rain volume. */
  view: () => { focus: THREE.Vector3; size: number };
  /** Re-run the host's time-of-day update (which must then call FloodApi.applyWeather). */
  refreshEnv: () => void;
  seaPlane: () => THREE.Object3D | null;
  root: HTMLElement; btn: HTMLElement;
  autostart?: boolean; timeScale?: number;
}

/** Per-tier simulation settings. Grid factor is DEM-cells per sim cell (1 = 15.6 m). */
export const SIM_TIERS: Record<Tier, { factor: number; waterStride: number; maxSteps: number; rainCount: number }> = {
  lite:     { factor: 2, waterStride: 2, maxSteps: 6,  rainCount: 3000 },
  balanced: { factor: 1, waterStride: 2, maxSteps: 12, rainCount: 8000 },
  high:     { factor: 1, waterStride: 1, maxSteps: 20, rainCount: 16000 },
  ultra:    { factor: 1, waterStride: 1, maxSteps: 30, rainCount: 28000 },
};

export interface FloodApi {
  update(dtMs: number, now: number): void;
  applyWeather(): void;
  setTier(tier: Tier, Q: QualitySettings): void;
  setEnabled(on: boolean): Promise<void>;
  openPanel(): void;
  benchInfo(): Record<string, unknown>;
}

const f2 = (v: number, n = 1) => v.toFixed(n);

export function createFlood(deps: FloodDeps): FloodApi {
  const { renderer, scene } = deps;
  let tier = deps.tier;
  const scn: Scenario = { ...DEFAULTS };
  let enabled = false, playing = true, timeScale = deps.timeScale ?? 120, soundOn = false, rainFxOn = true;
  let ready = false, building: Promise<void> | null = null, failed = "";
  let grid: SimGrid | null = null, solver: GpuSolver | null = null, water: WaterHandle | null = null, rain: RainHandle | null = null;
  let nBuildings = 0, buildFootprintMs = 0;
  let simTime = 0, budget = 0, hCfl = 0.5, lagging = false, rainTime = 0;
  let weatherCur = 0, weatherApplied = 0;
  let statsMeta = { rainCumM: 0, initialM: 0 };
  let lastStats = 0, lastHud = 0, stats: SimStats | null = null, statsMs = 0, stepCpuMs = 0, stepsLastFrame = 0, lastDt = 0;
  let stepsTotal = 0;
  const audio = new RainAudio();
  const hud: Hud = createHud(deps.root, deps.btn, {
    onEnable: (on) => void api.setEnabled(on),
    onPlay: (p) => { playing = p; },
    onReset: () => resetSim(),
    onTimeScale: (x) => { timeScale = x; },
    onMode: (m: RainMode) => { scn.mode = m; resetSim(); },
    onRain: (v) => { scn.rainMmH = v; }, onDrain: (v) => { scn.drainMmH = v; },
    onTide: (v) => { scn.tideM = v; applyTide(); },
    onRainFx: (on) => { rainFxOn = on; },
    onSound: (on) => { soundOn = on; if (on) audio.start(); else audio.stop(); },
  }, timeScale);

  const applyTide = () => { if (solver) solver.tide = scn.tideM; const p = deps.seaPlane(); if (p) p.position.y = enabled ? scn.tideM : 0; };

  /** Water depth the CFL step is sized for: deepest water seen plus margin, and the raised tide. */
  const cflDepth = (maxDepth: number) => Math.max(maxDepth * 1.3 + 0.1, 0.4, scn.tideM > 0 ? scn.tideM + 0.2 : 0);
  /** One CFL-limited step (at most maxDt), the same in update() and fastForward(). */
  const stepOnce = (s: GpuSolver, maxDt: number) => {
    const dt = Math.min(cflDt(grid!.dx, hCfl), maxDt); s.step(dt, rainAt(scn, simTime) * MM_H, scn.drainMmH * MM_H); simTime += dt; return dt;
  };

  function resetSim() {
    solver?.reset(); if (solver) solver.tide = scn.tideM;
    simTime = 0; budget = 0; hCfl = 0.5 + Math.max(0, scn.tideM) + 0.2; stats = null; statsMeta = { rainCumM: 0, initialM: 0 }; lastStats = 0; stepsTotal = 0; rainTime = 0;
  }

  async function build() {
    hud.setStatus("Preparing flood grid...");
    if (!floatTargetsSupported(renderer)) { failed = "This browser/GPU cannot render to float textures (EXT_color_buffer_float), so the flood demo is unavailable."; hud.setStatus(failed, true); return; }
    teardown();
    const S = SIM_TIERS[tier];
    grid = gridFromHeightfield(deps.hf, S.factor);
    const m = deps.manifest, t0 = performance.now();
    const chunks: ReturnType<typeof decodeBuildings>[] = []; let next = 0, done = 0;
    const worker = async () => { while (next < m.chunks.length) { const r = m.chunks[next++]; try { chunks.push(decodeBuildings(await fetchBuildings(r))); } catch { /* chunk missing: that area is simulated without footprints */ } hud.setStatus(`Reading building footprints ${++done}/${m.chunks.length}`); } };
    await Promise.all(Array.from({ length: 6 }, worker));
    nBuildings = applyBuildings(grid, chunks); buildFootprintMs = performance.now() - t0;
    solver = new GpuSolver(renderer, grid, scn.manning);
    const lift = 0.04 + 0.25 * (deps.Q.terrainStepPx - 1);
    water = createWaterMesh(grid, solver.terrTex, S.waterStride, lift);
    rain = createRain(S.rainCount);
    scene.add(water.mesh, rain.mesh);
    water.mesh.visible = enabled; rain.mesh.visible = enabled && rainFxOn;
    resetSim(); applyTide();
    ready = true; hud.setStatus("");
  }
  function teardown() {
    ready = false;
    if (water) { water.mesh.removeFromParent(); water.dispose(); water = null; }
    if (rain) { rain.mesh.removeFromParent(); rain.dispose(); rain = null; }
    solver?.dispose(); solver = null;
  }

  const api: FloodApi = {
    async setEnabled(on) {
      enabled = on; hud.setEnabled(on);
      if (on) { hud.open(true); if (!ready && !failed) { building ??= build().catch((e) => { failed = String(e?.message ?? e); hud.setStatus(`Flood demo failed: ${failed}`, true); console.error(e); }); await building; building = null; } }
      if (water) water.mesh.visible = on && ready; if (rain) rain.mesh.visible = on && ready && rainFxOn;
      applyTide(); if (!on) audio.stop(); else if (soundOn) audio.start();
      deps.refreshEnv();
    },

    openPanel() { hud.open(true); },

    applyWeather() { weatherApplied = weatherCur; applyWeather(weatherCur); },

    setTier(t, Q) {
      if (t === tier && Q.terrainStepPx === deps.Q.terrainStepPx) return;
      const rebuild = SIM_TIERS[t].factor !== SIM_TIERS[tier].factor || SIM_TIERS[t].waterStride !== SIM_TIERS[tier].waterStride || SIM_TIERS[t].rainCount !== SIM_TIERS[tier].rainCount || Q.terrainStepPx !== deps.Q.terrainStepPx;
      tier = t; deps.Q = Q;
      if (ready && rebuild) { ready = false; building = build().catch((e) => { failed = String(e); hud.setStatus(`Flood demo failed: ${failed}`, true); }); void building.then(() => { building = null; if (water) water.mesh.visible = enabled; }); }
    },

    update(dtMs, now) {
      // weather eases toward the current rain intensity; env is refreshed only when it moved noticeably
      const rainNow = enabled && ready ? rainAt(scn, simTime) : 0;
      const wTarget = enabled && ready && (playing || rainNow > 0) ? Math.min(1, rainNow / 50) : 0;
      weatherCur += (wTarget - weatherCur) * (1 - Math.exp(-dtMs / 1500));
      if (Math.abs(weatherCur - weatherApplied) > 0.015 || (wTarget === 0 && weatherCur < 0.002 && weatherApplied !== 0)) { if (wTarget === 0 && weatherCur < 0.002) weatherCur = 0; deps.refreshEnv(); }
      if (!enabled || !ready || !solver || !water || !rain) { stepsLastFrame = 0; return; }

      { const p = deps.seaPlane(); if (p && p.position.y !== scn.tideM) p.position.y = scn.tideM; }   // also after a terrain rebuild
      const T0 = performance.now(); let n = 0;
      if (playing) {
        budget += (Math.min(dtMs, 100) / 1000) * timeScale; rainTime += Math.min(dtMs, 100) / 1000;
        const maxSteps = SIM_TIERS[tier].maxSteps;
        solver.manning = scn.manning;
        while (budget > 1e-6 && n < maxSteps) {
          const dt = stepOnce(solver, budget);
          budget -= dt; n++; lastDt = dt;
        }
        lagging = budget > 1e-6; if (lagging) budget = 0;
        stepsTotal += n;
      }
      stepsLastFrame = n; stepCpuMs = performance.now() - T0;

      if (now - lastStats > 500) {
        lastStats = now; const s0 = performance.now(); const r = solver.pollStats(); statsMs = performance.now() - s0;
        if (r) { stats = r.stats; statsMeta = { rainCumM: r.rainCumM, initialM: r.initialM };
          hCfl = cflDepth(stats.maxDepth); }
      }

      water.setTextures(solver.stateTexture, solver.fluxTexture);
      water.uniforms.uTide.value = scn.tideM;
      water.uniforms.uRain.value = Math.min(1, rainNow / 120) * 0.9;
      water.mesh.visible = true; rain.mesh.visible = rainFxOn;
      const v = deps.view(); rain.update(v.focus, v.size, Math.min(1, Math.pow(rainNow / 90, 0.7)), rainTime);
      if (soundOn) audio.setLevel(Math.min(1, rainNow / 100));

      if (now - lastHud > 250 && stats) {
        lastHud = now;
        const A = grid!.dx * grid!.dx, mb = solver.massBalance(stats, statsMeta.rainCumM, statsMeta.initialM);
        const rainMm = solver.rainCumM * 1000;
        const h = Math.floor(simTime / 3600), mi = Math.floor((simTime % 3600) / 60);
        hud.setReadouts({
          simTime: `${h} h ${String(mi).padStart(2, "0")} min${playing ? "" : " (paused)"}`,
          rainNow: `${f2(rainNow, 0)} mm/h`, rainTotal: scn.mode === "cloudburst" ? `${f2(rainMm, 0)} of ${f2(CLOUDBURST_TOTAL_MM, 0)}` : f2(rainMm, 0),
          area: `${f2((stats.floodedCells * A) / 1e6, 2)} km2`,
          deep: `${f2((stats.deepCells * A) / 1e6, 2)} km2`,
          maxDepth: `${f2(stats.maxDepth, 2)} m`,
          peak: `${f2((stats.peakFloodedCells * A) / 1e6, 2)} km2, ${f2(stats.peakMaxDepth, 2)} m`,
          mass: `${(mb.relative * 100).toExponential(1)} %`,
          sim: `${grid!.w}x${grid!.h} cells @ ${f2(grid!.dx, 1)} m, dt ${f2(lastDt, 2)} s${lagging ? ", LAGGING" : ""}`,
        });
      }
    },

    benchInfo() {
      const s = stats ?? solver?.readStats();
      return {
        enabled, ready, tier, grid: grid ? { w: grid.w, h: grid.h, dx: grid.dx, cells: grid.w * grid.h, landCells: grid.nLand, seaCells: grid.w * grid.h - grid.nLand } : null,
        waterStride: SIM_TIERS[tier].waterStride, waterTriangles: water?.triangles ?? 0, rainSegments: SIM_TIERS[tier].rainCount,
        buildingsRasterised: nBuildings, footprintRasterMs: Math.round(buildFootprintMs), timeScale, simTimeS: simTime, stepsTotal, stepsLastFrame,
        submitMsLastFrame: stepCpuMs, statsReadbackMs: statsMs, lagging, stats: s ?? null, scenario: { ...scn },
        floodedKm2: s && grid ? (s.floodedCells * grid.dx * grid.dx) / 1e6 : null,
      };
    },

  };

  // dev/test handle used by scripts: window.__flood
  (window as any).__flood = {
    api, deps,
    get solver() { return solver; }, get grid() { return grid; }, get scenario() { return scn; },
    setPlaying(p: boolean) { playing = p; hud.setPlaying(p); }, setTimeScale(x: number) { timeScale = x; },
    reset: resetSim, simTime: () => simTime,
    /** Advance the sim by `seconds` of simulated time right now (for tests and screenshots), same step logic as update(). */
    fastForward(seconds: number) {
      if (!solver || !grid) return; const end = simTime + seconds;
      while (simTime < end - 1e-6) {
        stepOnce(solver, end - simTime); stepsTotal++;
        if (stepsTotal % 100 === 0) hCfl = cflDepth(solver.readStats().maxDepth);
      }
    },
    CpuSolver, FLOOD_THRESHOLD_M,
    /** Current water depth as a FloodResult v1 (kind "scenario"); null before the sim is ready. Reads the full field (slow). */
    exportResult(): FloodResult | null {
      if (!solver || !grid) return null;
      const s = solver.readStats(), mb = solver.massBalance(s); // solver-side totals: statsMeta lags behind fastForward()
      const hours = Math.max(1, Math.ceil(simTime / 3600));
      const rain = Array.from({ length: hours }, (_, i) => +rainAt(scn, Math.min(simTime, i * 3600 + 1800)).toFixed(2));
      return scenarioToFloodResult({ city: deps.manifest.id, originLonLat: deps.manifest.origin, grid, depth: solver.readDepth(), simTimeS: simTime,
        rainMmHr: rain, rainDtMin: 60, rainSource: scn.mode === "cloudburst" ? "scripted" : "manual", thresholdM: FLOOD_THRESHOLD_M,
        massBalanceErrPct: +(mb.relative * 100).toFixed(4) });
    },
    selfTest: async (opts?: any) => (await import("./selftest")).runSelfTest({ renderer, grid: () => grid!, solver: () => solver!, scn, resetSim, setPlaying: (p: boolean) => { playing = p; } }, opts),
  };

  if (deps.autostart) void api.setEnabled(true);
  return api;
}
