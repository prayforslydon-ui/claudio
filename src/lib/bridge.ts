/**
 * Pont unique entre l'interface et le moteur Claudio.
 *
 * - Sur le PC (app de bureau) : appels Tauri directs (`invoke`, `listen`).
 * - Sur le téléphone (navigateur ou app mobile) : le PC fait le travail. Les commandes passent en
 *   HTTP (`/api/rpc/…`) et les événements arrivent par WebSocket, avec reconnexion automatique.
 *
 * Le reste de l'interface ne sait pas où il tourne : il importe `invoke` et `listen` d'ici.
 */
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

export type UnlistenFn = () => void;
export interface BridgeEvent<T> {
  event: string;
  id: number;
  payload: T;
}

const hasTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** Build mobile (`npm run build:mobile`) : toujours en mode distant, même dans le conteneur Tauri. */
const mobileBuild = import.meta.env.VITE_CLAUDIO_REMOTE === "1";

/** L'interface tourne sur un téléphone et pilote le PC à distance. */
export const isRemote = mobileBuild || !hasTauri;
/** App native iOS/Android (et non le navigateur du téléphone). */
export const isNativeMobile = mobileBuild && hasTauri;

// ---------------------------------------------------------------------------
// Appairage
// ---------------------------------------------------------------------------

export interface Connection {
  /** ex. http://192.168.1.20:47830 */
  base: string;
  token: string;
}

const STORE_KEY = "claudio.pc";

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Lit un lien d'appairage (QR code) : http://IP:PORT/?t=JETON */
export function parsePairing(text: string): Connection | null {
  try {
    const u = new URL(text.trim());
    const token = u.searchParams.get("t");
    if (!token || !/^https?:$/.test(u.protocol)) return null;
    return { base: `${u.protocol}//${u.host}`, token };
  } catch {
    return null;
  }
}

let current: Connection | null = null;

function initConnection(): Connection | null {
  if (!isRemote) return null;
  // Ouvert depuis le QR code dans le navigateur : le PC sert la page, le jeton est dans l'adresse.
  if (!mobileBuild && typeof location !== "undefined") {
    const params = new URLSearchParams(location.search);
    const t = params.get("t");
    if (t) {
      const c = { base: location.origin, token: t };
      safeStorage()?.setItem(STORE_KEY, JSON.stringify(c));
      // Le jeton reste dans l'adresse : « Ajouter à l'écran d'accueil » (iPhone) reprend cette adresse,
      // et l'icône installée a son propre stockage, séparé de celui de Safari.
      return c;
    }
  }
  try {
    const saved = JSON.parse(safeStorage()?.getItem(STORE_KEY) ?? "null") as Connection | null;
    if (saved?.base && saved.token) return mobileBuild ? saved : { base: location.origin, token: saved.token };
  } catch {
    /* rien d'enregistré */
  }
  return null;
}

current = initConnection();

export function getConnection(): Connection | null {
  return current;
}

export function setConnection(c: Connection | null) {
  current = c;
  if (c) safeStorage()?.setItem(STORE_KEY, JSON.stringify(c));
  else safeStorage()?.removeItem(STORE_KEY);
  socket.restart();
}

/** Vérifie qu'un PC répond avec ce jeton. */
export async function testConnection(c: Connection): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${c.base}/api/ping`, { headers: { authorization: `Bearer ${c.token}` } });
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(
      `PC injoignable (${detail}) : vérifie que Claudio est ouvert sur le PC, que le téléphone est sur le même Wi-Fi et que le pare-feu Windows autorise Claudio.`,
    );
  }
  if (res.status === 401) throw new Error("Jeton refusé : rescanne le QR code affiché sur le PC.");
  if (!res.ok) throw new Error(`Le PC a répondu ${res.status}.`);
}

// ---------------------------------------------------------------------------
// Commandes
// ---------------------------------------------------------------------------

const OFFLINE = "PC injoignable : vérifie que Claudio est ouvert sur le PC et que tu es sur le même Wi-Fi.";

async function remoteFetch(path: string, init: RequestInit): Promise<Response> {
  const c = current;
  if (!c) throw new Error("Téléphone non appairé : scanne le QR code affiché dans Claudio sur le PC (Paramètres → Téléphone).");
  let res: Response;
  try {
    res = await fetch(`${c.base}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${c.token}` },
    });
  } catch {
    throw new Error(OFFLINE);
  }
  if (!res.ok) {
    let msg = `Erreur ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {
      /* corps non JSON */
    }
    throw msg;
  }
  return res;
}

