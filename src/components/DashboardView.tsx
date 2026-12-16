import { useEffect, useState } from "react";
import { animate, motion } from "motion/react";
import { BookOpen, Brain, ClipboardList, Flame, Layers3, PiggyBank, Play, Target, TrendingUp, Wallet } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import type { Dashboard, Settings } from "../lib/types";
import { formatMoney, formatTokens } from "../lib/format";

function CountUp({ value, decimals = 0, suffix = "" }: { value: number; decimals?: number; suffix?: string }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const ctl = animate(0, value, { duration: 1.1, ease: [0.22, 1, 0.36, 1], onUpdate: setV });
    return () => ctl.stop();
  }, [value]);
  return (
    <>
      {v.toLocaleString("fr-FR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}
      {suffix}
    </>
  );
}

function Tile({ icon: Icon, label, value, sub, color, delay, decimals, suffix }: { icon: typeof Flame; label: string; value: number; sub?: string; color: string; delay: number; decimals?: number; suffix?: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 14, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay, type: "spring", stiffness: 220, damping: 22 }}
      className="glass relative overflow-hidden rounded-xl p-4 md:p-5"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-ink-400">
        <Icon size={15} style={{ color }} /> {label}
      </div>
      <div className="mt-3 text-2xl font-semibold tabular-nums tracking-tight text-ink-100 md:text-[32px]">
        <CountUp value={value} decimals={decimals} suffix={suffix} />
      </div>
      {sub && <div className="mt-1 text-xs text-ink-500">{sub}</div>}
    </motion.div>
  );
}

