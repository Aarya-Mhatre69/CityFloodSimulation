// Procedural rain ambience (no audio assets): filtered noise whose level follows rain intensity, plus occasional distant thunder
// in heavy rain. Created on first use, which must happen inside a user gesture (browser autoplay policy).
import { DEFAULT_VOLUME, clampVolume } from "./audioPrefs";

export class RainAudio {
  private volume = DEFAULT_VOLUME; private running = false;
  private ctx?: AudioContext; private hiss?: GainNode; private rumble?: GainNode; private master?: GainNode;
  private nextThunder = 0;

  start() {
    if (!this.ctx) {
      const ctx = (this.ctx = new AudioContext());
      const noise = (seconds: number, brown: boolean) => {
        const len = Math.floor(ctx.sampleRate * seconds), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; } else d[i] = w; }
        const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; return src;
      };
      this.master = ctx.createGain(); this.master.gain.value = 0; this.master.connect(ctx.destination);
      const a = noise(2.7, false), hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 900;
      const bp = ctx.createBiquadFilter(); bp.type = "peaking"; bp.frequency.value = 3200; bp.gain.value = 5; bp.Q.value = 0.7;
      this.hiss = ctx.createGain(); this.hiss.gain.value = 0; a.connect(hp).connect(bp).connect(this.hiss).connect(this.master); a.start();
      const b = noise(3.3, true), lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 260;
      this.rumble = ctx.createGain(); this.rumble.gain.value = 0; b.connect(lp).connect(this.rumble).connect(this.master); b.start();
    }
    void this.ctx!.resume();
    this.running = true;
    this.master!.gain.setTargetAtTime(this.volume, this.ctx!.currentTime, 0.15);
  }
  stop() { this.running = false; if (this.ctx && this.master) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1); }
  /** Master volume 0..1. Stored always; applied to the output only while the sound is on, so it never starts audio by itself. */
  setVolume(v: number) { this.volume = clampVolume(v); if (this.running && this.ctx && this.master) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05); }
  /** level 0..1 from rain intensity */
  setLevel(level: number) {
    if (!this.ctx || !this.hiss || !this.rumble) return;
    const t = this.ctx.currentTime;
    this.hiss.gain.setTargetAtTime(Math.min(1, level) * 0.2, t, 0.5);
    this.rumble.gain.setTargetAtTime(Math.pow(Math.min(1, level), 2) * 0.12, t, 0.8);
    if (level > 0.55 && t > this.nextThunder) { this.nextThunder = t + 18 + Math.random() * 30; this.thunder(Math.random() * 2); }
  }
  private thunder(delayS: number) {
    const ctx = this.ctx!, len = Math.floor(ctx.sampleRate * 3.5), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5 * Math.exp(-i / (ctx.sampleRate * 1.2)) * (0.6 + 0.4 * Math.sin(i / 2600)); }
    const s = ctx.createBufferSource(); s.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 200;
    const g = ctx.createGain(); g.gain.value = 1.4; s.connect(lp).connect(g).connect(this.master!); s.start(ctx.currentTime + delayS);
  }
}