export async function invoke<T>(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<T> {
  if (!isRemote) return tauriInvoke<T>(cmd, args as InvokeArgs | undefined, options as InvokeOptions | undefined);

  switch (cmd) {
    case "read_pdf": {
      const id = (args as { pdfId: string }).pdfId;
      const res = await remoteFetch(`/api/pdf/${encodeURIComponent(id)}`, { method: "GET" });
      return (await res.arrayBuffer()) as T;
    }
    case "import_pdf_bytes": {
      const res = await remoteFetch("/api/import-pdf", {
        method: "POST",
        body: args as unknown as BodyInit,
        headers: { "content-type": "application/pdf", ...(options?.headers ?? {}) },
      });
      return (await res.json()) as T;
    }
    case "extract_docx": {
      const res = await remoteFetch("/api/extract-docx", { method: "POST", body: args as unknown as BodyInit, headers: { "content-type": "application/octet-stream" } });
      return (await res.json()) as T;
    }
    default: {
      const res = await remoteFetch(`/api/rpc/${cmd}`, {
        method: "POST",
        body: JSON.stringify(args ?? {}),
        headers: { "content-type": "application/json" },
      });
      const text = await res.text();
      return (text ? JSON.parse(text) : null) as T;
    }
  }
}

// ---------------------------------------------------------------------------
// Événements (WebSocket avec reconnexion)
// ---------------------------------------------------------------------------

export type LinkState = "local" | "unpaired" | "connecting" | "online" | "offline";

type Handler = (e: BridgeEvent<unknown>) => void;

const socket = (() => {
  const handlers = new Map<string, Set<Handler>>();
  const stateListeners = new Set<(s: LinkState) => void>();
  let ws: WebSocket | null = null;
  let state: LinkState = isRemote ? (current ? "connecting" : "unpaired") : "local";
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  const setState = (s: LinkState) => {
    if (s === state) return;
    state = s;
    stateListeners.forEach((f) => f(s));
  };

  const connect = () => {
    if (!isRemote) return;
    if (timer) clearTimeout(timer);
    timer = null;
    ws?.close();
    ws = null;
    const c = current;
    if (!c) return setState("unpaired");
    setState("connecting");
    const url = `${c.base.replace(/^http/, "ws")}/api/ws?t=${encodeURIComponent(c.token)}`;
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => {
      retry = 0;
      setState("online");
    };
    sock.onmessage = (m) => {
      try {
        const msg = JSON.parse(String(m.data)) as { event: string; payload: unknown };
        handlers.get(msg.event)?.forEach((h) => h({ event: msg.event, id: ++seq, payload: msg.payload }));
      } catch {
        /* message illisible */
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      setState("offline");
      // 1 s, 2 s, 4 s… plafonné à 15 s.
      const delay = Math.min(15000, 1000 * 2 ** retry++);
      timer = setTimeout(connect, delay);
    };
  };

  if (isRemote && typeof document !== "undefined") {
    // Retour au premier plan (téléphone déverrouillé) : reconnexion immédiate.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state !== "online") {
        retry = 0;
        connect();
      }
    });
    connect();
  }

  return {
    on(event: string, h: Handler): UnlistenFn {
      let set = handlers.get(event);
      if (!set) handlers.set(event, (set = new Set()));
      set.add(h);
      return () => set!.delete(h);
    },
    restart() {
      retry = 0;
      connect();
    },
    get state() {
      return state;
    },
    onState(f: (s: LinkState) => void): UnlistenFn {
      stateListeners.add(f);
      return () => stateListeners.delete(f);
    },
  };
})();

export async function listen<T>(event: string, handler: (e: BridgeEvent<T>) => void): Promise<UnlistenFn> {
  if (!isRemote) return tauriListen<T>(event, handler as never);
  return socket.on(event, handler as Handler);
}

export function linkState(): LinkState {
  return socket.state;
}

export function onLinkState(f: (s: LinkState) => void): UnlistenFn {
  return socket.onState(f);
}

export function reconnect() {
  socket.restart();
}

// ---------------------------------------------------------------------------
// Utilitaires qui marchent aussi en HTTP simple (pas de contexte sécurisé sur le Wi-Fi local)
// ---------------------------------------------------------------------------

/** Presse-papiers avec repli (navigator.clipboard n'existe pas en HTTP sur le téléphone). */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard && window.isSecureContext) return await navigator.clipboard.writeText(text);
  } catch {
    /* repli ci-dessous */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } finally {
    ta.remove();
  }
}

/** Téléchargement côté téléphone (remplace la boîte « Enregistrer sous » du PC). */
export function downloadBlob(name: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
