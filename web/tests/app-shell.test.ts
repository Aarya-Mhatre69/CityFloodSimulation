import { describe, expect, it } from "vitest";
import { wheelPixels, wheelZoomFactor } from "../src/camera";
import { AUTO_TTL_MS, SETTINGS, TIERS, autoPrefFresh, chooseTier, fitPixelRatio, stepDown } from "../src/quality";

describe("E2 wheel normalisation (Firefox deltaMode)", () => {
  it("a Firefox line notch (deltaY 3, mode 1) zooms about as much as a Chrome notch (100, mode 0)", () => {
    const ff = wheelZoomFactor(3, 1), ch = wheelZoomFactor(100, 0);
    expect(wheelPixels(3, 1)).toBe(99);
    expect(Math.abs(Math.log(ff) - Math.log(ch))).toBeLessThan(0.01);
    expect(ff).toBeGreaterThan(1.1); // before the fix: exp(0.0036) = 1.004
  });
  it("page mode is clamped, direction preserved, ctrl-pinch is amplified", () => {
    expect(wheelZoomFactor(1, 2)).toBeCloseTo(Math.exp(200 * 0.0012), 6);
    expect(wheelZoomFactor(-100, 0)).toBeLessThan(1);
    expect(wheelZoomFactor(2, 0, true)).toBeGreaterThan(wheelZoomFactor(2, 0, false));
  });
});

describe("E3 tier logic", () => {
  it("software renderers are Lite, whatever the probe says", () => {
    for (const n of ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))", "llvmpipe (LLVM 15)", "Microsoft Basic Render Driver"]) expect(chooseTier(1, n, false)).toBe("lite");
  });
  it("probe thresholds, mobile and mobile-GPU caps, and large-screen step-down", () => {
    expect(chooseTier(10, "NVIDIA RTX", false)).toBe("ultra");
    expect(chooseTier(40, "NVIDIA RTX", false)).toBe("high");
    expect(chooseTier(100, "Intel", false)).toBe("balanced");
    expect(chooseTier(400, "Intel", false)).toBe("lite");
    expect(chooseTier(10, "Adreno 740", false)).toBe("balanced");
    expect(chooseTier(10, "NVIDIA", true)).toBe("balanced");
    expect(chooseTier(10, "NVIDIA", false, 3840 * 2160)).toBe("high");
  });
  it("stepDown never goes below lite", () => {
    expect(stepDown("ultra")).toBe("high");
    expect(stepDown("lite")).toBe("lite");
  });
  it("pixel budget lowers DPR on huge canvases and leaves small ones alone", () => {
    for (const t of TIERS) {
      const Q = SETTINGS[t];
      const pr = fitPixelRatio(2, Q.pixelRatioCap, Q.maxPixels, 2560, 1440);
      expect(2560 * 1440 * pr * pr).toBeLessThanOrEqual(Q.maxPixels * 1.001);
    }
    expect(fitPixelRatio(2, 1.5, 4e6, 375, 812)).toBe(1.5);
  });
  it("auto result expires, needs a timestamp, and is tied to the GPU string", () => {
    const now = 1e12;
    expect(autoPrefFresh({ tier: "high", auto: true, ts: now - 1000, renderer: "A" }, "A", now)).toBe(true);
    expect(autoPrefFresh({ tier: "high", auto: true, ts: now - AUTO_TTL_MS - 1, renderer: "A" }, "A", now)).toBe(false);
    expect(autoPrefFresh({ tier: "high", auto: true, ts: now - 1000, renderer: "A" }, "B", now)).toBe(false);
    expect(autoPrefFresh({ tier: "high", auto: true }, "A", now)).toBe(false);
    expect(autoPrefFresh({ tier: "high", auto: false, ts: now, renderer: "A" }, "A", now)).toBe(false);
  });
});
