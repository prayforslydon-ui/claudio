import { useEffect } from "react";
import { motion } from "motion/react";
import { BookPlus, Loader2, X } from "lucide-react";
import { Markdown } from "./Markdown";
import { LogoPulse } from "./Greeting";
import type { CourseProposal } from "../lib/types";

/** État de la fenêtre « Changements proposés » (piloté par App). */
export type CourseDialogState =
  | { step: "thinking"; title: string }
  | { step: "ready"; title: string; proposal: CourseProposal }
  | { step: "saving"; title: string; proposal: CourseProposal }
  | { step: "error"; title: string; message: string; proposal?: CourseProposal };

/** Extrait d'un bloc de contexte : on ne garde que la fin, pour situer sans encombrer. */
function tail(md: string) {
  const lines = md.split("\n");
  return lines.length > 4 ? lines.slice(-4).join("\n") : md;
}

export function CourseChangesDialog({ state, onApply, onClose }: { state: CourseDialogState; onApply: () => void; onClose: () => void }) {
  const busy = state.step === "saving";
  const proposal = state.step === "ready" || state.step === "saving" ? state.proposal : state.step === "error" ? state.proposal : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm sm:p-6"
      onMouseDown={(e) => !busy && e.target === e.currentTarget && onClose()}
    >
      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ type: "spring", stiffness: 340, damping: 30 }}
        className="safe-area flex h-full w-full max-w-2xl flex-col overflow-hidden border-ink-700 bg-ink-850 shadow-2xl sm:h-auto sm:max-h-[86vh] sm:rounded-2xl sm:border"
        role="dialog"
        aria-label="Changements proposés pour le cours"
      >
        <div className="flex items-center gap-3 border-b border-ink-700 px-5 py-3.5">
          <BookPlus size={18} className="shrink-0 text-fusion" />
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold">Ajouter au cours</h2>
            <p className="truncate text-xs text-ink-400">{proposal ? proposal.label : state.title}</p>
          </div>
          {!busy && (
            <button onClick={onClose} aria-label="Fermer" className="touch-target ml-auto rounded-md p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100">
              <X size={17} />
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {state.step === "thinking" && (
            <div className="flex animate-rise-in flex-col items-center gap-3 py-12 text-center">
              <LogoPulse size={30} />
              <p className="text-sm text-ink-200">L'IA cherche où ranger ce contenu dans ton cours…</p>
              <p className="text-xs text-ink-500">Rien n'est modifié tant que tu n'as pas validé.</p>
            </div>
          )}

          {state.step === "error" && (
            <p className="animate-rise-in rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{state.message}</p>
          )}

          {proposal && state.step !== "error" && (
            <div className="space-y-4">
              <p className="text-xs text-ink-400">
                {proposal.changes.length === 1 ? "1 changement" : `${proposal.changes.length} changements`} — le reste du cours ne bouge pas.
              </p>
              {proposal.changes.map((c, i) => (
                <section key={i} className="stagger-in overflow-hidden rounded-xl border border-ink-700" style={{ ["--i" as string]: i }}>
                  {c.context && (
                    <div className="max-h-28 overflow-hidden border-b border-ink-800 bg-ink-900/60 px-4 py-2 text-[13px] opacity-55 [mask-image:linear-gradient(to_bottom,transparent,black_45%)]">
                      <Markdown text={tail(c.context)} />
                    </div>
                  )}
                  {c.kind === "replace" && c.before && (
                    <div className="border-b border-ink-800 bg-red-500/[0.07] px-4 py-2 text-[13.5px]">
                      <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-red-300">Avant</span>
                      <div className="line-through decoration-red-400/50 opacity-80">
                        <Markdown text={c.before} />
                      </div>
                    </div>
                  )}
                  <div className="border-l-2 border-saver bg-saver/[0.07] px-4 py-2 text-[14px]">
                    <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-saver">{c.kind === "replace" ? "Après" : "Ajout"}</span>
                    <Markdown text={c.after} />
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-ink-700 px-5 py-3">
          <span className="hidden text-[11.5px] text-ink-500 sm:block">Une nouvelle version est créée : tu peux toujours revenir en arrière.</span>
          <button onClick={onClose} disabled={busy} className="ml-auto rounded-lg px-4 py-2 text-sm text-ink-300 hover:bg-ink-700 disabled:opacity-40 max-md:min-h-11">
            Annuler
          </button>
          <button
            onClick={onApply}
            disabled={state.step !== "ready"}
            className="inline-flex items-center gap-2 rounded-lg bg-claude px-4 py-2 text-sm font-medium text-ink-950 hover:brightness-110 disabled:opacity-40 max-md:min-h-11"
          >
            {state.step === "saving" ? <Loader2 size={15} className="animate-spin" /> : <BookPlus size={15} />}
            Appliquer
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
