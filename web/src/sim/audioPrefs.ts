// Remembered rain-sound settings. The checkbox and the volume are separate preferences, so changing the volume while muted
// is saved without starting any audio. Storage can be missing or blocked (private mode), so every access is guarded.
export interface AudioPrefs { sound: boolean; volume: number }
export const DEFAULT_VOLUME = 0.9;
const K_SOUND = "citytwin.sound", K_VOLUME = "citytwin.volume";
type Store = Pick<Storage, "getItem" | "setItem">;

export const clampVolume = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_VOLUME);

const defaultStore = (): Store | undefined => { try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; } };

export function loadAudioPrefs(store: Store | undefined = defaultStore()): AudioPrefs {
  let sound = true, volume = DEFAULT_VOLUME;
  try {
    const s = store?.getItem(K_SOUND); if (s === "0") sound = false;
    const v = store?.getItem(K_VOLUME); if (v != null && v !== "") volume = clampVolume(Number(v));
  } catch { /* blocked storage: keep the defaults */ }
  return { sound, volume };
}
export function saveSound(on: boolean, store: Store | undefined = defaultStore()) { try { store?.setItem(K_SOUND, on ? "1" : "0"); } catch { /* ignore */ } }
export function saveVolume(v: number, store: Store | undefined = defaultStore()) { try { store?.setItem(K_VOLUME, String(clampVolume(v))); } catch { /* ignore */ } }
