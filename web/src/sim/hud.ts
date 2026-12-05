// Flood scenario UI: built with safe DOM helpers (textContent only). The only fixed DOM it relies on is #floodBtn in index.html.
import { DEFAULTS, DEPTH_STOPS, LIMITS, FLOOD_THRESHOLD_M, type RainMode } from "./params";
import { el } from "../ui";

export interface HudCallbacks {
  onEnable(on: boolean): void;
  onPlay(playing: boolean): void;
  onReset(): void;
  onTimeScale(x: number): void;
  onMode(m: RainMode): void;
  onRain(v: number): void; onDrain(v: number): void; onTide(v: number): void;
  onRainFx(on: boolean): void; onSound(on: boolean): void;
  onOpenFile(f: File): void; onApi(): void; onSave(): void; onLive(): void;
}
export interface Readouts {
  simTime: string; deep: string; rainNow: string; rainTotal: string; area: string; maxDepth: string; peak: string; mass: string; sim: string;
}

export interface Hud {
  setStatus(text: string, isError?: boolean): void;
  setReadouts(r: Readouts): void;
  setEnabled(on: boolean): void;
  setPlaying(p: boolean): void;
  open(o: boolean): void;
  /** null = live scenario sim; otherwise the provenance label and disclaimer of a loaded FloodResult. */
  setSource(src: { label: string; disclaimer: string } | null): void;
}

const TIMESCALES = [30, 60, 120, 300, 600];

