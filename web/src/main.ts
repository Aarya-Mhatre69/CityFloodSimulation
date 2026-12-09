import * as THREE from "three";
import "./style.css";
import { cityIdFromUrl, loadManifest, type CityManifest } from "./data/source";
import { loadHeightfield, sampleHF, lonLatToLocal, type Heightfield } from "./data/heightfield";
import { PRESETS, setHour, U } from "./env";
import { createSky } from "./sky";
import { SunShadow } from "./shadows";
import { buildTerrain, type TerrainHandle } from "./terrain";
import { BuildingManager } from "./buildings";
import { CameraRig } from "./camera";
import { SETTINGS, SOFTWARE_RE, TIERS, autoPrefFresh, fitPixelRatio, gpuString, loadPref, probeGpu, savePref, stepDown, type Tier } from "./quality";
import { Bench, FrameStats, downloadJson } from "./stats";
import { Loading, renderAbout, $ } from "./ui";
import { setupFlood, type FloodBoot } from "./sim/boot"; // FLOOD-SCENARIO HOOK (scenario demo, see src/sim/)

const qs = new URLSearchParams(location.search);
const benchMode = qs.get("bench") === "1";
const stageMs: Record<string, number> = {};
const tBoot = performance.now();

async function main() {
  const loading = new Loading([
    ["manifest", "City manifest"], ["tiles", "Terrain tiles"], ["mesh", "Terrain and water mesh"], ["chunks", "Building chunks"], ["frame", "Shaders and first frame"],
  ], [0.05, 0.25, 0.1, 0.5, 0.1]);
  const stage = async <T>(id: string, fn: () => Promise<T> | T): Promise<T> => {
    loading.start(id); const t = performance.now(); const r = await fn(); stageMs[id] = Math.round(performance.now() - t); loading.finish(id, `${stageMs[id]} ms`); return r;
  };
  trackLayout();
  let flood: FloodBoot | undefined; // FLOOD-SCENARIO HOOK: set after the UI is wired
  try {
    if (!webgl2Available()) { loading.error("WebGL 2 is not available in this browser, or the GPU is blocked. Enable hardware acceleration, update your browser or graphics driver, or try another browser.", false); return; }
    const m = await stage("manifest", () => loadManifest(cityIdFromUrl()));
    document.title = `${m.name} | CityTwin`;
    $("cityName").textContent = m.name; $("loadCity").textContent = m.name;
    setupAttribution(m);
    setupLegend(m);
    setupEstBadge(m);

    // ---- quality tier: ?q= > explicit user pref > stored auto result > GPU probe ----
    let pref = loadPref(); let probeMs: number | null = null; let probeRenderer = "";
    const qParam = qs.get("q") as Tier | null;
    let tier: Tier; let auto: boolean;
    if (qParam && TIERS.includes(qParam)) { tier = qParam; auto = false; }
    else if (pref && !pref.auto) { tier = pref.tier; auto = false; }
    else if (pref && pref.auto && autoPrefFresh(pref, gpuString(probeGl()))) { tier = pref.tier; auto = true; }
    else {
      const tmp = new THREE.WebGLRenderer({ canvas: document.createElement("canvas"), powerPreference: "high-performance" });
      tmp.setSize(16, 16, false); const pr = probeGpu(tmp); tmp.dispose(); tmp.forceContextLoss();
      tier = pr.tier; auto = true; probeMs = pr.ms; probeRenderer = pr.renderer; savePref({ tier, auto: true, ts: Date.now(), renderer: pr.renderer });
    }
    let Q = SETTINGS[tier];

    const canvas = $("gl") as HTMLCanvasElement;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); loading.error("The graphics context was lost (GPU reset or out of memory).", true); });
    canvas.addEventListener("webglcontextrestored", () => location.reload()); // resources are not rebuilt in place: reload is the honest recovery
    renderer.info.autoReset = false;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    const rendererName = gpuString(renderer.getContext());
    if (SOFTWARE_RE.test(rendererName)) showSoftwareNotice();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 3, 60000);
    // MSAA tiers (High/Ultra) render into a 4x multisampled HDR target, then tone-map to the canvas; no context re-creation needed.
    let msaaRT: THREE.WebGLRenderTarget | null = null;
    const blitScene = new THREE.Scene(), blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const blitMat = new THREE.ShaderMaterial({ uniforms: { tMap: { value: null } }, depthTest: false, depthWrite: false,
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `uniform sampler2D tMap; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tMap, vUv);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}` });
    blitScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blitMat));
    const gl2 = renderer.getContext() as WebGL2RenderingContext;
    // MSAA needs a renderable float target and >= 4 samples; otherwise fall back to the non-MSAA path (no black frame).
    const msaaOk = (() => { try { return (!!gl2.getExtension("EXT_color_buffer_float") || !!gl2.getExtension("EXT_color_buffer_half_float")) && (gl2.getParameter(gl2.MAX_SAMPLES) as number) >= 4; } catch { return false; } })();
    const useMsaa = () => Q.antialias && msaaOk;
    const syncRT = () => {
      if (!useMsaa()) { msaaRT?.dispose(); msaaRT = null; return; }
      const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
      if (!msaaRT) msaaRT = new THREE.WebGLRenderTarget(sz.x, sz.y, { samples: 4, type: THREE.HalfFloatType, depthBuffer: true });
      else msaaRT.setSize(sz.x, sz.y);
      blitMat.uniforms.tMap.value = msaaRT.texture;
    };
    let lastW = 0, lastH = 0, lastPR = 0;
    const applySize = (force = false) => {
      const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
      if (w < 2 || h < 2) return;                       // minimised / hidden: keep the last good size, never aspect = NaN
      const pr = fitPixelRatio(devicePixelRatio, Q.pixelRatioCap, Q.maxPixels, w, h);
      if (!force && w === lastW && h === lastH && pr === lastPR) return;
      lastW = w; lastH = h; lastPR = pr;
      renderer.setPixelRatio(pr); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); syncRT();
    };
    let sizeRaf = 0; const scheduleSize = () => { if (!sizeRaf) sizeRaf = requestAnimationFrame(() => { sizeRaf = 0; applySize(); }); };
    applySize(true);
    new ResizeObserver(scheduleSize).observe(canvas); addEventListener("resize", scheduleSize);
    const watchDpr = () => { try { const mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`); mq.addEventListener("change", () => { scheduleSize(); watchDpr(); }, { once: true }); } catch { /* old browsers */ } };
    watchDpr();

    const hf: Heightfield = await stage("tiles", () => loadHeightfield(m, (d, t) => loading.progress("tiles", d / t, `${d}/${t}`)));
    let terrain: TerrainHandle = await stage("mesh", () => buildTerrain(hf, Q.terrainStepPx, Q.waterLevel));
    const sky = createSky();
    scene.add(sky, terrain.group);
    setHour(17.6, Q.drawDistance);

    const ground = (e: number, n: number) => Math.max(sampleHF(hf, e, n), 0);
    const rig = new CameraRig(camera, canvas, ground);
    const ex = terrain.extent; rig.bounds = { minE: ex.minE + 300, maxE: ex.maxE - 300, minN: ex.minN + 300, maxN: ex.maxN - 300 };
    const [cE, cN] = lonLatToLocal(m, (m.bbox[0] + m.bbox[2]) / 2, (m.bbox[1] + m.bbox[3]) / 2);
    const home = new THREE.Vector3(cE, ground(cE, cN), -cN);
    rig.setOrbit(home, benchMode ? 1800 : 2200, 20, 35, true);

    const bm = new BuildingManager(m, Q, Q.windows);
    scene.add(bm.group);
    await stage("chunks", () => new Promise<void>((resolve, reject) => {
      const t0 = performance.now();
      const tick = () => {
        rig.update(0.016);
        const outstanding = bm.update(camera.position);
        loading.progress("chunks", bm.total ? Math.min(1, bm.loaded / Math.max(1, bm.loaded + outstanding)) : 1, `${bm.loaded} loaded, ${(bm.bytes / 1024).toFixed(0)} KB`);
        if (outstanding === 0 && bm.loaded > 0) return resolve();
        if (bm.loaded === 0 && outstanding === 0 && bm.failedNow > 0 && performance.now() - t0 > 2000) return reject(new Error(`No building chunk could be loaded (${bm.failedNow} failed). Check the network and retry.`));
        if (bm.loaded === 0 && outstanding === 0 && bm.total === 0 && performance.now() - t0 > 5000) return resolve();
        setTimeout(tick, 60);
      }; tick();
    }));

    // ---- UI wiring ----
    const stats = new FrameStats();
    const statsEl = $("stats"), statsText = $("statsText");
    const optStats = $("optStats") as HTMLInputElement, optLabels = $("optLabels") as HTMLInputElement;
    optStats.checked = qs.get("debug") === "1" || benchMode; statsEl.hidden = !optStats.checked;
    optStats.onchange = () => { statsEl.hidden = !optStats.checked; };
    renderAbout(m, tier, rendererName, (open) => { rig.inputEnabled = !open; });
    setupPanel(m, rig, ground);

    const tod = $("tod") as HTMLInputElement, clock = $("clock");
    const applyHour = (h: number) => {
      setHour(h, Q.drawDistance); tod.value = String(h);
      flood?.applyWeather(); // FLOOD-SCENARIO HOOK: overcast/fog while it rains (re-applied after every setHour)
      const hh = Math.floor(h % 24), mm = Math.floor((h % 1) * 60); clock.textContent = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`; tod.setAttribute("aria-valuetext", clock.textContent);
      presetBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(Math.abs(PRESETS[i].hour - h) < 0.06)));
    };
    const presetBtns = PRESETS.map((p) => { const b = document.createElement("button"); b.type = "button"; b.textContent = p.label; b.onclick = () => applyHour(p.hour); $("presets").appendChild(b); return b; });
    tod.oninput = () => applyHour(Number(tod.value));
    applyHour(17.6);

    // FLOOD-SCENARIO HOOK: lazy flood scenario demo. Everything else lives in src/sim/; deps are read lazily so tier changes are seen.
    flood = setupFlood(() => ({
      renderer, scene, hf, manifest: m, tier, Q,
      view: () => { if (rig.mode === "orbit") return { focus: rig.target, size: Math.min(1600, Math.max(120, rig.dist * 0.6)) }; const f = camera.getWorldDirection(new THREE.Vector3()); return { focus: camera.position.clone().addScaledVector(f, 120), size: 260 }; },
      refreshEnv: () => applyHour(Number(tod.value)),
      seaPlane: () => terrain.group.children[1] ?? null,
    }), { autostart: qs.get("flood") === "1", timeScale: Number(qs.get("fscale")) || undefined });
    const floodReady = () => qs.get("flood") !== "1" || (flood?.benchInfo() as any)?.ready === true;

    // quality selector
    const qSel = $("optQuality") as HTMLSelectElement, qNote = $("qualityNote");
    const qText = () => { qNote.textContent = `${auto ? "Auto picked " : "Using "}${tier}${probeMs != null ? ` (probe ${probeMs.toFixed(0)} ms)` : ""}. ${rendererName}`; };
    qSel.value = auto ? "auto" : tier; qText();
    let rebuilding = false, rebuildTimer = 0;
    // sun shadows: High (2048 map) and Ultra (4096 map) only; ?shadows=0 turns them off
    let shadow: SunShadow | null = null;
    const syncShadow = () => {
      const want = qs.get("shadows") === "0" ? 0 : tier === "ultra" ? 4096 : tier === "high" ? 2048 : 0;
      if ((shadow?.size ?? 0) === want) return;
      shadow?.dispose(); shadow = want ? new SunShadow(want) : null;
    };
    syncShadow();
    const applyTier = (t: Tier) => {
      const next = SETTINGS[t];
      tier = t; Q = next; syncShadow(); applySize(true); bm.setQuality(Q, Q.windows); applyHour(Number(tod.value)); qText(); flood?.setTier(t, Q); // FLOOD-SCENARIO HOOK
      clearTimeout(rebuildTimer);                       // coalesce rapid switches: only the latest target is built
      if (terrain.waterQuality === Q.waterLevel && terrain.stepPx === Q.terrainStepPx) { rebuilding = false; $("notice").hidden = true; return; }
      const nt = $("notice"); rebuilding = true; nt.hidden = false; nt.textContent = "Rebuilding terrain for the new quality tier...";
      rebuildTimer = window.setTimeout(() => {          // let the notice paint before the synchronous mesh build
        if (terrain.waterQuality !== Q.waterLevel || terrain.stepPx !== Q.terrainStepPx) {
          terrain.group.removeFromParent(); terrain.dispose();
          terrain = buildTerrain(hf, Q.terrainStepPx, Q.waterLevel); scene.add(terrain.group);
        }
        rebuilding = false; nt.hidden = true;
      }, 40);
    };
    qSel.onchange = () => {
      if (qSel.value === "auto") {
        auto = true; const pr = probeGpu(renderer); probeMs = pr.ms; savePref({ tier: pr.tier, auto: true, ts: Date.now(), renderer: pr.renderer }); qSel.value = "auto"; applyTier(pr.tier);
      } else { auto = false; savePref({ tier: qSel.value as Tier, auto: false }); applyTier(qSel.value as Tier); }
      qText();
    };

    // ---- main loop ----
    const bench = new Bench(); let benchPending = benchMode; let benchStartAt = 0;
    const benchBar = $("benchBar"), benchText = $("benchText"), benchDl = $("benchDownload");
    if (benchMode) { benchBar.hidden = false; benchText.textContent = "Benchmark: waiting for chunks to settle"; }
    const labelsEl = $("labels"); const labels = m.landmarks.map((l) => {
      const d = document.createElement("div"); d.className = "label"; const sp = document.createElement("span"); sp.textContent = l.name; d.appendChild(sp); labelsEl.appendChild(d);
      const [e, n] = lonLatToLocal(m, l.lon, l.lat); return { el: d, pos: new THREE.Vector3(e, ground(e, n) + 40, -n) };
    });
    const v3 = new THREE.Vector3();
    let lastCalls = 0, lastTris = 0, lastNotice = 0;
    let lastT = performance.now(), lastStream = 0, lastStats = 0, firstFrameDone = false;
    let resolveFirst: () => void = () => {}; const firstFrame = new Promise<void>((res) => (resolveFirst = res)); let firstRenderMs = 0;
    let tFirstFrame = 0;

    let disposed = false;
    addEventListener("pagehide", (e: PageTransitionEvent) => {      // teardown: release GPU resources, but NOT when the page enters the bfcache
      if (e.persisted) return;
      disposed = true; shadow?.dispose(); bm.dispose(); terrain.dispose(); sky.geometry.dispose(); (sky.material as THREE.Material).dispose(); msaaRT?.dispose(); blitMat.dispose(); renderer.dispose();
    });
    addEventListener("pageshow", (e: PageTransitionEvent) => { if (e.persisted && (disposed || renderer.getContext().isContextLost())) location.reload(); lastT = performance.now(); });
    // frame-time governor: in Auto, sustained slow frames step the tier down (at most once per 10 s)
    let slowRun = 0, lastGov = 0;
    const frame = (now: number) => {
      requestAnimationFrame(frame);
      const dt = now - lastT; lastT = now;
      U.uTime.value = now / 1000;
      if (bench.active) {
        const p = bench.frame(now, dt, lastCalls, lastTris);
        rig.setOrbit(home, 1800, p * 360, 35, true);
        benchText.textContent = `Benchmark running: ${Math.min(bench.seconds, (now - benchStartAt) / 1000).toFixed(1)} / ${bench.seconds} s`;
        if (bench.finished(now)) {
          const r = bench.finish({ city: m.id, tier, tierAuto: auto, renderer: rendererName, probeMs, loadStagesMs: { ...stageMs, totalToFirstFrame: Math.round(tFirstFrame) }, buildings: bm.buildingsLoaded, chunksLoaded: bm.loaded, chunksTotal: bm.total, flood: flood?.benchInfo() ?? null } as any); // flood: FLOOD-SCENARIO HOOK
          benchText.textContent = `Benchmark done: frame time p50 ${r.frameMs.p50.toFixed(1)} ms, p95 ${r.frameMs.p95.toFixed(1)} ms, worst ${r.frameMs.max.toFixed(0)} ms (display-limited; see JSON)`;
          benchDl.hidden = false; benchDl.onclick = () => downloadJson(r, `citytwin_bench_${m.id}_${tier}_${new Date().toISOString().slice(0, 10)}.json`);
        }
      } else {
        stats.push(dt);
        if (auto && !benchMode && document.visibilityState === "visible" && dt < 1000) {
          slowRun = dt > 25 ? slowRun + dt : Math.max(0, slowRun - dt * 2);
          if (slowRun > 3000 && now - lastGov > 10000 && tier !== "lite" && !rebuilding) { slowRun = 0; lastGov = now; const nt2 = stepDown(tier); savePref({ tier: nt2, auto: true, ts: Date.now(), renderer: rendererName }); applyTier(nt2); }
        }
      }
      if (benchMode && bench.active) stats.push(dt);
      rig.update(dt / 1000);
      if (now - lastStream > 200) { lastStream = now; bm.update(camera.position); }
      sky.position.copy(camera.position);
      flood?.update(dt, now); // FLOOD-SCENARIO HOOK: runs the sim passes before the per-frame render stats reset
      if (shadow) { if (rig.mode === "orbit") shadow.update(renderer, scene, rig.target, Math.min(1500, Math.max(300, rig.dist * 0.8)));
        else shadow.update(renderer, scene, camera.position.clone().addScaledVector(camera.getWorldDirection(v3), 250), 400); }
      renderer.info.reset(); const tr0 = firstFrameDone ? 0 : performance.now();
      if (msaaRT && useMsaa()) { renderer.setRenderTarget(msaaRT); renderer.render(scene, camera); renderer.setRenderTarget(null); const c = renderer.info.render.calls, t = renderer.info.render.triangles; renderer.render(blitScene, blitCam); lastCalls = c; lastTris = t; }
      else { renderer.render(scene, camera); lastCalls = renderer.info.render.calls; lastTris = renderer.info.render.triangles; }
      if (!firstFrameDone) { firstRenderMs = performance.now() - tr0; firstFrameDone = true; tFirstFrame = performance.now() - tBoot; resolveFirst(); }

      if (optLabels.checked) {
        for (let i = 0; i < labels.length; i++) {
          v3.copy(labels[i].pos).project(camera);
          const d = camera.position.distanceTo(labels[i].pos);
          const vis = v3.z < 1 && Math.abs(v3.x) < 1.1 && Math.abs(v3.y) < 1.1 && d < 7000;
          labels[i].el.style.display = vis ? "" : "none";
          if (vis) { labels[i].el.style.transform = `translate3d(${((v3.x + 1) / 2) * innerWidth}px,${((1 - v3.y) / 2) * innerHeight - 20}px,0)`; labels[i].el.style.opacity = String(Math.min(1, 2 - d / 3500)); }
        }
      } else labels.forEach((l) => (l.el.style.display = "none"));

      if (now - lastNotice > 500 && !rebuilding) {
        lastNotice = now; const f = bm.failedNow, nt = $("notice");
        nt.hidden = f === 0; if (f) nt.textContent = `${f} building chunk${f > 1 ? "s" : ""} failed to load. Retrying automatically (up to 4 tries); reload if it persists.`;
      }
      if (!statsEl.hidden && now - lastStats > 250) {
        lastStats = now; const s = stats.summary(), info = { calls: lastCalls, triangles: lastTris };
        statsText.textContent =
          `frame ms  p50 ${s.p50ms.toFixed(1)}  p95 ${s.p95ms.toFixed(1)}\n` +
          `fps (display-capped) ${s.fpsP50.toFixed(0)} / ${s.fpsP95.toFixed(0)}\n` +
          `draw calls ${info.calls}  tris ${(info.triangles / 1000).toFixed(0)}k\n` +
          `chunks ${bm.visible} drawn / ${bm.loaded} loaded / ${bm.total}\n` +
          `buildings ${bm.buildingsLoaded}  tier ${tier}${auto ? " (auto)" : ""}\n` +
          `${rig.mode} cam  ${rendererName.slice(0, 38)}`;
      }
      if (benchPending && bm.update(camera.position) === 0 && floodReady()) {
        if (!benchStartAt) benchStartAt = now;
        if (now - benchStartAt > 2000 && document.visibilityState === "visible" && firstFrameDone) { benchPending = false; bench.start(now); benchStartAt = now; }
      }
    };
    await stage("frame", async () => {
      if (qs.get("nocompile") !== "1") { if (msaaRT && useMsaa()) { renderer.setRenderTarget(msaaRT); renderer.compile(scene, camera); renderer.setRenderTarget(null); renderer.compile(blitScene, blitCam); } else renderer.compile(scene, camera); }
      requestAnimationFrame(frame); await firstFrame;
    });
    loading.hide();
    (window as any).__city = { manifest: m, stageMs, tier, renderer: rendererName, totalLoadMs: tFirstFrame, firstRenderMs, view: () => ({ yawDeg: (rig.yaw * 180) / Math.PI, pitchDeg: (rig.pitch * 180) / Math.PI, dist: rig.dist, mode: rig.mode }), setView: (yawDeg: number, dist: number, pitchDeg: number) => rig.setOrbit(rig.target, dist, yawDeg, pitchDeg, true), ready: true, probeMs, probeRenderer,
      info: () => ({ calls: lastCalls, tris: lastTris, chunks: bm.loaded }) };
    $("gl").focus({ preventScroll: true });
  } catch (err: any) {
    console.error(err); loading.error(`Could not load: ${String(err?.message ?? err)}`);
  }
}

