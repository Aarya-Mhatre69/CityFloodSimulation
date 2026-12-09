import * as THREE from "three";

/** Normalise a wheel event to CSS pixels: Firefox mice report lines (deltaMode 1), some pages report pages (2). */
export function wheelPixels(deltaY: number, deltaMode: number): number {
  return deltaY * (deltaMode === 1 ? 33 : deltaMode === 2 ? 400 : 1);
}
/** Zoom factor for one wheel event; ctrlKey (trackpad pinch) is scaled up because its deltas are small. */
export function wheelZoomFactor(deltaY: number, deltaMode: number, ctrlKey = false): number {
  const px = wheelPixels(deltaY, deltaMode) * (ctrlKey ? 8 : 1);
  return Math.exp(clamp(px, -200, 200) * 0.0012);
}
export const prefersReducedMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };

export type CamMode = "orbit" | "fly";
const D2R = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

/** Orbit + fly camera. yaw 0 looks north (-z); pitch = degrees looking down. Pointer, wheel, touch and keyboard. */
export class CameraRig {
  mode: CamMode = "orbit";
  // targets (input writes these) and current (smoothed) values
  target = new THREE.Vector3(); dist = 1800; yaw = 25 * D2R; pitch = 38 * D2R;
  private cTarget = new THREE.Vector3(); private cDist = 1800; private cYaw = 25 * D2R; private cPitch = 38 * D2R;
  pos = new THREE.Vector3(); private vel = new THREE.Vector3();
  flySpeed = 120;
  /** Cinematic drift: slow orbit around the target with a gentle breathing dolly and pitch; any input stops it. */
  cinematic = false; private cineT = 0;
  onCinematic: (on: boolean) => void = () => {};
  setCinematic(on: boolean) { if (on === this.cinematic) return; if (on && this.mode !== "orbit") this.setMode("orbit"); this.cinematic = on; this.cineT = 0; this.onCinematic(on); }
  private keys = new Set<string>();
  private pointers = new Map<number, { x: number; y: number }>();
  private lastPinch = 0;
  private anim: { t: number; dur: number; from: { t: THREE.Vector3; d: number; y: number; p: number }; to: { t: THREE.Vector3; d: number; y: number; p: number } } | null = null;
  onModeChange: (m: CamMode) => void = () => {};
  bounds = { minE: -1e9, maxE: 1e9, minN: -1e9, maxN: 1e9 };

  constructor(public camera: THREE.PerspectiveCamera, private el: HTMLElement, private ground: (e: number, n: number) => number) {
    el.addEventListener("pointerdown", this.down); el.addEventListener("pointermove", this.move);
    el.addEventListener("pointerup", this.up); el.addEventListener("pointercancel", this.up); el.addEventListener("lostpointercapture", this.up);
    el.addEventListener("wheel", this.wheel, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", this.kd); window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("pagehide", () => this.keys.clear());
    window.addEventListener("blur", () => this.keys.clear());
  }

  private fwd(yaw: number, pitch: number, out: THREE.Vector3) { return out.set(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)); }

  setOrbit(target: THREE.Vector3, dist: number, yawDeg: number, pitchDeg: number, snap = false) {
    this.target.copy(target); this.dist = dist; this.yaw = yawDeg * D2R; this.pitch = pitchDeg * D2R;
    if (this.mode !== "orbit") this.setMode("orbit");
    if (snap) { this.cTarget.copy(this.target); this.cDist = dist; this.cYaw = this.yaw; this.cPitch = this.pitch; }
  }

  flyTo(target: THREE.Vector3, dist: number, yawDeg: number, pitchDeg: number, dur = 2.2) {
    if (prefersReducedMotion()) dur = 0.01;
    if (this.mode !== "orbit") this.setMode("orbit");
    this.anim = { t: 0, dur, from: { t: this.cTarget.clone(), d: this.cDist, y: this.cYaw, p: this.cPitch }, to: { t: target.clone(), d: dist, y: this.cYaw + shortest(this.cYaw, yawDeg * D2R), p: pitchDeg * D2R } };
  }

  /** Button/keyboard zoom: orbit changes distance, fly moves along the view direction. */
  zoomBy(f: number) {
    this.anim = null;
    if (this.mode === "orbit") this.dist = clamp(this.dist * f, 40, 16000);
    else this.pos.addScaledVector(this.fwd(this.yaw, this.pitch, new THREE.Vector3()), (1 - f) * 600);
  }

