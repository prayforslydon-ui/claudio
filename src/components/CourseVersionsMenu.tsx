import { useEffect, useRef, useState } from "react";
import { History, Loader2, RotateCcw } from "lucide-react";
import type { CourseStatus } from "../lib/types";

const when = (ms: number) => new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Versions d'un cours vivant (barre du document) : revenir à une version en crée une nouvelle. */
export function CourseVersionsMenu({ status, busy, onRestore }: { status: CourseStatus; busy: boolean; onRestore: (n: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (status.kind !== "course" || status.versions.length === 0) return null;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-ink-500 hover:bg-white/5 hover:text-ink-100"
        title="Versions du cours"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <History size={14} />}
        <span className="tabular-nums">v{status.n}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-[300px] origin-top-right animate-menu-in rounded-xl border border-ink-700 bg-ink-850 p-1.5 shadow-2xl shadow-black/40">
          <p className="px-2.5 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">Versions du cours</p>
          <div className="max-h-72 overflow-y-auto">
            {status.versions.map((v) => (
              <div key={v.n} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:bg-white/[0.03]">
                <span className={`w-7 shrink-0 font-mono tabular-nums ${v.n === status.n ? "text-claude" : "text-ink-500"}`}>v{v.n}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ink-100">{v.label || "Sans titre"}</span>
                  <span className="text-[11px] text-ink-500">{when(v.created_at)}</span>
                </span>
                {v.n === status.n ? (
                  <span className="shrink-0 text-[11px] text-ink-500">actuelle</span>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => {
                      setOpen(false);
                      onRestore(v.n);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ink-300 hover:bg-ink-700 hover:text-ink-100 disabled:opacity-40"
                    title="Revenir à cette version (une nouvelle version est créée, rien n'est perdu)"
                  >
                    <RotateCcw size={11} /> Revenir
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