/** The browser is drawing on the CPU (no usable GPU): the app will be slow whatever the tier, so say why and what helps. */
function showSoftwareNotice() {
  const n = document.createElement("div"); n.className = "sw-notice"; n.setAttribute("role", "status");
  n.textContent = "Your browser is drawing without the graphics card (software rendering), so this will be slow. Turn on hardware acceleration in the browser settings, or update the graphics driver.";
  const x = document.createElement("button"); x.type = "button"; x.className = "link"; x.textContent = "Dismiss"; x.onclick = () => n.remove();
  n.append(" ", x); document.body.append(n);
}

function setupEstBadge(m: CityManifest) {
  const b = $("est"), t = $("estText"), note = $("estNote");
  b.hidden = false;
  if (m.estimatedShare == null) { t.textContent = "Height provenance unknown (not in manifest)"; note.textContent = "The manifest does not state how many building heights are measured. Treat all heights as approximate."; }
  else {
    t.textContent = `Heights estimated for ${(m.estimatedShare * 100).toFixed(1)}% of buildings`;
    note.textContent = `Only buildings carrying a height or levels tag are measured; the remaining ${(m.estimatedShare * 100).toFixed(1)}% get an estimated height (satellite machine-learning estimates where available, else a footprint-size guess; shares read from manifest.json). Shapes are real, heights are approximate.`;
  }
  // Proper disclosure: click/Enter/Space only (no hover/focus side effects, so touch can open it too).
  note.hidden = true; b.setAttribute("aria-expanded", "false"); b.setAttribute("aria-controls", "estNote");
  b.addEventListener("click", () => { note.hidden = !note.hidden; b.setAttribute("aria-expanded", String(!note.hidden)); });
}

