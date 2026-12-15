import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { chime, localDay, notify } from "../lib/notify";
import type { PomodoroStats, Settings } from "../lib/types";

export type Phase = "idle" | "work" | "short" | "long";

interface Saved {
  phase: Phase;
  /** Fin prévue (ms) quand le minuteur tourne. */
  endsAt: number | null;
  /** Temps restant (ms) quand il est en pause. */
  paused: number | null;
  /** Durée totale de la phase en cours (ms). */
  total: number;
  /** Pomodoros de travail terminés depuis la dernière longue pause. */
  cycle: number;
  label: string | null;
  sessionId: string | null;
  folderId: string | null;
}

const STORE = "claudio.pomodoro";
const IDLE: Saved = { phase: "idle", endsAt: null, paused: null, total: 0, cycle: 0, label: null, sessionId: null, folderId: null };

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? "null") as Saved | null;
    return s?.phase ? { ...IDLE, ...s } : IDLE;
  } catch {
    return IDLE;
  }
}

export interface PomodoroApi {
  phase: Phase;
  running: boolean;
  /** Millisecondes restantes. */
  remaining: number;
  total: number;
  cycle: number;
  cycles: number;
  label: string | null;
  sessionId: string | null;
  stats: PomodoroStats | null;
  start: (opts?: { label?: string | null; sessionId?: string | null; folderId?: string | null; minutes?: number }) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  skip: () => void;
  refreshStats: () => void;
}

const Ctx = createContext<PomodoroApi | null>(null);

export function usePomodoro(): PomodoroApi {
  const c = useContext(Ctx);
  if (!c) throw new Error("PomodoroProvider manquant");
  return c;
}

/**
 * Minuteur Pomodoro global : il continue quand on change de vue, et survit à un rechargement
 * (l'heure de fin est enregistrée). Fin d'une séance de travail : enregistrement + notification.
 */
export function PomodoroProvider({ settings, children }: { settings: Settings | null; children: ReactNode }) {
  const [state, setState] = useState<Saved>(load);
  const [now, setNow] = useState(Date.now());
  const [stats, setStats] = useState<PomodoroStats | null>(null);
  const finishing = useRef(false);

  const work = (settings?.pomodoro_work ?? 25) * 60_000;
  const short = (settings?.pomodoro_short_break ?? 5) * 60_000;
  const long = (settings?.pomodoro_long_break ?? 15) * 60_000;
  const cycles = settings?.pomodoro_cycles ?? 4;

  const save = useCallback((s: Saved) => {
    setState(s);
    try {
      localStorage.setItem(STORE, JSON.stringify(s));
    } catch {
      /* stockage indisponible */
    }
  }, []);

  const refreshStats = useCallback(() => {
    api.pomodoroStats(localDay()).then(setStats).catch(() => {});
  }, []);
  useEffect(refreshStats, [refreshStats]);

  // Tic d'horloge, seulement quand le minuteur tourne.
  useEffect(() => {
    if (!state.endsAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [state.endsAt]);

  // Fin de phase.
  useEffect(() => {
    if (!state.endsAt || now < state.endsAt || finishing.current) return;
    finishing.current = true;
    const s = state;
    (async () => {
      if (s.phase === "work") {
        const minutes = Math.round(s.total / 60_000);
        api
          .logPomodoro(localDay(), minutes, s.label, s.folderId, s.sessionId)
          .then(setStats)
          .catch(() => {});
        const cycle = s.cycle + 1;
        const isLong = cycle >= cycles;
        const pause = isLong ? long : short;
        chime("break");
        notify("Pomodoro terminé 🍅", `${minutes} min de travail${s.label ? ` · ${s.label}` : ""}. Pause de ${Math.round(pause / 60_000)} min.`);
        save({ ...s, phase: isLong ? "long" : "short", total: pause, endsAt: Date.now() + pause, paused: null, cycle: isLong ? 0 : cycle });
      } else {
        chime("work");
        notify("Fin de la pause", "Prêt pour le prochain Pomodoro ?");
        save({ ...IDLE, cycle: s.cycle, label: s.label, sessionId: s.sessionId, folderId: s.folderId });
      }
      finishing.current = false;
    })();
  }, [now, state, cycles, long, short, save]);

  const api_: PomodoroApi = useMemo(() => {
    const remaining = state.endsAt ? Math.max(0, state.endsAt - now) : state.paused ?? (state.phase === "idle" ? work : 0);
    return {
      phase: state.phase,
      running: !!state.endsAt,
      remaining,
      total: state.phase === "idle" ? work : state.total,
      cycle: state.cycle,
      cycles,
      label: state.label,
      sessionId: state.sessionId,
      stats,
      start: (opts) => {
        const total = (opts?.minutes ?? work / 60_000) * 60_000;
        setNow(Date.now());
        save({
          ...state,
          phase: "work",
          total,
          endsAt: Date.now() + total,
          paused: null,
          label: opts?.label ?? state.label,
          sessionId: opts?.sessionId ?? null,
          folderId: opts?.folderId ?? null,
        });
      },
      pause: () => state.endsAt && save({ ...state, paused: Math.max(0, state.endsAt - Date.now()), endsAt: null }),
      resume: () => state.paused != null && (setNow(Date.now()), save({ ...state, endsAt: Date.now() + state.paused, paused: null })),
      stop: () => save({ ...IDLE, cycle: state.cycle }),
      // Passer : travail → pause (sans l'enregistrer comme terminé) ; pause → prêt.
      skip: () => {
        if (state.phase === "work") {
          const cycle = state.cycle + 1;
          const isLong = cycle >= cycles;
          const pause = isLong ? long : short;
          setNow(Date.now());
          save({ ...state, phase: isLong ? "long" : "short", total: pause, endsAt: Date.now() + pause, paused: null, cycle: isLong ? 0 : cycle });
        } else if (state.phase !== "idle") {
          save({ ...IDLE, cycle: state.cycle });
        }
      },
      refreshStats,
    };
  }, [state, now, work, short, long, cycles, stats, save, refreshStats]);

  return <Ctx.Provider value={api_}>{children}</Ctx.Provider>;
}

export function fmtClock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export const PHASE_LABEL: Record<Phase, string> = { idle: "Prêt", work: "Concentration", short: "Pause courte", long: "Longue pause" };
export const PHASE_COLOR: Record<Phase, string> = { idle: "#8f8a81", work: "#d97757", short: "#5fbf8f", long: "#6a9bf4" };
