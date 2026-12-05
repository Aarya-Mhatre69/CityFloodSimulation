// Mesher worker pool with failure handling: onerror/onmessageerror reject that worker's pending jobs and respawn it,
// and every job has a watchdog so a hung or dead worker can never hold a streaming slot forever.
import type { MeshResult } from "./data/mesher";

export interface WorkerLike {
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: any) => void) | null;
  onmessageerror: ((e: any) => void) | null;
  postMessage(msg: any, transfer?: any[]): void;
  terminate(): void;
}
export interface MeshJob { cx: number; cy: number; chunkM: number; n: number }
export const MESH_WATCHDOG_MS = 20000;

interface Pending { slot: number; resolve: (r: MeshResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

export class WorkerPool {
  private workers: WorkerLike[] = [];
  private pending = new Map<string, Pending>();
  private rr = 0;
  private dead = false;
  respawns = 0;
  constructor(private factory: () => WorkerLike, size: number, private watchdogMs = MESH_WATCHDOG_MS) {
    for (let i = 0; i < size; i++) this.workers.push(this.spawn(i));
  }
  get pendingCount() { return this.pending.size; }

  private spawn(slot: number): WorkerLike {
    const w = this.factory();
    w.onmessage = (e) => {
      const d = e.data; const p = this.pending.get(d?.id); if (!p || p.slot !== slot) return;
      this.pending.delete(d.id); clearTimeout(p.timer);
      d.error ? p.reject(new Error(d.error)) : p.resolve(d as MeshResult);
    };
    const die = (why: string) => { if (this.workers[slot] === w) this.failWorker(slot, why); };
    w.onerror = (e) => die(`mesh worker error: ${e?.message ?? "script failed to load or threw"}`);
    w.onmessageerror = () => die("mesh worker message could not be deserialised");
    return w;
  }

  private failWorker(slot: number, why: string) {
    const old = this.workers[slot];
    try { old.terminate(); } catch { /* ignore */ }
    for (const [id, p] of [...this.pending]) if (p.slot === slot) { this.pending.delete(id); clearTimeout(p.timer); p.reject(new Error(why)); }
    if (this.dead) return;
    this.respawns++;
    this.workers[slot] = this.spawn(slot);
  }

  run(id: string, buf: ArrayBuffer, job: MeshJob): Promise<MeshResult> {
    if (this.dead) return Promise.reject(new Error("worker pool disposed"));
    const slot = this.rr++ % this.workers.length;
    return new Promise<MeshResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.get(id)?.timer === timer) this.failWorker(slot, `mesh watchdog: no reply for ${this.watchdogMs} ms`); // the worker may be stuck: replace it
      }, this.watchdogMs);
      this.pending.set(id, { slot, resolve, reject, timer });
      try { this.workers[slot].postMessage({ type: "chunk", id, buf, ...job }, [buf]); }
      catch (e: any) { this.pending.delete(id); clearTimeout(timer); reject(new Error(`postMessage failed: ${e?.message ?? e}`)); }
    });
  }

  dispose() {
    this.dead = true;
    for (const [id, p] of [...this.pending]) { this.pending.delete(id); clearTimeout(p.timer); p.reject(new Error("worker pool disposed")); }
    for (const w of this.workers) { try { w.terminate(); } catch { /* ignore */ } }
    this.workers = [];
  }
}