  setMode(m: CamMode) {
    if (m === this.mode) return;
    const f = this.fwd(this.cYaw, this.cPitch, new THREE.Vector3());
    if (m === "fly") {
      this.pos.copy(this.camera.position); this.yaw = this.cYaw; this.pitch = this.cPitch; this.vel.set(0, 0, 0);
    } else {
      const gy = this.ground(this.pos.x, -this.pos.z);
      const h = Math.max(this.pos.y - gy, 20);
      const d = f.y < -0.05 ? clamp(h / -f.y, 150, 6000) : 800;
      this.target.copy(this.pos).addScaledVector(f, d); this.target.y = this.ground(this.target.x, -this.target.z);
      this.dist = d; this.cTarget.copy(this.target); this.cDist = d; this.cYaw = this.yaw; this.cPitch = this.pitch;
    }
    this.mode = m; this.anim = null; this.onModeChange(m);
  }

  // ---- input ----
  private down = (e: PointerEvent) => {
    if (!this.inputEnabled) return;
    this.el.setPointerCapture(e.pointerId); this.el.focus({ preventScroll: true });
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.anim = null; this.setCinematic(false);
    if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.lastPinch = Math.hypot(a.x - b.x, a.y - b.y); }
  };
  private up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); };
  private move = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      const k = this.lastPinch / Math.max(d, 1); this.lastPinch = d;
      if (this.mode === "orbit") { this.dist = clamp(this.dist * k, 40, 16000); this.pan(dx / 2, dy / 2); }
      else this.pos.addScaledVector(this.fwd(this.yaw, this.pitch, new THREE.Vector3()), (1 - k) * 1500);
      return;
    }
    const panGesture = e.buttons & 2 || e.buttons & 4 || e.shiftKey;
    if (panGesture && this.mode === "orbit") { this.pan(dx, dy); return; }
    if (this.mode === "orbit") { this.yaw -= dx * 0.005; this.pitch = clamp(this.pitch + dy * 0.005, 4 * D2R, 88 * D2R); }
    else { this.yaw += dx * 0.004; this.pitch = clamp(this.pitch + dy * 0.004, -85 * D2R, 88 * D2R); }
  };
  private wheel = (e: WheelEvent) => {
    e.preventDefault(); if (!this.inputEnabled) return; this.anim = null; this.setCinematic(false);
    const k = wheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
    if (this.mode === "orbit") this.dist = clamp(this.dist * k, 40, 16000);
    else this.flySpeed = clamp(this.flySpeed / k, 10, 4000);
  };
  private pan(dx: number, dy: number) {
    const s = this.dist * 0.0016, c = Math.cos(this.yaw), sn = Math.sin(this.yaw);
    // screen right = (cos, 0, sin); screen up (ground) = forward (sin, 0, -cos)
    this.target.x += (-dx * c + dy * sn) * s; this.target.z += (-dx * sn - dy * c) * s;
  }
  /** Set false while a modal dialog is open: keys and gestures must not move the page behind it. */
  inputEnabled = true;
  private kd = (e: KeyboardEvent) => {
    if (!this.inputEnabled) return;
    const t = e.target as HTMLElement;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "KeyF") { this.setMode(this.mode === "orbit" ? "fly" : "orbit"); return; }
    if (/^(Key[WASDQE]|Arrow(Up|Down|Left|Right)|Equal|Minus|NumpadAdd|NumpadSubtract|Space|ShiftLeft)$/.test(e.code)) {
      this.keys.add(e.code); this.anim = null; this.setCinematic(false);
      if (e.code.startsWith("Arrow") || e.code === "Space") { if (t === document.body || t === this.el) e.preventDefault(); }
    }
  };

  update(dt: number) {
    dt = Math.min(dt, 0.1);
    const k = this.keys, any = (...c: string[]) => c.some((x) => k.has(x));
    const fast = k.has("ShiftLeft") ? 3 : 1;
    if (this.anim) {
      const a = this.anim; a.t += dt; const u = clamp(a.t / a.dur, 0, 1), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      this.cTarget.lerpVectors(a.from.t, a.to.t, e); this.cDist = a.from.d + (a.to.d - a.from.d) * e;
      this.cYaw = a.from.y + (a.to.y - a.from.y) * e; this.cPitch = a.from.p + (a.to.p - a.from.p) * e;
      this.target.copy(this.cTarget); this.dist = this.cDist; this.yaw = this.cYaw; this.pitch = this.cPitch;
      if (u >= 1) this.anim = null;
    }
    if (this.cinematic && this.mode === "orbit" && !this.anim) {
      this.cineT += dt;
      this.yaw -= dt * 0.05;
      this.pitch = clamp(0.5 + 0.12 * Math.sin(this.cineT * 0.11), 4 * D2R, 88 * D2R);
      this.dist = clamp(this.dist * (1 + 0.012 * Math.cos(this.cineT * 0.17) * dt), 150, 16000);
    }
    if (this.mode === "orbit") {
      const pv = 1.6 * dt, c = Math.cos(this.yaw), s = Math.sin(this.yaw), mv = this.dist * 0.6 * dt * fast;
      if (!this.anim) {
        if (any("KeyW")) { this.target.x += s * mv; this.target.z -= c * mv; }
        if (any("KeyS")) { this.target.x -= s * mv; this.target.z += c * mv; }
        if (any("KeyA")) { this.target.x -= c * mv; this.target.z -= s * mv; }
        if (any("KeyD")) { this.target.x += c * mv; this.target.z += s * mv; }
        if (any("ArrowLeft", "KeyQ")) this.yaw += pv; if (any("ArrowRight", "KeyE")) this.yaw -= pv;
        if (any("ArrowUp")) this.pitch = clamp(this.pitch - pv * 0.6, 4 * D2R, 88 * D2R);
        if (any("ArrowDown")) this.pitch = clamp(this.pitch + pv * 0.6, 4 * D2R, 88 * D2R);
        if (any("Equal", "NumpadAdd")) this.dist = clamp(this.dist * Math.exp(-dt * 1.2), 40, 16000);
        if (any("Minus", "NumpadSubtract")) this.dist = clamp(this.dist * Math.exp(dt * 1.2), 40, 16000);
      }
      this.target.x = clamp(this.target.x, this.bounds.minE, this.bounds.maxE); this.target.z = clamp(this.target.z, -this.bounds.maxN, -this.bounds.minN);
      const gy = this.ground(this.target.x, -this.target.z); this.target.y += (gy - this.target.y) * (1 - Math.exp(-dt * 6));
      if (!this.anim) {
        const a = 1 - Math.exp(-dt * 14);
        this.cTarget.lerp(this.target, a); this.cDist += (this.dist - this.cDist) * a;
        this.cYaw += (this.yaw - this.cYaw) * a; this.cPitch += (this.pitch - this.cPitch) * a;
      }
      const f = this.fwd(this.cYaw, this.cPitch, new THREE.Vector3());
      this.camera.position.copy(this.cTarget).addScaledVector(f, -this.cDist);
      const g = this.ground(this.camera.position.x, -this.camera.position.z);
      if (this.camera.position.y < g + 4) this.camera.position.y = g + 4;
      this.camera.lookAt(this.cTarget);
    } else {
      const r = new THREE.Vector3(Math.cos(this.yaw), 0, Math.sin(this.yaw));
      const want = new THREE.Vector3(); const sp = this.flySpeed * fast;
      if (any("KeyW", "ArrowUp")) want.add(this.fwd(this.yaw, this.pitch, new THREE.Vector3())); if (any("KeyS", "ArrowDown")) want.sub(this.fwd(this.yaw, this.pitch, new THREE.Vector3()));
      if (any("KeyD")) want.add(r); if (any("KeyA")) want.sub(r);
      if (any("KeyE", "Space")) want.y += 1; if (any("KeyQ")) want.y -= 1;
      if (any("ArrowLeft")) this.yaw -= 1.4 * dt; if (any("ArrowRight")) this.yaw += 1.4 * dt;
      this.vel.lerp(want.multiplyScalar(sp), 1 - Math.exp(-dt * 5));
      this.pos.addScaledVector(this.vel, dt);
      this.pos.x = clamp(this.pos.x, this.bounds.minE, this.bounds.maxE); this.pos.z = clamp(this.pos.z, -this.bounds.maxN, -this.bounds.minN);
      const g = this.ground(this.pos.x, -this.pos.z); if (this.pos.y < g + 3) this.pos.y = g + 3; this.pos.y = Math.min(this.pos.y, 6000);
      this.camera.position.copy(this.pos);
      this.cYaw = this.yaw; this.cPitch = this.pitch;
      this.camera.lookAt(this.pos.clone().add(this.fwd(this.yaw, this.pitch, new THREE.Vector3())));
    }
  }
}

function shortest(from: number, to: number) { let d = (to - from) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; }
