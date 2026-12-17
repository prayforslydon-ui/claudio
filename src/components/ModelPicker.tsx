import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, RefreshCw } from "lucide-react";
import type { ModelInfo, Provider } from "../lib/types";
import { prettyModel } from "../lib/format";

/** Modèles mis en avant en tête de liste (s'ils sont disponibles pour la clé, ou si la liste n'a pas pu être chargée). */
const FEATURED: Record<Provider, { id: string; hint: string }[]> = {
  claude: [
    { id: "claude-opus-5-5", hint: "le plus puissant" },
    { id: "claude-sonnet-5-5", hint: "équilibré" },
    { id: "claude-haiku-5-5", hint: "rapide, économique" },
  ],
  gemini: [
    { id: "gemini-4-carbon", hint: "raisonnement profond" },
    { id: "gemini-4-neon", hint: "analyse poussée" },
    { id: "gemini-4-hydrogen", hint: "rapide, usage courant" },
    { id: "gemini-3.5-flash", hint: "génération précédente" },
  ],
};

interface Props {
  provider: Provider;
  value: string;
  models: ModelInfo[];
  hasKey: boolean;
  loading: boolean;
  onChange: (id: string) => void;
  onRefresh: () => void;
  /** Liste affichée directement (dans un panneau du bas sur téléphone), sans bouton ni menu déroulant. */
  inline?: boolean;
}

export function ModelPicker({ provider, value, models, hasKey, loading, onChange, onRefresh, inline = false }: Props) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const color = provider === "claude" ? "var(--color-claude)" : "var(--color-gemini)";

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const names = useMemo(() => new Map(models.map((m) => [m.id, m.display_name])), [models]);
  const label = (id: string) => names.get(id) ?? prettyModel(id);

  const featured = FEATURED[provider].filter((f) => models.length === 0 || names.has(f.id));
  const featuredIds = new Set(featured.map((f) => f.id));
  const q = filter.trim().toLowerCase();
  const others = models.filter((m) => !featuredIds.has(m.id) && (!q || m.id.includes(q) || m.display_name.toLowerCase().includes(q)));

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    setFilter("");
  };

  const Item = ({ id, hint }: { id: string; hint?: string }) => (
    <button
      onClick={() => pick(id)}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left transition hover:bg-ink-700 ${inline ? "min-h-11 text-[15px]" : "py-1.5 text-[13px]"} ${id === value ? "text-ink-100" : "text-ink-300"}`}
    >
      <span className="flex-1 truncate">{label(id)}</span>
      {hint && <span className="text-[11px] text-ink-500">{hint}</span>}
      {id === value && <Check size={13} style={{ color }} />}
    </button>
  );

  return (
    <div className="relative" ref={ref}>
      {!inline && (
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition hover:bg-ink-800"
        title={`Modèle ${provider === "claude" ? "Claude" : "Gemini"} utilisé pour les prochains messages`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${hasKey ? "" : "opacity-30"}`} style={{ background: color }} />
        <span className="max-w-[150px] truncate text-ink-200">{label(value)}</span>
        <ChevronDown size={12} className="text-ink-500" />
      </button>
      )}

      {(open || inline) && (
        <div className={inline ? "rounded-2xl bg-ink-850 p-1.5" : "absolute right-0 top-full z-40 mt-2 w-[290px] origin-top-right animate-menu-in rounded-xl border border-ink-700 bg-ink-850 p-1.5 shadow-2xl shadow-black/40"}>
          <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color }}>
              {provider === "claude" ? "Claude" : "Gemini"}
            </span>
            <button onClick={onRefresh} disabled={!hasKey || loading} className="ml-auto rounded p-1 text-ink-500 hover:text-ink-100 disabled:opacity-40" title="Recharger la liste depuis l'API">
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            </button>
          </div>

          {featured.map((f) => (
            <Item key={f.id} id={f.id} hint={f.hint} />
          ))}

          {models.length > 0 && (
            <>
              <div className="mx-2 my-1.5 border-t border-ink-700" />
              <input
                autoFocus={!inline}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filtrer tous les modèles…"
                className="mb-1 w-full rounded-md bg-ink-900 px-2.5 py-1.5 text-xs placeholder:text-ink-500 focus:outline-none"
              />
              <div className="max-h-56 overflow-y-auto">
                {others.map((m) => (
                  <Item key={m.id} id={m.id} />
                ))}
                {others.length === 0 && <p className="px-2.5 py-2 text-xs text-ink-500">Aucun autre modèle.</p>}
              </div>
            </>
          )}

          <div className="mx-2 my-1.5 border-t border-ink-700" />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const id = new FormData(e.currentTarget).get("custom")?.toString().trim();
              if (id) pick(id);
            }}
            className="px-1 pb-1"
          >
            <input
              name="custom"
              placeholder="Autre id de modèle + Entrée"
              className="w-full rounded-md bg-ink-900 px-2.5 py-1.5 font-mono text-[11px] placeholder:font-sans placeholder:text-ink-500 focus:outline-none"
            />
          </form>
          {!hasKey && <p className="px-2.5 pb-1 text-[11px] text-ink-500">Ajoute une clé API pour charger la liste complète.</p>}
        </div>
      )}
    </div>
  );
}
