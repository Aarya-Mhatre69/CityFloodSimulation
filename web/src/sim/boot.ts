// Tiny always-loaded entry for the flood scenario demo. The heavy code (solver, shaders, HUD) is a separate lazy chunk that loads on the
// first click of #floodBtn or when the URL has ?flood=1. Keeping this file small keeps the default bundle unchanged.
import "./flood.css";
import type { FloodApi, FloodDeps } from "./index";
import type { QualitySettings, Tier } from "../quality";

export interface FloodBoot {
  update(dtMs: number, now: number): void;
  applyWeather(): void;
  setTier(t: Tier, Q: QualitySettings): void;
  benchInfo(): Record<string, unknown> | null;
}

export function setupFlood(getDeps: () => Omit<FloodDeps, "root" | "btn" | "autostart" | "timeScale">, opts: { autostart: boolean; timeScale?: number }): FloodBoot {
  const btn = document.getElementById("floodBtn"), root = document.getElementById("floodRoot");
  let api: FloodApi | null = null, loading: Promise<FloodApi> | null = null;
  const ensure = () => loading ??= import("./index").then((m) => {
    api = m.createFlood({ ...getDeps(), root: root!, btn: btn!, autostart: opts.autostart, timeScale: opts.timeScale });
    return api;
  });
  if (btn && root) {
    btn.hidden = false;
    btn.onclick = () => { btn.textContent = "Loading..."; void ensure().then((a) => { btn.textContent = "Flood demo"; a.openPanel(); }); };
    if (opts.autostart) void ensure().then((a) => a.openPanel());
  }
  return {
    update: (dt, now) => api?.update(dt, now),
    applyWeather: () => api?.applyWeather(),
    setTier: (t, Q) => api?.setTier(t, Q),
    benchInfo: () => api?.benchInfo() ?? null,
  };
}
