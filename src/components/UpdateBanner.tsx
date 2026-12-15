import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Download, Loader2, RefreshCw, X } from "lucide-react";
import { Markdown } from "./Markdown";

type Update = {
  version: string;
  body?: string | null;
  downloadAndInstall: (onEvent?: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void>;
};

/** Demande une vérification manuelle (bouton des réglages). */
export function checkForUpdatesNow() {
  window.dispatchEvent(new CustomEvent("claudio:check-update"));
}

/**
 * Mises à jour automatiques (PC) : vérifie les Releases GitHub au démarrage puis toutes les 6 h.
 * Les paquets sont signés ; une mise à jour non signée par la clé du projet est refusée.
 */
export function UpdateBanner({ onToast }: { onToast: (msg: string, kind?: "error" | "info") => void }) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [notes, setNotes] = useState(false);

  const check = useCallback(
    async (manual: boolean) => {
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const u = (await check()) as Update | null;
        if (u) {
          setUpdate(u);
          setDismissed(false);
        } else if (manual) {
          onToast("Claudio est à jour.", "info");
        }
      } catch (e) {
        if (manual) onToast(`Vérification impossible : ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [onToast],
  );

  useEffect(() => {
    const first = setTimeout(() => check(false), 8_000);
    const every = setInterval(() => check(false), 6 * 3_600_000);
    const manual = () => check(true);
    window.addEventListener("claudio:check-update", manual);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      window.removeEventListener("claudio:check-update", manual);
    };
  }, [check]);

  const install = async () => {
    if (!update) return;
    let total = 0;
    let got = 0;
    setProgress(0);
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data?.contentLength ?? 0;
        else if (e.event === "Progress") {
          got += e.data?.chunkLength ?? 0;
          if (total) setProgress(got / total);
        }
      });
      // Windows : l'installeur ferme Claudio puis le relance. Ailleurs, on relance nous-mêmes.
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setProgress(null);
      onToast(`Mise à jour impossible : ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <AnimatePresence>
      {update && !dismissed && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          className="glass fixed bottom-5 left-1/2 z-[65] w-[min(440px,92vw)] -translate-x-1/2 rounded-2xl p-4 shadow-2xl"
        >
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-claude/40 to-gemini/40">
              <RefreshCw size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">Claudio {update.version} est disponible</div>
              {update.body && (
                <button onClick={() => setNotes((v) => !v)} className="text-xs text-ink-400 underline-offset-2 hover:underline">
                  {notes ? "Masquer les nouveautés" : "Voir les nouveautés"}
                </button>
              )}
            </div>
            {progress === null && (
              <button onClick={() => setDismissed(true)} className="rounded p-1 text-ink-500 hover:text-ink-100" title="Plus tard">
                <X size={15} />
              </button>
            )}
          </div>
          {notes && update.body && (
            <div className="mt-2 max-h-48 overflow-y-auto rounded-xl bg-black/20 p-3 text-xs">
              <Markdown text={update.body} />
            </div>
          )}
          {progress === null ? (
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setDismissed(true)} className="rounded-lg px-3 py-1.5 text-xs text-ink-300 hover:bg-white/5">
                Plus tard
              </button>
              <button onClick={install} className="inline-flex items-center gap-1.5 rounded-lg bg-claude px-3 py-1.5 text-xs font-semibold text-ink-950">
                <Download size={13} /> Mettre à jour
              </button>
            </div>
          ) : (
            <div className="mt-3">
              <div className="mb-1 flex items-center gap-2 text-xs text-ink-400">
                <Loader2 size={12} className="animate-spin" /> Téléchargement… {Math.round(progress * 100)} %
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
                <motion.div className="h-full bg-gradient-to-r from-claude to-gemini" animate={{ width: `${progress * 100}%` }} />
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
