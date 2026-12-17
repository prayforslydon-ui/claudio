import { useState, type ReactNode } from "react";
import { SlidingPill } from "./SlidingPill";
import { ChevronDown, Columns2, Merge, Rows3 } from "lucide-react";
import type { ViewMode } from "../lib/types";
import { BottomSheet } from "./BottomSheet";

const MODES: { id: ViewMode; label: string; hint: string; icon: typeof Merge }[] = [
  { id: "fusion", label: "Fusion", hint: "une réponse fusionnée", icon: Merge },
  { id: "split", label: "Comparatif", hint: "les deux réponses à faire glisser", icon: Columns2 },
  { id: "stack", label: "Empilé", hint: "l'une sous l'autre", icon: Rows3 },
];

/** Téléphone : une pastille au-dessus de la saisie, qui ouvre les modèles et le mode d'affichage. */
export function ModelModeBar({
  claude,
  gemini,
  mode,
  onMode,
  pickers,
}: {
  claude: string;
  gemini: string;
  mode: ViewMode;
  onMode: (m: ViewMode) => void;
  /** Sélecteurs de modèle en mode liste (ModelPicker inline). */
  pickers: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const current = MODES.find((m) => m.id === mode) ?? MODES[0];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-2 inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-ink-700 bg-ink-900/70 px-3 text-[13px] text-ink-300 active:bg-ink-800"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-claude" />
        <span className="truncate">{claude}</span>
        <span className="text-ink-600">·</span>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-gemini" />
        <span className="truncate">{gemini}</span>
        <span className="text-ink-600">·</span>
        <span className="shrink-0 text-ink-200">{current.label}</span>
        <ChevronDown size={14} className="shrink-0 text-ink-500" />
      </button>

      <BottomSheet open={open} onClose={() => setOpen(false)} title="Affichage">
        <div className="mb-4 grid grid-cols-3 gap-2">
          {MODES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => onMode(id)}
              className={`relative flex min-h-16 flex-col items-center justify-center gap-1.5 rounded-2xl border text-sm transition-colors ${
                mode === id ? "border-transparent text-ink-100" : "border-ink-700 text-ink-400"
              }`}
            >
              {mode === id && (
                <SlidingPill id="mobile-view-mode" className="absolute inset-0 rounded-2xl border border-fusion/60 bg-fusion/10" />
              )}
              <Icon size={18} className="relative" />
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <p className="-mt-2 mb-4 px-2 text-[13px] text-ink-500">{current.hint}</p>
        <div className="px-2 pb-2 text-[13px] font-medium text-ink-400">Modèles</div>
        <div className="flex flex-col gap-3">{pickers}</div>
      </BottomSheet>
    </>
  );
}
