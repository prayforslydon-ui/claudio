import { useEffect, useRef, useState, type ReactNode } from "react";
import { SlidingPill } from "./SlidingPill";
import { Columns2, FoldVertical, Layers, Loader2, Menu, Merge, PanelLeftOpen, PiggyBank, Rows3, SquarePen } from "lucide-react";
import type { ChatStats, ChatSummary, Settings, ViewMode } from "../lib/types";
import { formatMoney, formatTokens } from "../lib/format";

interface Props {
  chat: ChatSummary | null;
  stats: ChatStats | null;
  settings: Settings | null;
  viewMode: ViewMode;
  onViewMode: (m: ViewMode) => void;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onCompact: () => void;
  compacting: boolean;
  canCompact: boolean;
  pickers: ReactNode;
  /** Téléphone : en-tête d'une ligne, façon app Claude (☰ · titre · nouvelle conversation). */
  mobile?: boolean;
  onNew?: () => void;
}

const modes: { id: ViewMode; label: string; icon: typeof Merge }[] = [
  { id: "fusion", label: "Fusion", icon: Merge },
  { id: "split", label: "Comparatif", icon: Columns2 },
  { id: "stack", label: "Empilé", icon: Rows3 },
];

export function ChatHeader(p: Props) {
  if (p.mobile) {
    return (
      <header className="grid h-14 shrink-0 grid-cols-[48px_1fr_48px] items-center border-b border-ink-800/70 px-1">
        <button onClick={p.onOpenSidebar} className="grid h-12 w-12 place-items-center rounded-xl text-ink-300 active:bg-ink-800" aria-label="Conversations">
          <Menu size={22} />
        </button>
        <h1 className="truncate text-center text-[15px] font-medium text-ink-100">{p.chat?.title ?? "Nouvelle conversation"}</h1>
        <button onClick={p.onNew} className="grid h-12 w-12 place-items-center rounded-xl text-ink-300 active:bg-ink-800" aria-label="Nouvelle conversation">
          <SquarePen size={20} />
        </button>
      </header>
    );
  }
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink-800/70 px-3 py-1.5 md:h-12 md:flex-nowrap md:px-4 md:py-0">
      {!p.sidebarOpen && (
        <button onClick={p.onOpenSidebar} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100" title="Afficher la barre latérale">
          <PanelLeftOpen size={17} />
        </button>
      )}
      <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-ink-200">{p.chat?.title ?? "Nouvelle conversation"}</h1>

      <div className="flex items-center gap-0.5">{p.pickers}</div>

      {p.chat && (
        <div className="hidden md:block">
          <CostMeter stats={p.stats} settings={p.settings} />
        </div>
      )}

      {p.chat && (
        <button
          onClick={p.onCompact}
          disabled={!p.canCompact || p.compacting}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-300 transition hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40"
          title="Résumer les anciens échanges avec le modèle léger (garde les 2 derniers intacts) — ou tape /compact [focus]"
        >
          {p.compacting ? <Loader2 size={14} className="animate-spin" /> : <FoldVertical size={14} />}
          <span className="hidden xl:inline">Compacter la session</span>
        </button>
      )}

      <div className="flex items-center rounded-lg bg-ink-850 p-0.5" role="tablist" aria-label="Mode d'affichage">
        {modes.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={p.viewMode === id}
            onClick={() => p.onViewMode(id)}
            className={`relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${
              p.viewMode === id ? "text-ink-100" : "text-ink-400 hover:text-ink-200"
            }`}
            title={label}
          >
            {p.viewMode === id && (
              <SlidingPill id="view-mode-pill" className="absolute inset-0 rounded-md bg-ink-700 shadow-sm" />
            )}
            <Icon size={13} className="relative" />
            <span className="relative hidden lg:inline">{label}</span>
          </button>
        ))}
      </div>
    </header>
  );
}

function Row({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-6 py-1">
      <span className="text-ink-400">{label}</span>
      <span className={`font-mono tabular-nums ${accent ? "text-saver" : "text-ink-100"}`}>{value}</span>
    </div>
  );
}

/** Compteur discret : tokens et coût de la session, économies réalisées (détail au clic). */
function CostMeter({ stats, settings }: { stats: ChatStats | null; settings: Settings | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const s = stats;
  const total = s ? s.input_tokens + s.cache_read_tokens + s.cache_write_tokens + s.output_tokens : 0;
  const saved = s ? s.saved_cache_tokens + s.saved_rtk_tokens + s.saved_fts_tokens + s.saved_compact_tokens : 0;
  const savedUsd = s ? s.saved_cache_usd + s.saved_other_usd : 0;
  // Part économisée par rapport à ce qu'aurait coûté l'entrée sans optimisation.
  const wouldBe = s ? s.input_tokens + s.cache_write_tokens + saved : 0;
  const pct = wouldBe > 0 ? Math.round((saved / wouldBe) * 100) : 0;

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] tabular-nums text-ink-300 transition hover:bg-ink-800"
        title="Consommation et économies de la session"
      >
        <Layers size={13} className="text-ink-500" />
        {formatTokens(total)} tok · {formatMoney(s?.cost_usd ?? 0, settings)}
        {saved > 0 && (
          <span className="inline-flex items-center gap-1 rounded-md bg-saver/15 px-1.5 py-0.5 text-saver">
            <PiggyBank size={12} />−{pct} %
          </span>
        )}
      </button>
      {open && s && (
        <div className="absolute right-0 top-full z-30 mt-2 w-[300px] origin-top-right animate-menu-in rounded-xl border border-ink-700 bg-ink-850 p-4 text-xs shadow-2xl shadow-black/40">
          <div className="mb-1 text-[11px] font-medium text-ink-500">Session ({s.calls} appels)</div>
          <Row label="Entrée (plein tarif)" value={formatTokens(s.input_tokens)} />
          <Row label="Entrée lue du cache" value={formatTokens(s.cache_read_tokens)} />
          <Row label="Écrite en cache" value={formatTokens(s.cache_write_tokens)} />
          <Row label="Sortie" value={formatTokens(s.output_tokens)} />
          <Row label="Coût estimé" value={formatMoney(s.cost_usd, settings)} />
          <div className="my-3 border-t border-ink-700" />
          <div className="mb-1 text-[11px] font-medium text-ink-500">Tokens économisés</div>
          <Row label="Prompt caching" value={formatTokens(s.saved_cache_tokens)} accent />
          <Row label="Compresseur (logs, diffs…)" value={formatTokens(s.saved_rtk_tokens)} accent />
          <Row label="Hors-contexte FTS5" value={formatTokens(s.saved_fts_tokens)} accent />
          <Row label="Compaction" value={formatTokens(s.saved_compact_tokens)} accent />
          <Row label="Économie estimée" value={formatMoney(savedUsd, settings)} accent />
          <p className="mt-3 leading-relaxed text-ink-500">
            Tokens et coûts lus dans les métadonnées <code>usage</code> des API ; les économies hors cache sont estimées (~4 caractères/token). Tarifs modifiables dans les Paramètres.
          </p>
        </div>
      )}
    </div>
  );
}
