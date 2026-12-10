import { describe, expect, it, beforeEach } from "vitest";
import { DEFAULT_VOLUME, clampVolume, loadAudioPrefs, saveSound, saveVolume } from "../src/sim/audioPrefs";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe("audio prefs", () => {
  it("defaults to sound on at the default volume", () => {
    expect(loadAudioPrefs(memory())).toEqual({ sound: true, volume: DEFAULT_VOLUME });
  });
  it("remembers sound and volume separately", () => {
    const s = memory(); saveSound(false, s); saveVolume(0.35, s);
    expect(loadAudioPrefs(s)).toEqual({ sound: false, volume: 0.35 });
  });
  it("clamps and survives bad stored values", () => {
    expect(clampVolume(5)).toBe(1); expect(clampVolume(-2)).toBe(0); expect(clampVolume(NaN)).toBe(DEFAULT_VOLUME);
    const s = memory(); s.setItem("citytwin.volume", "banana"); expect(loadAudioPrefs(s).volume).toBe(DEFAULT_VOLUME);
    s.setItem("citytwin.volume", "9"); expect(loadAudioPrefs(s).volume).toBe(1);
  });
  it("works when storage is missing or throws", () => {
    expect(loadAudioPrefs(undefined)).toEqual({ sound: true, volume: DEFAULT_VOLUME });
    const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadAudioPrefs(bad).sound).toBe(true); expect(() => saveVolume(0.5, bad)).not.toThrow();
  });
});

// Minimal AudioContext that records what the master gain is told to do.
const log: { gain: number }[] = [];
let masterCreated = false;
class FakeParam { value = 0; setTargetAtTime(v: number) { log.push({ gain: v }); } }
class FakeNode { gain = new FakeParam(); frequency = { value: 0 }; Q = { value: 0 }; type = ""; connect(n: unknown) { return n as FakeNode; } start() {} }
class FakeCtx {
  sampleRate = 8000; currentTime = 0; destination = new FakeNode();
  createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
  createBufferSource() { const n = new FakeNode() as FakeNode & { buffer?: unknown; loop?: boolean }; return n; }
  createBiquadFilter() { return new FakeNode(); }
  createGain() { const n = new FakeNode(); if (!masterCreated) { masterCreated = true; } return n; }
  resume() { return Promise.resolve(); }
}

describe("RainAudio volume", () => {
  beforeEach(() => { log.length = 0; masterCreated = false; (globalThis as any).AudioContext = FakeCtx; });
  it("a volume set while muted is applied on the next start, and never starts audio", async () => {
    const { RainAudio } = await import("../src/sim/audio");
    const a = new RainAudio();
    a.setVolume(0.3);                       // muted: nothing may reach the output
    expect(log).toHaveLength(0);
    a.start();                              // unmute: the remembered gain must be used, not a hard-coded 0.9
    expect(log.at(-1)?.gain).toBeCloseTo(0.3);
    a.setVolume(0.6);                       // while playing: applies immediately
    expect(log.at(-1)?.gain).toBeCloseTo(0.6);
    a.stop(); const n = log.length;
    a.setVolume(0.1);                       // muted again: saved only
    expect(log).toHaveLength(n);
  });
});
