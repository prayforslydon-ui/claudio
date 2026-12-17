import { useRef, useState } from "react";
import { SlidingPill } from "./SlidingPill";
import { AlertTriangle, BookPlus, Database, Loader2, Merge, RotateCcw, Shrink, Sparkles, Square } from "lucide-react";
import type { CompressionInfo, Exchange, Source, SourceState, ViewMode } from "../lib/types";
import { formatChars, prettyModel } from "../lib/format";
import { CopyButton, Markdown } from "./Markdown";
import { LogoPulse, ThinkingText } from "./Greeting";

interface Actions {
  onFuse: (id: string) => void;
  onCancel: (id: string) => void;
  onResendRaw: (id: string) => void;
  /** Discussion d'un cours créé par Claudio : range le texte de cette réponse dans le cours (aperçu avant validation). */
  onAddToCourse?: (text: string) => void;
}

/** « Ajouter au cours » sous une réponse terminée (discussion d'un cours créé par Claudio). */
function AddToCourseButton({ ex, state, actions }: { ex: Exchange; state: SourceState; actions: Actions }) {
  if (!actions.onAddToCourse || ex.live || !state.text || state.status === "error") return null;
  return (
    <button
      onClick={() => actions.onAddToCourse?.(state.text)}
      className="mt-3 inline-flex animate-rise-in items-center gap-1.5 rounded-full border border-fusion/35 px-3 py-1.5 text-xs font-medium text-ink-200 transition hover:bg-fusion/10 hover:text-ink-100 max-md:min-h-9"
      title="Ranger cette réponse dans le cours (tu verras les changements avant de valider)"
    >
      <BookPlus size={13} className="text-fusion" /> Ajouter au cours
    </button>
  );
}

const META: Record<Source, { label: string; color: string }> = {
  claude: { label: "Claude", color: "var(--color-claude)" },
  gemini: { label: "Gemini", color: "var(--color-gemini)" },
  fusion: { label: "Fusion", color: "var(--color-fusion)" },
};

// ---------------------------------------------------------------------------
// Message utilisateur
// ---------------------------------------------------------------------------

function CompressionPill({ c, onRaw }: { c: CompressionInfo; onRaw?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-saver/15 px-2 py-0.5 text-[11px] text-saver">
      <Shrink size={11} />
      {c.label} : −{c.saved_pct} % de tokens
      {onRaw && (
        <button onClick={onRaw} className="ml-1 rounded-full px-1.5 underline-offset-2 hover:underline" title="Renvoyer la question avec l'entrée non compressée">
          envoyer en brut
        </button>
      )}
    </span>
  );
}