function setupLegend(m: CityManifest) {
  const opt = $("optEst") as HTMLInputElement, leg = $("legend");
  const est = m.estimatedShare, pc = (v: number) => `${(v * 100).toFixed(1)}%`;
  $("legEst").textContent = est == null ? "Estimated height" : `Estimated height (${pc(est)})`;
  $("legMeasured").textContent = est == null ? "Measured height" : `Measured height (${pc(1 - est)})`;
  const apply = () => { U.uEstMode.value = opt.checked ? 1 : 0; leg.hidden = !opt.checked; };
  opt.onchange = apply; apply();
}

function setupPanel(m: CityManifest, rig: CameraRig, ground: (e: number, n: number) => number) {
  const orbit = $("modeOrbit"), fly = $("modeFly"), hint = $("hint");
  const sync = () => { orbit.setAttribute("aria-pressed", String(rig.mode === "orbit")); fly.setAttribute("aria-pressed", String(rig.mode === "fly"));
    hint.textContent = rig.mode === "orbit" ? "Drag to orbit. Right-drag or Shift-drag to pan. Scroll to zoom. WASD pans, arrows rotate, +/- zoom. F toggles fly." : "Drag to look. WASD to move, Q/E down/up, Shift to go faster, scroll changes speed. F toggles orbit."; };
  $("zoomIn").onclick = () => rig.zoomBy(0.75); $("zoomOut").onclick = () => rig.zoomBy(1.33);
  orbit.onclick = () => { rig.setMode("orbit"); sync(); }; fly.onclick = () => { rig.setMode("fly"); sync(); }; rig.onModeChange = sync;
  const ul = $("landmarks");
  m.landmarks.forEach((l, i) => {
    const li = document.createElement("li"), b = document.createElement("button"); b.type = "button"; b.textContent = l.name;
    b.onclick = () => { const [e, n] = lonLatToLocal(m, l.lon, l.lat); rig.flyTo(new THREE.Vector3(e, ground(e, n), -n), 520, 25 + i * 47, 32); sync(); if (innerWidth <= 720) { $("panel").classList.remove("open"); $("menuBtn").setAttribute("aria-expanded", "false"); } };
    li.appendChild(b); ul.appendChild(li);
  });
  if (!m.landmarks.length) { const li = document.createElement("li"); li.className = "hint"; li.textContent = "No landmarks defined for this city."; ul.appendChild(li); }
  const menu = $("menuBtn"), panel = $("panel");
  const setOpen = (o: boolean) => { panel.classList.toggle("open", o); menu.setAttribute("aria-expanded", String(o)); };
  menu.onclick = () => setOpen(!panel.classList.contains("open"));
  setOpen(innerWidth > 720);
  addEventListener("keydown", (e: KeyboardEvent) => { if (e.key === "Escape" && innerWidth <= 720) setOpen(false); });
}

