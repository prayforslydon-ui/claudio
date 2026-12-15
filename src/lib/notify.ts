/**
 * Notifications et signaux sonores, où que tourne l'interface :
 * - PC : notification Windows envoyée par le moteur Rust ;
 * - app mobile native : notification du téléphone (plugin Tauri) ;
 * - navigateur du téléphone : Notification web si possible, sinon vibration + son.
 */
import { invoke, isNativeMobile, isRemote } from "./bridge";

export function localDay(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return localDay(new Date(y, m - 1, d + n));
}

/** Petit carillon (deux notes), sans fichier audio. */
export function chime(kind: "work" | "break" = "work") {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = kind === "work" ? [659.25, 880] : [880, 659.25];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const t = ctx.currentTime + i * 0.22;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.65);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  } catch {
    /* audio indisponible */
  }
}

export async function notify(title: string, body: string): Promise<void> {
  try {
    if (!isRemote) {
      await invoke("notify_now", { title, body });
      return;
    }
    if (isNativeMobile) {
      const n = await import("@tauri-apps/plugin-notification");
      let granted = await n.isPermissionGranted();
      if (!granted) granted = (await n.requestPermission()) === "granted";
      if (granted) n.sendNotification({ title, body });
      return;
    }
    if ("Notification" in window && window.isSecureContext) {
      if (Notification.permission === "default") await Notification.requestPermission();
      if (Notification.permission === "granted") new Notification(title, { body, icon: "/icon-192.png" });
    }
  } catch {
    /* notification refusée ou indisponible */
  } finally {
    if (isRemote) navigator.vibrate?.([220, 120, 220]);
  }
}
