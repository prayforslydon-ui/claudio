import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Mic, Pause, Play, Square, Download } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { listen } from "../lib/bridge";
import { uuid } from "../lib/format";
import { createUploadQueue, idbStore, startRecorder, type Recorder, type UploadQueue } from "../lib/recorder";
import type { Recording } from "../lib/types";
import { LogoPulse } from "./Greeting";

type Course = { chapter: string; title?: string; markdown: string };

type Step =
  | { s: "checking" }
  | { s: "model"; downloading: boolean; done: number; total: number; error?: string }
  | { s: "ready"; error?: string }
  | { s: "starting" }
  | { s: "recording" }
  | { s: "finishing" }
  | { s: "review"; creating?: { part: number; total: number }; error?: string };

const mb = (n: number) => `${Math.round(n / 1_048_576)}\u00a0Mo`;
const clock = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
};

/**
 * Enregistreur de cours : dictée locale en direct (Whisper sur le PC), puis cours rédigé par l'IA.
 * `resume` : transcription déjà faite (enregistrement interrompu), on passe directement à la relecture.
 */
export function RecorderPanel({
  chapters,
  resume,
  onCourse,
  onClose,
  onActive,
}: {
  chapters: string[];
  resume?: Recording | null;
  onCourse: (course: Course, recordingId: string) => void;
  onClose: () => void;
  onActive?: (on: boolean) => void;
}) {
  const [step, setStep] = useState<Step>(resume ? { s: "review" } : { s: "checking" });
  const [text, setText] = useState(resume?.transcript ?? "");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [paused, setPaused] = useState(false);
  const [pending, setPending] = useState(0);
  const [behind, setBehind] = useState(0);
  const [offline, setOffline] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noWakeLock, setNoWakeLock] = useState(() => typeof navigator === "undefined" || !("wakeLock" in navigator));
  const [storageFull, setStorageFull] = useState<string | null>(null);

  const id = useRef(resume?.id ?? uuid());
  const rec = useRef<Recorder | null>(null);
  const queue = useRef<UploadQueue | null>(null);
  const seq = useRef(0);
  const wake = useRef<WakeLockSentinel | null>(null);
  const transcriptEnd = useRef<HTMLDivElement>(null);

  /** Le texte qui fait foi est celui du PC : une réponse perdue en route ne doit pas faire de trou. */
  const reloadTranscript = async () => {
    const r = await api.recordingGet(id.current).catch(() => null);
    if (r?.transcript) setText(r.transcript);
  };

  // Reprise : des passages restés sur l'appareil partent d'abord, puis relecture.
  useEffect(() => {
    if (!resume) return;
    let cancelled = false;
    (async () => {
      const q = await createUploadQueue(id.current, idbStore(), (n, pcm) => api.recordingChunk(id.current, n, pcm), {
        onText: (t) => t && setText((x) => (x ? `${x} ${t}` : t)),
        onPending: setPending,
        onError: setOffline,
      });
      queue.current = q;
      if (q.pending) {
        setStep({ s: "finishing" });
        await q.flush();
      }
      await reloadTranscript();
      if (!cancelled) setStep({ s: "review" });
    })().catch((e) => setStep({ s: "review", error: errorMessage(e) }));
    return () => {
      cancelled = true;
    };
  }, [resume]);

  // Moteur de dictée présent ?
  useEffect(() => {
    if (resume) return;
    api
      .transcribeModelStatus()
      .then((m) => setStep(m[m.active] ? { s: "ready" } : { s: "model", downloading: false, done: 0, total: 0 }))
      .catch((e) => setStep({ s: "ready", error: errorMessage(e) }));
  }, [resume]);

  // Progression des téléchargements et de la rédaction ; bascule sur le modèle rapide.
  useEffect(() => {
    const offs = [
      listen<{ done: number; total: number }>("claudio:model-progress", (e) =>
        setStep((st) => (st.s === "model" ? { ...st, done: e.payload.done, total: e.payload.total } : st)),
      ),
      listen<{ id: string; part: number; total: number }>("claudio:course-progress", (e) => {
        if (e.payload.id !== id.current) return;
        setStep((st) => (st.s === "review" ? { ...st, creating: { part: e.payload.part, total: e.payload.total } } : st));
      }),
      listen("claudio:transcribe-downgrade", () =>
        setNotice("Ton PC ne suivait pas le direct : la dictée passe sur le moteur rapide (un peu moins précis, l'IA corrigera)."),
      ),
    ];
    return () => offs.forEach((p) => p.then((off) => off()));
  }, []);

  // Signale à l'app qu'un enregistrement tourne (pastille visible depuis les autres écrans).
  const active = step.s === "starting" || step.s === "recording" || step.s === "finishing";
  useEffect(() => {
    onActive?.(active);
  }, [active, onActive]);
  useEffect(() => () => onActive?.(false), [onActive]);

  // Chrono
  useEffect(() => {
    if (step.s !== "recording" || paused) return;
    const t = setInterval(() => setElapsed((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [step.s, paused]);

  // Le navigateur libère le verrou d'écran quand l'app passe en arrière-plan : on le redemande au retour.
  useEffect(() => {
    if (step.s !== "recording") return;
    const again = () => {
      if (document.visibilityState === "visible" && "wakeLock" in navigator)
        navigator.wakeLock.request("screen").then((w) => (wake.current = w), () => setNoWakeLock(true));
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [step.s]);

  // Le texte qui arrive reste visible
  useEffect(() => {
    if (step.s === "recording" || step.s === "finishing") transcriptEnd.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [text, step.s]);

  // Libère le micro si le panneau se ferme en cours de route
  useEffect(
    () => () => {
      rec.current?.stop();
      queue.current?.stop();
      wake.current?.release().catch(() => {});
    },
    [],
  );

  const download = async () => {
    setStep({ s: "model", downloading: true, done: 0, total: 0 });
    try {
      const m = await api.transcribeModelStatus();
      await api.transcribeModelDownload(m.active);
      setStep({ s: "ready" });
    } catch (e) {
      setStep({ s: "model", downloading: false, done: 0, total: 0, error: errorMessage(e) });
    }
  };

  const start = async () => {
    if (step.s !== "ready") return;
    setStep({ s: "starting" });
    try {
      // Le micro d'abord : il doit démarrer pendant l'appui, et rien n'est créé sur le PC s'il est refusé.
      rec.current = await startRecorder({
        onChunk: (pcm) => void queue.current?.push(seq.current++, pcm),
        onLevel: setLevel,
      });
      queue.current = await createUploadQueue(id.current, idbStore(), (n, pcm) => api.recordingChunk(id.current, n, pcm), {
        onText: (t, b) => {
          setOffline(null);
          setBehind(b);
          if (t) setText((x) => (x ? `${x} ${t}` : t));
        },
        onPending: setPending,
        onError: setOffline,
        onStorageError: setStorageFull,
      });
      await api.recordingStart(id.current).catch((e) => setOffline(errorMessage(e))); // hors connexion : on enregistre quand même
      try {
        wake.current = await navigator.wakeLock.request("screen");
      } catch {
        setNoWakeLock(true);
      }
      setStep({ s: "recording" });
    } catch (e) {
      await rec.current?.stop();
      rec.current = null;
      queue.current?.stop();
      setStep({ s: "ready", error: errorMessage(e) });
    }
  };

  const togglePause = () => {
    if (!rec.current) return;
    if (rec.current.paused) rec.current.resume();
    else rec.current.pause();
    setPaused(rec.current.paused);
  };

  const finish = async () => {
    setStep({ s: "finishing" });
    await rec.current?.stop();
    rec.current = null;
    wake.current?.release().catch(() => {});
    await queue.current?.flush();
    await api.recordingFinish(id.current).catch(() => {});
    await reloadTranscript();
    setStep({ s: "review" });
  };

  const create = async () => {
    if (!text.trim()) return setStep({ s: "review", error: "La transcription est vide." });
    setStep({ s: "review", creating: { part: 0, total: 0 } });
    try {
      onCourse(await api.lectureToCourse(id.current, text, chapters), id.current);
    } catch (e) {
      // Le texte (avec tes corrections) est déjà enregistré sur le PC : « Réessayer » repart de lui.
      setStep({ s: "review", error: errorMessage(e) });
    }
  };

  const busy = step.s === "review" && !!step.creating;

  return (
    <div className="glass mb-6 animate-rise-in rounded-2xl p-4" role="region" aria-label="Enregistreur de cours">
      <div className="mb-3 flex items-center gap-2">
        <Mic size={16} className="text-claude" aria-hidden />
        <h2 className="text-sm font-medium text-ink-100">Enregistrer le cours</h2>
        {(step.s === "checking" || step.s === "model" || step.s === "ready" || (step.s === "review" && !busy)) && (
          <button onClick={onClose} className="ml-auto rounded-lg px-2.5 py-1 text-xs text-ink-400 hover:bg-ink-700 hover:text-ink-100 max-md:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
            Fermer
          </button>
        )}
      </div>

      {step.s === "checking" && (
        <p className="flex items-center gap-2 text-sm text-ink-400">
          <LogoPulse size={16} /> Vérification du moteur de dictée…
        </p>
      )}

      {step.s === "model" && (
        <div className="animate-rise-in space-y-3">
          <p className="text-sm text-ink-300">
            La dictée tourne sur ton PC, sans internet ni IA en ligne. Il faut d'abord télécharger le moteur une fois (≈ 470 Mo).
          </p>
          {step.downloading ? (
            <div>
              <div className="h-2 overflow-hidden rounded-full bg-ink-800" role="progressbar" aria-label="Téléchargement du moteur" aria-valuemin={0} aria-valuemax={step.total || 1} aria-valuenow={step.done}>
                <div className="h-full rounded-full bg-claude transition-all" style={{ width: step.total ? `${(step.done / step.total) * 100}%` : "4%" }} />
              </div>
              <p className="mt-1 font-mono text-xs text-ink-500">{step.total ? `${mb(step.done)} / ${mb(step.total)}` : "Connexion…"}</p>
            </div>
          ) : (
            <button onClick={download} className="inline-flex items-center gap-2 rounded-xl bg-claude px-4 py-2 text-sm font-medium text-ink-950 hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-100 max-md:min-h-11">
              <Download size={15} /> {step.error ? "Réessayer le téléchargement" : "Télécharger le moteur de dictée"}
            </button>
          )}
          {step.error && <ErrorLine text={step.error} />}
        </div>
      )}

      {step.s === "starting" && (
        <p className="flex items-center gap-2 text-sm text-ink-300" aria-live="polite">
          <LogoPulse size={16} /> Démarrage du micro…
        </p>
      )}

      {step.s === "ready" && (
        <div className="animate-rise-in space-y-3">
          <p className="text-sm text-ink-300">Le texte s'affiche au fil du cours (toutes les 20 s environ). À la fin, l'IA corrige et rédige le cours complet.</p>
          <p className="text-xs text-ink-500">Garde l'écran allumé et Claudio ouvert sur le PC. L'audio n'est jamais conservé.</p>
          {noWakeLock && <p className="text-xs text-amber-300">Cet appareil ne peut pas forcer l'écran à rester allumé : règle la mise en veille sur « jamais » pendant le cours.</p>}
          <button onClick={start} className="inline-flex items-center gap-2 rounded-xl bg-claude px-4 py-2 text-sm font-medium text-ink-950 hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-100 max-md:min-h-12 max-md:w-full max-md:justify-center">
            <Mic size={15} /> Démarrer l'enregistrement
          </button>
          {step.error && <ErrorLine text={step.error} />}
        </div>
      )}

      {(step.s === "recording" || step.s === "finishing") && (
        <div className="animate-rise-in space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="relative grid h-2.5 w-2.5 place-items-center" aria-hidden>
              {/* Onde qui s'élargit autour du point rouge tant que le micro écoute. */}
              {!paused && <span className="absolute inset-0 animate-ping rounded-full bg-red-400/50 motion-reduce:hidden" />}
              <span className={`h-2.5 w-2.5 rounded-full ${paused ? "bg-ink-500" : "animate-pulse-soft bg-red-400 motion-reduce:animate-none"}`} />
            </span>
            <span className="font-mono text-lg tabular-nums text-ink-100" aria-label="Durée enregistrée">
              {clock(elapsed)}
            </span>
            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-800" aria-hidden>
              <div className="h-full origin-left rounded-full bg-claude transition-transform duration-100 motion-reduce:transition-none" style={{ transform: `scaleX(${Math.min(1, level * 4)})` }} />
            </div>
            {step.s === "recording" && (
              <div className="ml-auto flex gap-2 max-md:w-full">
                <button onClick={togglePause} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-sm text-ink-100 hover:bg-white/5 max-md:min-h-11 max-md:flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                  {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? "Reprendre" : "Pause"}
                </button>
                <button onClick={finish} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-ink-100 px-3 py-2 text-sm font-medium text-ink-950 hover:bg-white max-md:min-h-11 max-md:flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                  <Square size={12} fill="currentColor" /> Terminer
                </button>
              </div>
            )}
          </div>

          <div className="max-h-[38vh] overflow-y-auto rounded-xl bg-ink-900/60 p-3 font-serif text-[15px] leading-relaxed text-ink-200" aria-live="polite">
            {text || <span className="font-sans text-sm text-ink-500">Le premier passage arrive après ~20 s de parole…</span>}
            <div ref={transcriptEnd} />
          </div>

          <div className="space-y-1 text-xs" aria-live="polite">
            {step.s === "finishing" && (
              <p className="flex items-center gap-2 text-ink-300">
                <LogoPulse size={14} /> Transcription des derniers passages{pending ? ` (${pending} en attente)` : ""}…
              </p>
            )}
            {pending > 0 && offline && <p className="text-amber-300">PC injoignable : {pending} passages gardés sur l'appareil, ils partiront dès que la connexion revient.</p>}
            {(behind > 1 || (pending > 1 && !offline)) && <p className="text-amber-300">La transcription prend un peu de retard sur le cours, elle rattrapera.</p>}
            {storageFull && <p className="text-red-300" role="alert">Stockage de l'appareil plein : les passages partent quand même, mais ne survivraient pas à une fermeture de l'app. {storageFull}</p>}
            {notice && <p className="text-ink-400">{notice}</p>}
            {noWakeLock && <p className="text-ink-500">Cet appareil ne peut pas forcer l'écran à rester allumé : évite qu'il se verrouille pendant le cours.</p>}
            {step.s === "finishing" && offline && (
              <button onClick={onClose} className="mt-1 rounded-lg border border-white/10 px-3 py-1.5 text-sm text-ink-100 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude max-md:min-h-10">
                Finir plus tard (les passages partiront quand le PC sera joignable)
              </button>
            )}
          </div>
        </div>
      )}

      {step.s === "review" && (
        <div className="animate-rise-in space-y-3">
          <label className="block text-xs text-ink-400">
            Transcription (tu peux corriger avant de créer le cours)
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={busy}
              name="transcript"
              className="mt-1 block h-56 w-full resize-y rounded-xl bg-ink-900 p-3 font-serif text-[15px] leading-relaxed text-ink-100 outline-none ring-1 ring-ink-700 focus:ring-claude disabled:opacity-60"
            />
          </label>
          {busy ? (
            <p className="flex items-center gap-2 text-sm text-ink-200" aria-live="polite">
              <LogoPulse size={16} />
              {step.creating!.total ? (step.creating!.part === 0 ? "Repérage du chapitre…" : `Rédaction du cours, partie ${step.creating!.part}/${step.creating!.total}…`) : "Envoi à l'IA…"}
            </p>
          ) : (
            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  api.recordingUpdate(id.current, text).catch(() => {}); // garde tes corrections pour plus tard
                  onClose();
                }}
                className="rounded-lg px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-700 max-md:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude"
              >
                Plus tard
              </button>
              <button onClick={create} className="rounded-lg bg-claude px-4 py-1.5 text-sm font-medium text-ink-950 hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-100 max-md:min-h-11 max-md:flex-1">
                {step.error ? "Réessayer" : "Créer le cours"}
              </button>
            </div>
          )}
          {step.error && <ErrorLine text={step.error} />}
        </div>
      )}
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 text-sm text-red-300" role="alert">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {text}
    </p>
  );
}
