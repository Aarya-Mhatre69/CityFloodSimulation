import { describe, it, expect } from "vitest";
import { pickLod } from "../src/buildings";
describe("pickLod", () => {
  it("picks by distance", () => { expect(pickLod(100, 0, 900, 1800)).toBe(0); expect(pickLod(1200, 0, 900, 1800)).toBe(1); expect(pickLod(5000, 0, 900, 1800)).toBe(2); });
  it("does not flicker at a boundary", () => {
    expect(pickLod(910, 0, 900, 1800)).toBe(0);
    expect(pickLod(910, 1, 900, 1800)).toBe(1);
    expect(pickLod(820, 1, 900, 1800)).toBe(0);
  });
});
