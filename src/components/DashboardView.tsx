import { useEffect, useRef, useState } from "react";
import { animate, motion } from "motion/react";
import { BookOpen, Brain, CalendarDays, ClipboardList, Flame, Layers3, PiggyBank, Play, Target, TrendingUp, Wallet } from "lucide-react";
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

const DAY_MS = 86_400_000;
const SPINES = ["#7a3b2e", "#2f4d68", "#4b5d39", "#6e4f2a", "#4a3d63", "#81632c", "#365c58", "#6b3048"];

/** Une année de révisions, une case par jour (comme un calendrier de régularité). */
function YearHeatmap({ byDay, today }: { byDay: Map<number, number>; today: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const dow = (ms: number) => (new Date(ms).getUTCDay() + 6) % 7; // lundi = 0
  const start = today - 52 * 7 * DAY_MS - dow(today) * DAY_MS;
  const weeks: number[][] = [];
  for (let d = start; d <= today; d += DAY_MS) {
    if (dow(d) === 0) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  }
  const max = Math.max(1, ...[...byDay.values()]);
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  const total = weeks.flat().reduce((t, d) => t + (byDay.get(d) ?? 0), 0);
  const active = weeks.flat().filter((d) => (byDay.get(d) ?? 0) > 0).length;
  useEffect(() => {
    ref.current?.scrollTo({ left: ref.current.scrollWidth });
  }, []);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="flex items-center gap-2 text-xs font-medium text-ink-400">
          <CalendarDays size={15} className="text-claude" /> Ta régularité sur un an
        </span>
        <span className="ml-auto text-xs text-ink-500">
          <b className="font-semibold tabular-nums text-ink-100">{total.toLocaleString("fr-FR")}</b> cartes révisées · <b className="font-semibold tabular-nums text-ink-100">{active}</b> jours de travail
        </span>
      </div>
      <div ref={ref} className="overflow-x-auto pb-1">
        <div className="flex min-w-[640px] flex-col gap-1">
          <div className="flex gap-[3px] pl-7 text-[10px] text-ink-500" aria-hidden>
            {weeks.map((w, i) => {
              const first = w[0];
              const m = new Date(first).getUTCMonth();
              const prev = i > 0 ? new Date(weeks[i - 1][0]).getUTCMonth() : -1;
              return (
                <span key={i} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
                  {m !== prev && i < weeks.length - 2 ? new Date(first).toLocaleDateString("fr-FR", { month: "short", timeZone: "UTC" }).replace(".", "") : ""}
                </span>
              );
            })}
          </div>
          <div className="flex gap-[3px]">
            <div className="flex w-6 shrink-0 flex-col justify-around text-[9.5px] text-ink-500" aria-hidden>
              {["lun", "", "mer", "", "ven", "", ""].map((l, i) => (
                <span key={i}>{l}</span>
              ))}
            </div>
            {weeks.map((w, i) => (
              <div key={i} className="flex min-w-0 flex-1 flex-col gap-[3px]">
                {w.map((d) => {
                  const n = byDay.get(d) ?? 0;
                  return (
                    <span
                      key={d}
                      className={`heat heat-${level(n)} aspect-square w-full rounded-[3px] ${d === today ? "ring-1 ring-ink-300" : ""}`}
                      title={`${new Date(d).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })} : ${n} carte${n > 1 ? "s" : ""}`}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1.5 text-[10px] text-ink-500" aria-hidden>
        Moins {[0, 1, 2, 3, 4].map((l) => <span key={l} className={`heat heat-${l} h-[10px] w-[10px] rounded-[3px]`} />)} Plus
      </div>
    </div>
  );
}

/** Étagère : un livre par matière, la dorure monte avec la maîtrise. */
function Bookshelf({ subjects }: { subjects: Dashboard["subjects"] }) {
  const [hover, setHover] = useState(0);
  const s = subjects[Math.min(hover, subjects.length - 1)];
  const detail = (x: Dashboard["subjects"][number]) => {
    const m = x.cards ? x.mastered / x.cards : 0;
    return `${Math.round(m * 100)} % maîtrisé · ${x.cards} cartes · ${x.due} à réviser${x.quiz_answers ? ` · QCM ${Math.round((x.quiz_avg ?? 0) * 100)} %` : ""}`;
  };
  return (
    <div>
      <div className="flex min-h-[214px] items-end gap-1.5 overflow-x-auto px-3 pt-4">
        {subjects.map((x, i) => {
          const m = x.cards ? x.mastered / x.cards : 0;
          const width = 46 + Math.min(40, Math.round(Math.sqrt(x.cards) * 5));
          const height = 150 + ((i * 37) % 4) * 12;
          return (
            <motion.button
              key={x.folder_id}
              type="button"
              initial={{ y: 30, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ delay: 0.3 + i * 0.06, type: "spring", stiffness: 180, damping: 18 }}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              aria-label={`${x.name} : ${detail(x)}`}
              className={`book group relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude ${hover === i ? "-translate-y-2" : ""}`}
              style={{ width, height, ["--spine" as string]: SPINES[i % SPINES.length] }}
            >
              <motion.span
                className="book-gilt absolute inset-x-0 bottom-0"
                initial={{ height: 0 }}
                animate={{ height: `${m * 100}%` }}
                transition={{ delay: 0.5 + i * 0.06, duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
              />
              <span className="book-band absolute inset-x-0 top-3" />
              <span className="book-band absolute inset-x-0 bottom-7" />
              <span className="book-title absolute inset-x-0 bottom-9 top-6">{x.name}</span>
              <span className="absolute inset-x-0 bottom-1.5 text-center text-[10px] font-semibold tabular-nums text-[#f3e6d4]/85">{Math.round(m * 100)}%</span>
            </motion.button>
          );
        })}
      </div>
      <div className="shelf-plank" aria-hidden />
      {s && (
        <p className="mt-3 text-sm text-ink-300">
          <span className="font-medium text-ink-100">{s.name}</span> <span className="text-ink-500">— {detail(s)}</span>
        </p>
      )}
    </div>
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

        <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.18 }} className="glass mt-4 rounded-xl p-5">
          <YearHeatmap byDay={byDay} today={today} />
        </motion.div>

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
          {d.subjects.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-500">Crée des dossiers dans la Bibliothèque pour suivre ta progression par matière.</p>
          ) : (
            <Bookshelf subjects={d.subjects} />
          )}
        </motion.div>
      </div>
    </div>
  );
}