export function DashboardView({ settings, onReview, onToast }: { settings: Settings | null; onReview: () => void; onToast: (m: string) => void }) {
  const [d, setD] = useState<Dashboard | null>(null);

  useEffect(() => {
    api.dashboard().then(setD).catch((e) => onToast(errorMessage(e)));
  }, [onToast]);

  if (!d) {
    return (
      <div className="grid flex-1 grid-cols-2 content-start gap-3 p-4 md:grid-cols-4 md:gap-4 md:p-8">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="skeleton h-32 rounded-xl" />
        ))}
      </div>
    );
  }

  const DAY = 86_400_000;
  const today = Date.now() - (Date.now() % DAY);
  const days = Array.from({ length: 30 }, (_, i) => today - (29 - i) * DAY);
  const byDay = new Map(d.reviews_by_day);
  const maxDay = Math.max(1, ...days.map((x) => byDay.get(x) ?? 0));
  const total30 = days.reduce((t, x) => t + (byDay.get(x) ?? 0), 0);
  const activeDays = days.filter((x) => (byDay.get(x) ?? 0) > 0).length;
  const dayLabel = (x: number) => new Date(x).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  const u = d.usage;
  const saved = u.saved_cache_tokens + u.saved_rtk_tokens + u.saved_fts_tokens + u.saved_compact_tokens;

  return (
    <div className="min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-6xl 2xl:max-w-[1500px] px-4 py-5 md:px-8 md:py-8">
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="mb-5 flex flex-wrap items-end gap-4 md:mb-7">
          <div className="min-w-0 flex-1">
            <h1 className="font-serif text-2xl md:text-3xl">Tableau de bord</h1>
            <p className="mt-1 text-sm text-ink-400">
              {d.cards_due > 0 ? `${d.cards_due} carte${d.cards_due > 1 ? "s" : ""} t'attendent aujourd'hui.` : "Tu es à jour dans tes révisions. 🎉"}
            </p>
          </div>
          {d.cards_due > 0 && (
            <motion.button whileTap={{ scale: 0.97 }} onClick={onReview} className="inline-flex items-center justify-center gap-2 max-md:min-h-12 max-md:w-full rounded-xl bg-claude px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:brightness-110">
              <Play size={15} fill="currentColor" /> Réviser maintenant
            </motion.button>
          )}
        </motion.div>

        <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
          <Tile icon={Layers3} label="À réviser aujourd'hui" value={d.cards_due} sub={`${d.cards_new} nouvelles en attente`} color="var(--color-claude)" delay={0} />
          <Tile icon={Flame} label="Série en cours" value={d.streak_days} suffix=" j" sub={`${d.reviews_today} révisions aujourd'hui`} color="#fb923c" delay={0.05} />
          <Tile icon={Target} label="Rétention (30 j)" value={(d.retention_30d ?? 0) * 100} suffix=" %" sub="cartes en révision réussies" color="var(--color-saver)" delay={0.1} />
          <Tile icon={ClipboardList} label="Réussite aux QCM" value={(d.quiz_avg ?? 0) * 100} suffix=" %" sub={`${d.quiz_answers} réponses · ${d.missed} à revoir`} color="var(--color-gemini)" delay={0.15} />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }} className="glass rounded-xl p-5 lg:col-span-2">
            <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="flex items-center gap-2 text-xs font-medium text-ink-400">
                <TrendingUp size={15} className="text-claude" /> Révisions sur 30 jours
              </span>
              {total30 > 0 && (
                <span className="ml-auto text-xs text-ink-500">
                  <b className="font-semibold tabular-nums text-ink-100">{total30}</b> cartes · {activeDays} jour{activeDays > 1 ? "s" : ""} actif{activeDays > 1 ? "s" : ""} · <span className="tabular-nums">{Math.round(total30 / 30)}</span>/jour en moyenne
                </span>
              )}
            </div>
            <div className="relative">
              <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-white/[0.07]" aria-hidden />
              <span className="pointer-events-none absolute -top-2 right-0 bg-ink-800 pl-1.5 text-[10px] tabular-nums text-ink-500" aria-hidden>
                {total30 > 0 ? maxDay : ""}
              </span>
              <div className="flex h-36 items-end gap-[3px]">
                {days.map((day, i) => {
                  const n = byDay.get(day) ?? 0;
                  const isToday = i === days.length - 1;
                  return (
                    <div key={day} className="group relative flex h-full flex-1 items-end">
                      <motion.div
                        initial={{ height: 0 }}
                        animate={{ height: n ? `${Math.max(4, (n / maxDay) * 100)}%` : "3px" }}
                        transition={{ delay: 0.25 + i * 0.015, type: "spring", stiffness: 140, damping: 18 }}
                        className={`w-full rounded-t-[4px] transition-colors ${n ? (isToday ? "bg-claude" : "bg-claude/70 group-hover:bg-claude") : isToday ? "rounded-[2px] bg-claude/40" : "rounded-[2px] bg-white/[0.07]"}`}
                      />
                      <span className="pointer-events-none absolute -top-7 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-md border border-white/10 bg-ink-700 px-1.5 py-0.5 text-[10px] text-ink-100 opacity-0 shadow-lg group-hover:opacity-100 [@media(hover:none)]:hidden">
                        {dayLabel(day)} · {n} carte{n > 1 ? "s" : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
              {total30 === 0 && (
                <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-ink-500">Aucune révision ces 30 derniers jours. Ta première séance apparaîtra ici.</p>
              )}
              <div className="mt-2 flex justify-between border-t border-white/[0.06] pt-1.5 text-[10px] tabular-nums text-ink-500" aria-hidden>
                <span>{dayLabel(days[0])}</span>
                <span>{dayLabel(days[15])}</span>
                <span className="text-ink-300">Aujourd'hui</span>
              </div>
            </div>
          </motion.div>

          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 }} className="glass rounded-xl p-5">
            <div className="mb-4 flex items-center gap-2 text-xs font-medium text-ink-400">
              <Wallet size={15} className="text-saver" /> Consommation IA (total)
            </div>
            <div className="text-3xl font-semibold">{formatMoney(u.cost_usd, settings)}</div>
            <div className="mt-1 text-xs text-ink-500">
              {formatTokens(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens + u.output_tokens)} tokens · {u.calls} appels
            </div>
            {(settings?.claude_backend === "cli" || settings?.gemini_backend === "cli") && (
              <div className="mt-2 rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ink-400">Les appels via abonnement ne sont pas facturés à l'usage.</div>
            )}
            <div className="mt-4 flex items-center gap-2 rounded-xl bg-saver/10 px-3 py-2 text-sm text-saver">
              <PiggyBank size={16} /> {formatTokens(saved)} tokens économisés · {formatMoney(u.saved_cache_usd + u.saved_other_usd, settings)}
            </div>
          </motion.div>
        </div>

        <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="glass mt-4 rounded-xl p-5">
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs font-medium text-ink-400">
            <Brain size={15} className="text-claude" /> Progression par matière
            <span className="ml-auto flex flex-wrap justify-end gap-x-3 text-[11px]">
              <span className="flex items-center gap-1">
                <BookOpen size={12} /> {d.pdfs} polys
              </span>
              <span>{d.notes} fiches</span>
              <span>{d.cards_total} cartes</span>
            </span>
          </div>
          {d.subjects.length === 0 && <p className="py-6 text-center text-sm text-ink-500">Crée des dossiers dans la Bibliothèque pour suivre ta progression par matière.</p>}
          <div className="space-y-3">
            {d.subjects.map((s, i) => {
              const mastery = s.cards ? s.mastered / s.cards : 0;
              return (
                <div key={s.folder_id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 text-sm md:grid-cols-[180px_1fr_auto] md:gap-4">
                  <span className="truncate text-ink-200">{s.name}</span>
                  <div className="h-2.5 overflow-hidden rounded-full bg-ink-800 max-md:order-last max-md:col-span-2">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${mastery * 100}%` }}
                      transition={{ delay: 0.35 + i * 0.05, duration: 0.9, ease: "easeOut" }}
                      className="h-full rounded-full bg-saver"
                    />
                  </div>
                  <span className="text-right text-[12px] text-ink-500 md:w-64 md:text-[11px]">
                    {Math.round(mastery * 100)} % maîtrisé · {s.due} à réviser{s.quiz_answers ? ` · QCM ${Math.round((s.quiz_avg ?? 0) * 100)} %` : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </motion.div>
      </div>
    </div>
  );
}
