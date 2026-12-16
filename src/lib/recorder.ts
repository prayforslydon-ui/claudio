/** Enregistreur de cours : capture du micro en PCM 16 kHz, blocs de 20 s, file d'envoi fiable vers le PC. */
import { downsample, floatToInt16, int16ToBase64 } from "./audio";

const RATE = 16_000;
const CHUNK_SECONDS = 20;

// ---------------------------------------------------------------------------
// File d'envoi : les blocs restent stockés tant que le PC ne les a pas transcrits.
// ---------------------------------------------------------------------------

export interface ChunkStore {
  put(id: string, seq: number, pcm: string): Promise<void>;
  del(id: string, seq: number): Promise<void>;
  list(id: string): Promise<{ seq: number; pcm: string }[]>;
}

export interface UploadQueue {
  push(seq: number, pcm: string): Promise<void>;
  readonly pending: number;
  /** Se résout quand tous les blocs ont été acquittés. */
  flush(): Promise<void>;
  stop(): void;
}

type Send = (seq: number, pcm: string) => Promise<{ text: string; behind: number }>;

export async function createUploadQueue(
  id: string,
  store: ChunkStore,
  send: Send,
  on: { onText: (text: string, behind: number) => void; onPending?: (n: number) => void; onError?: (msg: string) => void; retryMs?: number },
): Promise<UploadQueue> {
  const items = (await store.list(id)).sort((a, b) => a.seq - b.seq);
  let running = false;
  let stopped = false;
  const waiters: (() => void)[] = [];
  const retryMs = on.retryMs ?? 3000;

  const pump = async () => {
    if (running) return;
    running = true;
    while (items.length && !stopped) {
      const { seq, pcm } = items[0];
      try {
        const r = await send(seq, pcm);
        await store.del(id, seq);
        items.shift();
        on.onPending?.(items.length);
        on.onText(r.text, r.behind);
      } catch (e) {
        on.onError?.(e instanceof Error ? e.message : String(e));
        await new Promise((res) => setTimeout(res, retryMs));
      }
    }
    running = false;
    if (!items.length) waiters.splice(0).forEach((w) => w());
  };

  if (items.length) void pump();
  return {
    async push(seq, pcm) {
      await store.put(id, seq, pcm);
      items.push({ seq, pcm });
      on.onPending?.(items.length);
      void pump();
    },
    get pending() {
      return items.length;
    },
    flush() {
      if (!items.length) return Promise.resolve();
      const p = new Promise<void>((res) => waiters.push(res));
      void pump();
      return p;
    },
    stop() {
      stopped = true;
    },
  };
}

/** Stockage des blocs en attente : IndexedDB (2 h de son ≈ 230 Mo, trop pour localStorage). */
export function idbStore(): ChunkStore {
  const db = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("claudio-rec", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("chunks");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => {
    const s = (await db).transaction("chunks", mode).objectStore("chunks");
    return new Promise<T>((resolve, reject) => {
      const r = fn(s);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  };
  const range = (id: string) => IDBKeyRange.bound([id, -Infinity], [id, Infinity]);
  return {
    put: async (id, seq, pcm) => {
      try {
        await tx("readwrite", (s) => s.put(pcm, [id, seq]));
      } catch (e) {
        throw new Error(`Stockage du téléphone plein : libère de l'espace pour continuer l'enregistrement (${e instanceof Error ? e.message : e}).`);
      }
    },
    del: async (id, seq) => void (await tx("readwrite", (s) => s.delete([id, seq]))),
    list: async (id) => {
      const keys = (await tx("readonly", (s) => s.getAllKeys(range(id)))) as [string, number][];
      const vals = (await tx("readonly", (s) => s.getAll(range(id)))) as string[];
      return keys.map((k, i) => ({ seq: k[1], pcm: vals[i] }));
    },
  };
}

/** Enregistrements dont des passages attendent encore d'être envoyés au PC (appli fermée entre-temps). */
export async function pendingRecordingIds(): Promise<string[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("claudio-rec", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("chunks");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const r = db.transaction("chunks", "readonly").objectStore("chunks").getAllKeys();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return [...new Set(keys.map((k) => (k as [string, number])[0]))];
}

// ---------------------------------------------------------------------------
// Capture du micro
// ---------------------------------------------------------------------------

export interface Recorder {
  pause(): void;
  resume(): void;
  readonly paused: boolean;
  /** Arrête le micro et envoie le dernier bloc partiel. */
  stop(): Promise<void>;
}

export async function startRecorder(opts: { onChunk: (pcmB64: string, ms: number) => void; onLevel: (rms: number) => void }): Promise<Recorder> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true } });
  } catch {
    throw new Error("Accès au micro refusé : autorise-le dans les réglages de l'appareil pour Claudio.");
  }
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  // shortcut: ScriptProcessorNode (déprécié mais présent partout, WebView comprises) plutôt qu'un AudioWorklet ; à remplacer s'il disparaît.
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0; // le nœud doit être relié à la sortie pour tourner, sans rien faire entendre
  let parts: Float32Array[] = [];
  let length = 0;
  let paused = false;

  const emit = () => {
    if (!length) return;
    const all = new Float32Array(length);
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.length;
    }
    parts = [];
    length = 0;
    opts.onChunk(int16ToBase64(floatToInt16(all)), Math.round((all.length / RATE) * 1000));
  };

  node.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    opts.onLevel(paused ? 0 : Math.sqrt(sum / input.length));
    if (paused) return;
    const d = downsample(input, ctx.sampleRate, RATE);
    parts.push(d);
    length += d.length;
    if (length >= RATE * CHUNK_SECONDS) emit();
  };
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);

  return {
    pause: () => void (paused = true),
    resume: () => void (paused = false),
    get paused() {
      return paused;
    },
    async stop() {
      node.disconnect();
      source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      emit();
      await ctx.close().catch(() => {});
    },
  };
}