function UserBubble({ ex, onResendRaw, disabled }: { ex: Exchange; onResendRaw: () => void; disabled: boolean }) {
  const raw = ex.input.has_raw && !disabled ? onResendRaw : undefined;
  return (
    <div className="flex origin-bottom-right animate-bubble-in flex-col items-end gap-2">
      {ex.input.attachments.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {ex.input.attachments.map((a, i) => (
            <div key={i} className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2.5 rounded-xl border border-ink-700 bg-ink-850 py-2 pl-2.5 pr-3 text-xs">
                <span className="mini-sheet" aria-hidden />
                <span className="min-w-0">
                  <span className="block max-w-[220px] truncate text-ink-200">{a.name}</span>
                  <span className="block text-[10.5px] text-ink-500">{formatChars(a.chars)}</span>
                </span>
                {a.offcontext && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-gemini/15 px-1.5 py-0.5 text-[10px] text-gemini" title="Indexé en FTS5 : seuls les extraits pertinents sont envoyés">
                    <Database size={10} /> hors-contexte
                  </span>
                )}
              </div>
              {a.compression && <CompressionPill c={a.compression} onRaw={raw} />}
            </div>
          ))}
        </div>
      )}
      {ex.input.images && ex.input.images.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {ex.input.images.map((src, i) => (
            <img key={i} src={src} alt="Capture" className="max-h-48 rounded-xl border border-ink-700 object-contain shadow-lg" />
          ))}
        </div>
      )}
      {ex.prompt && (
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2.5 text-[15px] leading-relaxed text-ink-100">
          {ex.prompt}
        </div>
      )}
      {ex.input.text_compression && <CompressionPill c={ex.input.text_compression} onRaw={raw} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Corps d'une source
// ---------------------------------------------------------------------------

function StatusDot({ state, color }: { state: SourceState; color: string }) {
  const live = state.status === "streaming" || state.status === "waiting";
  return (
    <span
      className={`inline-block h-2 w-2 rounded-full ${live ? "animate-pulse-soft" : ""}`}
      style={{ background: state.status === "error" ? "#ef4444" : state.status === "idle" ? "var(--color-ink-600)" : color }}
    />
  );
}

function SourceBody({ source, state }: { source: Source; state: SourceState }) {
  if (state.status === "waiting" && !state.text) {
    return (
      <div className="flex items-center gap-2 py-2 text-sm text-ink-400">
        <LogoPulse source={source} />
        {source === "fusion" ? "En attente des deux réponses…" : <ThinkingText source={source} />}
      </div>
    );
  }
  if (state.status === "idle" && !state.text) {
    return <p className="py-2 text-sm text-ink-500">{source === "fusion" ? "Pas encore de fusion pour cet échange." : "Aucune réponse."}</p>;
  }
  const interrupted = state.error === "Interrompu";
  return (
    <div>
      {state.text && <Markdown text={state.text} streaming={state.status === "streaming"} />}
      {state.status === "streaming" && !state.text && (
        <div className="flex items-center gap-2 py-2 text-sm text-ink-400">
          <LogoPulse source={source} /> <ThinkingText source={source} />
        </div>
      )}
      {state.error && (
        <div
          className={`mt-3 flex animate-rise-in items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
            interrupted ? "border-ink-700 bg-ink-850 text-ink-400" : "border-red-500/30 bg-red-500/10 text-red-200"
          }`}
        >
          {!interrupted && <AlertTriangle size={15} className="mt-0.5 shrink-0" />}
          <span className="break-words">{interrupted ? "Génération interrompue." : state.error}</span>
        </div>
      )}
    </div>
  );
}

function modelOf(ex: Exchange, s: Source): string {
  if (s === "claude") return prettyModel(ex.claudeModel);
  if (s === "gemini") return prettyModel(ex.geminiModel);
  return ex.synthesizer ? `via ${prettyModel(ex.synthesizer)}` : "";
}

function canFuse(ex: Exchange) {
  return !ex.live && ex.claude.status === "done" && ex.gemini.status === "done" && !!ex.claude.text && !!ex.gemini.text;
}

function ActionBar({ ex, current, actions }: { ex: Exchange; current?: SourceState; actions: Actions }) {
  return (
    <div className="flex items-center gap-1">
      {current?.text && !ex.live && <CopyButton text={current.text} label="Copier" />}
      {canFuse(ex) && (
        <button
          onClick={() => actions.onFuse(ex.id)}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-400 transition hover:bg-ink-700 hover:text-fusion"
          title={ex.fusion.text ? "Relancer la fusion" : "Fusionner les deux réponses"}
        >
          {ex.fusion.text ? <RotateCcw size={13} /> : <Merge size={13} />}
          {ex.fusion.text ? "Refusionner" : "Fusionner"}
        </button>
      )}
      {ex.live && (
        <button
          onClick={() => actions.onCancel(ex.id)}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-400 transition hover:bg-ink-700 hover:text-ink-100"
        >
          <Square size={11} fill="currentColor" /> Stop
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mode Fusion : réponse fusionnée au centre + onglets discrets vers les sources
// ---------------------------------------------------------------------------

function FusionMessage({ ex, actions }: { ex: Exchange; actions: Actions }) {
  const [picked, setPicked] = useState<Source | null>(null);
  const auto: Source =
    ex.fusion.status !== "idle" || ex.fusion.text ? "fusion" : ex.claude.text || ex.claude.status !== "error" ? "claude" : "gemini";
  const tab = picked ?? auto;
  const state = ex[tab];

  return (
    <div className="animate-rise-in">
      <div className="mb-3 flex items-center gap-1 border-b border-ink-800 max-md:overflow-x-auto max-md:[scrollbar-width:none]">
        {(["fusion", "claude", "gemini"] as Source[]).map((s) => (
          <button
            key={s}
            onClick={() => setPicked(s)}
            className={`relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 border-transparent px-3 py-2 text-xs font-medium transition-colors max-md:min-h-11 max-md:text-[13px] ${
              tab === s ? "text-ink-100" : "text-ink-500 hover:text-ink-300"
            }`}
          >
            {/* Le trait de couleur glisse d'un onglet à l'autre. */}
            {tab === s && (
              <SlidingPill id={`source-tab-${ex.id}`} className="absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full" color={META[s].color} />
            )}
            <StatusDot state={ex[s]} color={META[s].color} />
            {s === "fusion" && <Sparkles size={12} style={{ color: META.fusion.color }} />}
            {META[s].label}
          </button>
        ))}
        <span className="ml-2 hidden truncate text-[11px] text-ink-500 md:inline">{modelOf(ex, tab)}</span>
        <div className="ml-auto">
          <ActionBar ex={ex} current={state} actions={actions} />
        </div>
      </div>
      {ex.statusMessage && <StatusLine message={ex.statusMessage} />}
      <div key={tab} className="animate-rise-in">
        <SourceBody source={tab} state={state} />
      </div>
      <AddToCourseButton ex={ex} state={state} actions={actions} />
    </div>
  );
}

function StatusLine({ message }: { message: string }) {
  return (
    <div className="mb-3 flex animate-rise-in items-center gap-2 text-xs text-ink-400">
      <Loader2 size={12} className="animate-spin" /> {message}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panneaux (modes Comparatif et Empilé)
// ---------------------------------------------------------------------------

function SourcePanel({ ex, source, actions, showActions }: { ex: Exchange; source: Source; actions: Actions; showActions?: boolean }) {
  const state = ex[source];
  const m = META[source];
  return (
    <section className="flex min-w-0 flex-col rounded-2xl border border-ink-800 bg-ink-850/60">
      <header className="flex items-center gap-2 border-b border-ink-800 px-4 py-2.5">
        <StatusDot state={state} color={m.color} />
        <span className="text-xs font-semibold" style={{ color: m.color }}>
          {m.label}
        </span>
        <span className="truncate text-[11px] text-ink-500">{modelOf(ex, source)}</span>
        <div className="ml-auto">
          {showActions ? (
            <ActionBar ex={ex} current={state} actions={actions} />
          ) : (
            state.text && !ex.live && <CopyButton text={state.text} />
          )}
        </div>
      </header>
      <div className="min-w-0 px-5 py-3">
        <SourceBody source={source} state={state} />
        <AddToCourseButton ex={ex} state={state} actions={actions} />
      </div>
    </section>
  );
}

function SplitView({ ex, actions }: { ex: Exchange; actions: Actions }) {
  const showFusion = ex.fusion.status !== "idle" || !!ex.fusion.text;
  // Téléphone : les deux réponses côte à côte deviennent deux cartes qu'on fait glisser.
  const track = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState(0);
  return (
    <div className="flex animate-fade-in flex-col gap-3">
      {ex.statusMessage && <StatusLine message={ex.statusMessage} />}
      <div
        ref={track}
        onScroll={(e) => setSlide(e.currentTarget.scrollLeft > e.currentTarget.clientWidth * 0.4 ? 1 : 0)}
        className="grid grid-cols-1 gap-3 xl:grid-cols-2 max-md:-mx-4 max-md:flex max-md:snap-x max-md:snap-mandatory max-md:overflow-x-auto max-md:scroll-px-4 max-md:px-4 max-md:[scrollbar-width:none]"
      >
        {(["claude", "gemini"] as const).map((src) => (
          <div key={src} className="stagger-in min-w-0 max-md:w-[88%] max-md:shrink-0 max-md:snap-start" style={{ ["--i" as string]: src === "gemini" ? 2 : 0 }}>
            <SourcePanel ex={ex} source={src} actions={actions} />
          </div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-2 md:hidden">
        {(["claude", "gemini"] as const).map((src, i) => (
          <button
            key={src}
            onClick={() => track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: "smooth" })}
            className="flex min-h-8 items-center gap-1.5 px-2 text-[12.5px]"
            style={{ color: slide === i ? META[src].color : "var(--color-ink-500)" }}
          >
            <span className="h-1.5 rounded-full transition-all" style={{ width: slide === i ? 18 : 6, background: "currentColor" }} />
            {META[src].label}
          </button>
        ))}
        <span className="text-[12px] text-ink-500">{slide + 1}/2</span>
      </div>
      {showFusion ? (
        <SourcePanel ex={ex} source="fusion" actions={actions} showActions />
      ) : (
        <div className="flex justify-end">
          <ActionBar ex={ex} actions={actions} />
        </div>
      )}
    </div>
  );
}

function StackView({ ex, actions }: { ex: Exchange; actions: Actions }) {
  return (
    <div className="flex flex-col gap-3">
      {ex.statusMessage && <StatusLine message={ex.statusMessage} />}
      {(["claude", "gemini", "fusion"] as const).map((src, i) => (
        <div key={src} className="stagger-in" style={{ ["--i" as string]: i * 2 }}>
          <SourcePanel ex={ex} source={src} actions={actions} showActions={src === "fusion"} />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function ExchangeView({ ex, mode, actions, anyLive }: { ex: Exchange; mode: ViewMode; actions: Actions; anyLive: boolean }) {
  return (
    <div className="flex flex-col gap-5">
      <UserBubble ex={ex} onResendRaw={() => actions.onResendRaw(ex.id)} disabled={anyLive} />
      {mode === "fusion" && <FusionMessage ex={ex} actions={actions} />}
      {mode === "split" && <SplitView ex={ex} actions={actions} />}
      {mode === "stack" && <StackView ex={ex} actions={actions} />}
    </div>
  );
}
