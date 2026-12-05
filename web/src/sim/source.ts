// Where the water on screen comes from: the live scenario sim, a FloodResult file, or the FloodSense API.
// Everything that is not the live sim arrives as a FloodResult (src/contract/floodresult.ts) and must pass
// validateFloodResult and placementError before it is drawn.
import { validateFloodResult, type FloodResult } from "../contract/floodresult";

/** Base URL of the FloodSense API. Default "" = same origin (/api is proxied to the API in dev and in deployment). */
export function apiBase(): string {
  const v = new URLSearchParams(location.search).get("api");
  return v && /^https?:\/\/[^\s]+$/.test(v) ? v.replace(/\/$/, "") : "";
}

function parse(x: unknown): FloodResult {
  const errs = validateFloodResult(x);
  if (errs.length) throw new Error(`Not a usable FloodResult: ${errs.slice(0, 3).join("; ")}`);
  return x as FloodResult;
}

export async function readResultFile(f: File): Promise<FloodResult> {
  if (f.size > 64 * 1024 * 1024) throw new Error("File is larger than 64 MB.");
  let x: unknown;
  try { x = JSON.parse(await f.text()); } catch { throw new Error("File is not valid JSON."); }
  return parse(x);
}

/** Ask FloodSense for this city at a constant rain rate. Explains clearly when the API has no network for this city. */
export async function fetchApiResult(city: string, rainMmH: number, base = apiBase()): Promise<FloodResult> {
  const url = `${base}/api/v1/flood-result`;
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city_name: city, rainfall_mm_per_hour: rainMmH, use_live_data: false }) });
  } catch {
    throw new Error(`FloodSense API not reachable at ${base || location.origin}. Start it (uvicorn app.main:app) and reload.`);
  }
  if (res.status === 404) {
    let known = "";
    try { const c = await (await fetch(`${base}/api/v1/cities`)).json(); known = (Array.isArray(c) ? c : c.cities ?? []).map((x: any) => x.name ?? x.city ?? x).join(", "); } catch { /* list is optional */ }
    throw new Error(`FloodSense has no drainage network for "${city}"${known ? ` (it has: ${known})` : ""}. Nothing to show until real drainage data for this city exists.`);
  }
  if (!res.ok) {
    let msg = `${res.status}`; try { const j = await res.json(); msg += `: ${typeof j.detail === "string" ? j.detail : j.detail?.message ?? JSON.stringify(j.detail)}`; } catch { /* keep status */ }
    throw new Error(`FloodSense API error ${msg}`);
  }
  return parse(await res.json());
}

export function downloadResult(r: FloodResult) {
  const blob = new Blob([JSON.stringify(r)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = `floodresult_${r.crs.city}_${r.provenance.kind}_${r.created_at.replace(/[:.]/g, "-")}.json`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