export function createHud(root: HTMLElement, btn: HTMLElement, cb: HudCallbacks, initialScale: number): Hud {
  const banner = el("div", "SCENARIO DEMO: uncalibrated, not a forecast", "flood-banner"); banner.id = "floodBanner"; banner.setAttribute("role", "note"); banner.hidden = true;
  const panel = el("aside", undefined, "flood-panel"); panel.id = "floodPanel"; panel.setAttribute("aria-label", "Flood scenario (demo)"); panel.hidden = true;
  const head = el("div", undefined, "flood-head");
  head.append(el("h2", "Flood scenario (demo)"), el("p", "Uncalibrated physical scenario on the real terrain. Not FloodSense model output, not a forecast.", "flood-warn"));

  const chk = (label: string, onChange: (v: boolean) => void, checked = false) => {
    const l = el("label", undefined, "chk"), i = el("input"); i.type = "checkbox"; i.checked = checked; i.onchange = () => onChange(i.checked); l.append(i, document.createTextNode(" " + label)); return { l, i };
  };
  const slider = (id: string, label: string, min: number, max: number, step: number, value: number, fmt: (v: number) => string, on: (v: number) => void, tag?: string) => {
    const row = el("div", undefined, "flood-row"), lab = el("label", undefined, "flood-lab"); lab.htmlFor = id;
    lab.append(el("span", label)); if (tag) lab.append(el("span", tag, "flood-tag"));
    const out = el("output", fmt(value)); out.htmlFor = id;
    const i = el("input"); i.type = "range"; i.id = id; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(value);
    i.oninput = () => { const v = Number(i.value); out.textContent = fmt(v); on(v); };
    row.append(lab, out, i); return { row, i, out };
  };

  const enable = chk("Show flood layer", (v) => cb.onEnable(v));
  const status = el("p", "", "flood-status"); status.setAttribute("role", "status");

  const ctrl = el("div", undefined, "flood-ctrl");
  const play = el("button", "Pause", "flood-btn"); play.type = "button"; let playing = true;
  const setPlay = (p: boolean) => { playing = p; play.textContent = p ? "Pause" : "Play"; play.setAttribute("aria-pressed", String(!p)); };
  play.onclick = () => { setPlay(!playing); cb.onPlay(playing); };
  const reset = el("button", "Reset", "flood-btn"); reset.type = "button"; reset.onclick = () => { cb.onReset(); };
  const scaleSel = el("select"); scaleSel.id = "floodScale"; scaleSel.setAttribute("aria-label", "Time scale");
  for (const s of TIMESCALES) { const o = el("option", `${s}x`); o.value = String(s); if (s === initialScale) o.selected = true; scaleSel.append(o); }
  scaleSel.onchange = () => cb.onTimeScale(Number(scaleSel.value));
  ctrl.append(play, reset, scaleSel);

  const modes = el("div", undefined, "seg"); modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "Rain mode");
  const mCloud = el("button", "Cloudburst script"), mConst = el("button", "Constant rain");
  for (const b of [mCloud, mConst]) b.type = "button";
  const setMode = (m: RainMode) => { mCloud.setAttribute("aria-pressed", String(m === "cloudburst")); mConst.setAttribute("aria-pressed", String(m === "manual")); rainSl.i.disabled = m === "cloudburst"; };
  mCloud.onclick = () => { setMode("cloudburst"); cb.onMode("cloudburst"); };
  mConst.onclick = () => { setMode("manual"); cb.onMode("manual"); };
  const rainSl = slider("floodRain", "Constant rain", LIMITS.rainMmH[0], LIMITS.rainMmH[1], 5, DEFAULTS.rainMmH, (v) => `${v} mm/h`, cb.onRain);
  const drainSl = slider("floodDrain", "Drain capacity", LIMITS.drainMmH[0], LIMITS.drainMmH[1], 5, DEFAULTS.drainMmH, (v) => `${v} mm/h`, cb.onDrain, "assumption");
  const tideSl = slider("floodTide", "Sea level (tide)", LIMITS.tideM[0], LIMITS.tideM[1], 0.1, DEFAULTS.tideM, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} m`, cb.onTide, "assumption");
  setMode(DEFAULTS.mode);

  const fx = el("div", undefined, "flood-fx");
  const rainFx = chk("Rain streaks", cb.onRainFx, true), sound = chk("Rain sound", cb.onSound, false);
  fx.append(rainFx.l, sound.l);

  const ro = el("dl", undefined, "flood-readouts"); ro.setAttribute("aria-live", "off");
  const cells: Record<string, HTMLElement> = {};
  const add = (k: string, label: string, hint?: string) => { const dt = el("dt", label); if (hint) dt.title = hint; const dd = el("dd", "-"); cells[k] = dd; ro.append(dt, dd); };
  add("simTime", "Simulated time"); add("rainNow", "Rain now"); add("rainTotal", "Rain so far (mm)");
  add("area", `Flooded area (> ${FLOOD_THRESHOLD_M.toFixed(2)} m)`, "Count of land cells with depth above the threshold, times cell area. Includes building footprints inside those cells.");
  add("deep", "Area deeper than 1 m", "Land cells with depth above 1 m, times cell area.");
  add("maxDepth", "Max depth now", "Largest depth in any single land cell (over the free area of the cell). Often a one-cell DEM pit or a dense-building cell, so read it with the deep-area figure.");
  add("peak", "Peak so far", "Area ever above the threshold, and the largest depth ever reached.");
  add("mass", "Mass check", "Water in (rain) versus stored + drained + net sea outflow, as a fraction. Should be about 0.");
  add("sim", "Solver");

  const legend = el("div", undefined, "flood-legend"); legend.append(el("span", "Depth", "flood-leg-t"));
  const bar = el("span", undefined, "flood-ramp"); bar.setAttribute("aria-hidden", "true");
  const maxD = DEPTH_STOPS[DEPTH_STOPS.length - 1].d;
  const css = (c: [number, number, number]) => `rgb(${c.map((v) => Math.round(Math.pow(v, 1 / 2.2) * 255 * 1.0)).join(",")})`;
  bar.style.background = `linear-gradient(90deg, ${DEPTH_STOPS.map((s) => `${css(s.rgb)} ${(s.d / maxD) * 100}%`).join(", ")})`;
  const ticks = el("span", undefined, "flood-ticks"); for (const d of [0, 0.3, 0.8, 1.5, 3]) ticks.append(el("span", d === 3 ? "3 m+" : `${d} m`));
  legend.append(bar, ticks, el("span", "White streaks = shallow front or fast flow. Light-blue sea is the fixed tide level.", "flood-leg-n"));

  const det = el("details", undefined, "flood-det"); det.append(el("summary", "Assumptions and limits"));
  const ul = el("ul");
  for (const t of [
    "Not FloodSense. The FloodSense GNN was trained on a synthetic network, is worse than simple baselines, and has no Mumbai drainage data. Nothing here uses it.",
    "Physics: 2D shallow-water (local-inertial, Manning n = 0.04 everywhere) on a Copernicus 30 m DEM resampled to about 15.6 m. No calibration against any observed flood.",
    "Rain is uniform over the whole area. Drain capacity is one uniform number (infiltration and storm drains together); real drains, pumps, culverts, nullahs and their blockage are not in the model.",
    "The DEM is a surface model; the pipeline lowers it under building footprints. Footprints reduce storage and conveyance (porosity) but are not solid walls. Trees, rooftops without footprints, bridges and embankments stay as the DEM has them.",
    "Sea: cells at or below 0 m connected to the map edge are a fixed-level boundary. Sea defences, creek bunds and tide gates are not resolved, so high-tide flooding is likely exaggerated.",
    "Domain edges (other than the sea) are closed walls. No water enters from outside the map.",
    "Cloudburst: a made-up storm shape (peak 150 mm/h), not a recorded event.",
  ]) ul.append(el("li", t));
  det.append(ul);

  const srcBox = el("div", undefined, "flood-src"); srcBox.setAttribute("role", "group"); srcBox.setAttribute("aria-label", "Data source");
  const srcNow = el("p", "Showing: live scenario simulation", "flood-src-now");
  const fileIn = el("input"); fileIn.type = "file"; fileIn.accept = ".json,application/json"; fileIn.hidden = true;
  fileIn.onchange = () => { const f = fileIn.files?.[0]; if (f) cb.onOpenFile(f); fileIn.value = ""; };
  const bOpen = el("button", "Open FloodResult file", "flood-btn"), bApi = el("button", "Ask FloodSense API", "flood-btn");
  const bSave = el("button", "Save current water", "flood-btn"), bLive = el("button", "Back to live sim", "flood-btn");
  for (const b of [bOpen, bApi, bSave, bLive]) b.type = "button";
  bOpen.onclick = () => fileIn.click(); bApi.onclick = () => cb.onApi(); bSave.onclick = () => cb.onSave(); bLive.onclick = () => cb.onLive();
  bApi.title = "Requests this city at the constant-rain value from the FloodSense API (/api/v1/flood-result).";
  bSave.title = "Downloads the water on screen as a FloodResult JSON file.";
  bLive.hidden = true;
  const srcBtns = el("div", undefined, "flood-ctrl"); srcBtns.append(bOpen, bApi, bSave, bLive);
  srcBox.append(el("h3", "Data source"), srcNow, srcBtns, fileIn);

  panel.append(head, enable.l, status, srcBox, ctrl, modes, rainSl.row, drainSl.row, tideSl.row, fx, ro, legend, det);
  root.append(banner, panel);

  const setOpen = (o: boolean) => { panel.hidden = !o; btn.setAttribute("aria-expanded", String(o)); if (o && innerWidth <= 720) { document.getElementById("panel")?.classList.remove("open"); document.getElementById("menuBtn")?.setAttribute("aria-expanded", "false"); } };
  btn.setAttribute("aria-controls", "floodPanel"); btn.setAttribute("aria-expanded", "false");
  btn.onclick = () => setOpen(panel.hidden);
  addEventListener("keydown", (e: KeyboardEvent) => { if (e.key === "Escape" && innerWidth <= 720 && !panel.hidden) setOpen(false); });
  setPlay(true);

  return {
    setStatus(t, err) { status.textContent = t; status.classList.toggle("err", !!err); status.hidden = !t; },
    setReadouts(r) { for (const k of Object.keys(cells)) cells[k].textContent = (r as any)[k] ?? "-"; },
    setEnabled(on) { enable.i.checked = on; banner.hidden = !on; btn.classList.toggle("on", on); },
    setPlaying: setPlay,
    open: setOpen,
    setSource(src) {
      srcNow.textContent = src ? `Showing: loaded result: ${src.label}` : "Showing: live scenario simulation";
      banner.textContent = src ? `LOADED RESULT: ${src.label}. ${src.disclaimer.split(/(?<=\.)\s/)[0]}` : "SCENARIO DEMO: uncalibrated, not a forecast";
      banner.title = src ? src.disclaimer : "";
      bLive.hidden = !src;
    },
  };
}
