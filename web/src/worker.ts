// Worker entry: receives { type:"chunk", id, buf, cx, cy, chunkM, n } and replies with a MeshResult or { id, error }.
// The mesher itself lives in data/mesher.ts so it can be unit-tested outside a worker.
import { meshChunk } from "./data/mesher";

onmessage = (e: MessageEvent) => {
  const d = e.data;
  if (d?.type !== "chunk") return;
  try {
    const r = meshChunk(d.id, d.buf, { cx: d.cx, cy: d.cy, chunkM: d.chunkM, count: d.n });
    (postMessage as any)(r, [r.position.buffer, r.normal.buffer, r.info.buffer, r.index.buffer]);
  } catch (err: any) { postMessage({ id: d.id, error: String(err?.message ?? err) }); }
};
