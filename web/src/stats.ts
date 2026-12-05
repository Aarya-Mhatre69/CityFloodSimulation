// Frame statistics + scripted 20 s orbit benchmark (?bench=1).
export function pct(sorted: number[], f: number) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] : 0; }

export class FrameStats {
  private buf = new Float32Array(300); private n = 0; private i = 0;
  push(ms: number) { this.buf[this.i] = ms; this.i = (this.i + 1) % this.buf.length; this.n = Math.min(this.n + 1, this.buf.length); }
  summary() {
    const a = Array.from(this.buf.subarray(0, this.n)).sort((x, y) => x - y);
    const p50 = pct(a, 0.5), p95 = pct(a, 0.95);
    return { p50ms: p50, p95ms: p95, fpsP50: p50 ? 1000 / p50 : 0, fpsP95: p95 ? 1000 / p95 : 0 }; // fpsP95 = fps at the 95th-percentile (slow) frame time
  }
}

export interface BenchMeta {
  city: string; tier: string; tierAuto: boolean; renderer: string; probeMs: number | null;
  loadStagesMs: Record<string, number>; buildings: number; chunksLoaded: number; chunksTotal: number;
}

export class Bench {
  readonly seconds = 20;
  active = false;
  private t0 = 0; private frames: number[] = []; private calls: number[] = []; private tris: number[] = [];
  /** worst frames with the second (since bench start) at which they ended */
  private at: number[] = [];
  start(now: number) { this.active = true; this.t0 = now; this.frames = []; this.calls = []; this.tris = []; this.at = []; }
  /** returns orbit progress 0..1 while running */
  frame(now: number, dtMs: number, calls: number, tris: number): number {
    const el = (now - this.t0) / 1000;
    if (this.frames.length || el > 0.25) { this.frames.push(dtMs); this.at.push(el); this.calls.push(calls); this.tris.push(tris); }
    return Math.min(el / this.seconds, 1);
  }
  finished(now: number) { return (now - this.t0) / 1000 >= this.seconds; }
  finish(meta: BenchMeta) {
    this.active = false;
    const f = [...this.frames].sort((a, b) => a - b), c = [...this.calls].sort((a, b) => a - b), t = [...this.tris].sort((a, b) => a - b);
    const sum = this.frames.reduce((a, b) => a + b, 0);
    const p50 = pct(f, 0.5), p95 = pct(f, 0.95), p99 = pct(f, 0.99);
    const result = {
      schema: "citytwin-bench/1",
      date: new Date().toISOString(),
      url: location.href,
      ...meta,
      hardware: {
        renderer: meta.renderer, userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemoryGB: (navigator as any).deviceMemory ?? null, platform: navigator.platform,
        viewport: [innerWidth, innerHeight], devicePixelRatio: devicePixelRatio, screen: [screen.width, screen.height],
      },
      vsync: "on (page uses requestAnimationFrame; no frame-rate cap flags requested by the page; browser/compositor decides, not verifiable from JS)",
      visibility: document.visibilityState,
      refreshHzEstimateFromP50: p50 ? Math.round(1000 / p50) : null,
      durationS: this.seconds,
      frames: f.length,
      frameMs: { avg: f.length ? sum / f.length : 0, p50, p95, p99, max: f[f.length - 1] ?? 0, min: f[0] ?? 0 },
      fps: { avg: sum ? (f.length * 1000) / sum : 0, p50: p50 ? 1000 / p50 : 0, p95slow: p95 ? 1000 / p95 : 0, p99slow: p99 ? 1000 / p99 : 0 },
      worstFrames: this.frames.map((ms, i) => ({ ms, atS: this.at[i], index: i })).sort((a, b) => b.ms - a.ms).slice(0, 3),
      framesOver33ms: f.filter((x) => x > 33.4).length,
      drawCalls: { p50: pct(c, 0.5), max: c[c.length - 1] ?? 0 },
      triangles: { p50: pct(t, 0.5), max: t[t.length - 1] ?? 0 },
      valid: document.visibilityState === "visible",
      note: document.visibilityState === "visible" ? "" : "page was hidden: rAF is throttled, do not use fps",
    };
    (window as any).__bench = result; (window as any).__benchDone = true;
    return result;
  }
}

export function downloadJson(obj: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
