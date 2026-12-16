/**
 * Couvertures des polycopiés : la 1re page rendue en petite image JPEG.
 * Rendu une seule fois par PDF (pdf.js), puis gardé dans IndexedDB.
 * Un seul rendu à la fois pour ne pas bloquer l'interface.
 */
import { api } from "./api";

const DB = "claudio-thumbs";
const STORE = "covers";
const WIDTH = 360;

const memory = new Map<string, string>();
let queue: Promise<unknown> = Promise.resolve();

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(key: string): Promise<string | undefined> {
  const db = await openDb();
  return new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as string | undefined);
    req.onerror = () => resolve(undefined);
  });
}

async function dbPut(key: string, value: string) {
  const db = await openDb();
  db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
}

/** Dernier PDF lu : survoler plusieurs citations du même cours ne relit pas le fichier. */
let lastBytes: { id: string; bytes: Promise<ArrayBuffer> } | null = null;
function readBytes(pdfId: string) {
  if (lastBytes?.id !== pdfId) {
    const bytes = api.readPdf(pdfId);
    lastBytes = { id: pdfId, bytes };
    bytes.catch(() => {
      if (lastBytes?.bytes === bytes) lastBytes = null;
    });
  }
  return lastBytes.bytes;
}

async function render(pdfId: string, pageNo: number, width: number): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // pdf.js détache le tampon qu'on lui donne : on lui passe une copie.
  const doc = await pdfjs.getDocument({ data: new Uint8Array((await readBytes(pdfId)).slice(0)) }).promise;
  try {
    const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: width / vp1.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    page.cleanup();
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    doc.destroy();
  }
}

async function cached(key: string, make: () => Promise<string>): Promise<string> {
  const hit = memory.get(key);
  if (hit) return hit;
  const stored = await dbGet(key).catch(() => undefined);
  if (stored) {
    memory.set(key, stored);
    return stored;
  }
  const job = queue.then(make);
  queue = job.catch(() => undefined);
  const url = await job;
  memory.set(key, url);
  dbPut(key, url).catch(() => undefined);
  return url;
}

/** URL (data:) de la couverture ; la clé inclut la taille pour se renouveler si le fichier change. */
export function pdfCover(pdfId: string, size: number): Promise<string> {
  return cached(`${pdfId}:${size}`, () => render(pdfId, 1, WIDTH));
}

/** Miniature d'une page précise (aperçu des citations « p. 4 »). */
export function pdfPageImage(pdfId: string, size: number, page: number): Promise<string> {
  return cached(`${pdfId}:${size}:p${page}`, () => render(pdfId, page, 420));
}
