import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateFloodResult, decodeField, scenarioToFloodResult, provenanceLabel, type FloodResult } from "../src/contract/floodresult";
import { cloudburstMmH } from "../src/sim/params";

const fx = (n: string) => JSON.parse(readFileSync(resolve(__dirname, "fixtures/floodresult", n), "utf8"));

describe("FloodResult contract", () => {
  it("accepts the shared fixtures", () => {
    for (const n of ["model_nodes.valid.json", "scenario_grid.valid.json"]) expect(validateFloodResult(fx(n))).toEqual([]);
  });
  it("decodes the grid fixture", () => {
    const r = fx("scenario_grid.valid.json"); const a = decodeField(r.fields.depth_m, 2);
    expect(a.length).toBe(24); expect(Math.max(...a)).toBeCloseTo(1.2, 5);
  });
  it("refuses results without labels", () => {
    const r = fx("model_nodes.valid.json");
    for (const mut of [
      (d: any) => { d.provenance.validation_ref = null; }, (d: any) => { delete d.provenance.synthetic_network; },
      (d: any) => { delete d.provenance.calibrated; }, (d: any) => { d.provenance.model_status = null; },
      (d: any) => { d.schema = "floodresult/2"; }, (d: any) => { d.fields.depth_m.data = [[0, -1, 0]]; },
      (d: any) => { d.fields.depth_m.data = [[0, 1]]; }, (d: any) => { d.geometry.grid = { nx: 1, ny: 1, cell_m: 1, origin_m: [0, 0] }; },
    ]) { const d = structuredClone(r); mut(d); expect(validateFloodResult(d).length).toBeGreaterThan(0); }
  });
  it("exports a sim snapshot that validates and round-trips", () => {
    const w = 5, h = 4, depth = new Float32Array(w * h); depth[3] = 0.5; depth[7] = 2; depth[8] = NaN; depth[9] = -0.2;
    const r = scenarioToFloodResult({ city: "navi_mumbai", grid: { w, h, dx: 15.6, minE: 0, minN: 0 }, depth, simTimeS: 3600,
      rainMmHr: [8, cloudburstMmH(3600)], rainDtMin: 60, rainSource: "scripted", thresholdM: 0.1 });
    expect(validateFloodResult(JSON.parse(JSON.stringify(r)))).toEqual([]);
    const back = decodeField(r.fields.depth_m, 1);
    expect(back[7]).toBeCloseTo(2); expect(back[8]).toBe(0); expect(back[9]).toBe(0);
    expect(r.summary.peak_flooded_count).toBe(2); expect(r.summary.max_depth_m).toBeCloseTo(2);
    expect(provenanceLabel(r as FloodResult)).toBe("SCENARIO · uncalibrated");
  });
});

import { placementError, gridDepthOnSim, nodesOnMap } from "../src/contract/floodresult";
describe("placing a FloodResult on the map", () => {
  const map = { id: "navi_mumbai", origin: [72.985, 19.02] as [number, number], mPerDeg: [105258.9, 110692.7] as [number, number], bbox: [72.985, 19.02, 73.04, 19.08] as [number, number, number, number] };
  it("refuses results for another city", () => {
    expect(placementError(fx("model_nodes.valid.json"), map)).toMatch(/synthnet/);
    expect(placementError(fx("scenario_grid.valid.json"), map)).toBeNull();
  });
  it("resamples a grid onto a finer sim grid and skips sea", () => {
    const r = fx("scenario_grid.valid.json"); // 4x3 cells of 15.6 m, origin 0,0, last step has 0.3 at (2,1) and 1.2 at (3,2)
    const sea = new Uint8Array(8 * 6); sea[5 * 8 + 7] = 1;
    const { depth, covered } = gridDepthOnSim(r, { w: 8, h: 6, dx: 7.8, minE: 3.9, minN: 3.9, sea });
    expect(covered).toBe(48);
    expect(depth[2 * 8 + 4]).toBeCloseTo(0.3); expect(depth[4 * 8 + 6]).toBeCloseTo(1.2);
    expect(depth[5 * 8 + 7]).toBe(0); expect(depth[0]).toBe(0);
  });
  it("converts wgs84 nodes and drops those off the map", () => {
    const r = structuredClone(fx("model_nodes.valid.json"));
    r.crs = { kind: "wgs84", city: "navi_mumbai" }; r.geometry.nodes.coords = [[72.99, 19.03], [73.5, 19.03], [73.0, 19.05]];
    const p = nodesOnMap(r, map);
    expect(p.dropped).toBe(1); expect(p.ids).toEqual(["J1", "J3"]);
    expect(p.x[0]).toBeCloseTo((72.99 - 72.985) * 105258.9, 1); expect(p.depth[1]).toBeCloseTo(0.4);
  });
});