function setupAttribution(m: CityManifest) {
  const t = $("attribText"); t.replaceChildren();
  t.append(document.createTextNode(m.attributionShort));
  // The fallback string (manifest without attribution.ui) may omit the terrain credit: never drop the Copernicus notice.
  if (!/Copernicus/i.test(m.attributionShort)) t.append(document.createTextNode(" Terrain: Produced using Copernicus WorldDEM-30 \u00a9 DLR e.V. 2010-2014 and \u00a9 Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved."));
  if (m.overtureSubsources.length) t.append(document.createTextNode(` Overture footprints also include: ${m.overtureSubsources.join(", ")} (see `));
  else t.append(document.createTextNode(" Overture source credits: "));
  const a = document.createElement("a"); a.href = "https://docs.overturemaps.org/attribution/"; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = "Overture attribution";
  t.append(a, document.createTextNode(m.overtureSubsources.length ? ")." : "."));
}

function probeGl() { const c = document.createElement("canvas"); return (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext; }

function webgl2Available() { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } }

/** Publish bottom-stack heights as CSS variables so panel/timebar/legend never overlap the attribution or each other. */
function trackLayout() {
  const root = document.documentElement.style, a = $("attrib"), t = $("timebar");
  const upd = () => { const ah = a.getBoundingClientRect().height; root.setProperty("--attrib-h", `${Math.ceil(ah)}px`); root.setProperty("--stack-h", `${Math.ceil(ah + 12 + t.getBoundingClientRect().height)}px`); };
  const ro = new ResizeObserver(upd); ro.observe(a); ro.observe(t); upd();
}

main();
