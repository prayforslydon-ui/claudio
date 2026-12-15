import { motion } from "motion/react";
import { BookOpen, CalendarClock, GraduationCap, LayoutDashboard, MessagesSquare, Settings } from "lucide-react";
import type { AppView } from "../lib/types";
import logo from "../assets/logo.png";

const ITEMS: { id: AppView; label: string; icon: typeof BookOpen; kbd: string }[] = [
  { id: "library", label: "Bibliothèque", icon: BookOpen, kbd: "1" },
  { id: "atelier", label: "Atelier", icon: MessagesSquare, kbd: "2" },
  { id: "review", label: "Révision", icon: GraduationCap, kbd: "3" },
  { id: "planning", label: "Planning", icon: CalendarClock, kbd: "4" },
  { id: "dashboard", label: "Tableau de bord", icon: LayoutDashboard, kbd: "5" },
];

export function Rail({
  view,
  onView,
  onSettings,
  dueCount,
  mobile = false,
}: {
  view: AppView;
  onView: (v: AppView) => void;
  onSettings: () => void;
  dueCount: number;
  /** Barre d'onglets en bas de l'écran (téléphone). */
  mobile?: boolean;
}) {
  if (mobile) {
    return (
      <nav className="safe-bottom relative z-20 flex shrink-0 items-stretch justify-around border-t border-white/5 bg-ink-950/90 backdrop-blur-xl">
        {ITEMS.map(({ id, label, icon: Icon }) => {
          const active = view === id;
          return (
            <button key={id} onClick={() => onView(id)} className={`relative flex min-w-0 flex-1 flex-col items-center gap-0.5 pb-1.5 pt-2 ${active ? "text-ink-100" : "text-ink-500"}`}>
              {active && <motion.span layoutId="tab-active" className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-claude" />}
              <span className="relative">
                <Icon size={21} strokeWidth={active ? 2.2 : 1.8} />
                {id === "review" && dueCount > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-claude px-1 text-[9px] font-bold text-ink-950">
                    {dueCount > 99 ? "99+" : dueCount}
                  </span>
                )}
              </span>
              <span className="truncate text-[10px]">{label === "Tableau de bord" ? "Suivi" : label}</span>
            </button>
          );
        })}
        <button onClick={onSettings} className="flex min-w-0 flex-1 flex-col items-center gap-0.5 pb-1.5 pt-2 text-ink-500">
          <Settings size={21} strokeWidth={1.8} />
          <span className="text-[10px]">Réglages</span>
        </button>
      </nav>
    );
  }
  return (
    <nav className="relative z-10 flex h-full w-[68px] shrink-0 flex-col items-center gap-1 border-r border-white/5 bg-ink-950/70 py-3 backdrop-blur-xl">
      <motion.img
        src={logo}
        alt="Claudio"
        draggable={false}
        className="mb-3 h-9 w-9 cursor-pointer select-none drop-shadow-[0_4px_14px_rgba(217,119,87,0.45)]"
        whileHover={{ rotate: 45, scale: 1.1 }}
        whileTap={{ scale: 0.9 }}
        transition={{ type: "spring", stiffness: 260, damping: 14 }}
        onClick={() => onView("atelier")}
      />
      {ITEMS.map(({ id, label, icon: Icon, kbd }) => {
        const active = view === id;
        return (
          <button
            key={id}
            onClick={() => onView(id)}
            title={`${label} (Ctrl ${kbd})`}
            className={`group relative flex h-12 w-12 flex-col items-center justify-center rounded-xl transition ${
              active ? "text-ink-100" : "text-ink-500 hover:text-ink-200"
            }`}
          >
            {active && (
              <motion.span
                layoutId="rail-active"
                className="absolute inset-0 rounded-xl bg-white/[0.07] ring-1 ring-white/10"
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
              />
            )}
            <motion.span whileHover={{ y: -1.5 }} whileTap={{ scale: 0.88 }} className="relative">
              <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
            </motion.span>
            {id === "review" && dueCount > 0 && (
              <motion.span
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-claude px-1 text-[9px] font-bold text-ink-950"
              >
                {dueCount > 99 ? "99+" : dueCount}
              </motion.span>
            )}
            <span className="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-md bg-ink-700 px-2 py-1 text-xs text-ink-100 opacity-0 shadow-lg transition group-hover:opacity-100">
              {label}
            </span>
          </button>
        );
      })}
      <div className="flex-1" />
      <button
        onClick={onSettings}
        title="Paramètres (Ctrl ,)"
        className="group relative flex h-11 w-11 items-center justify-center rounded-xl text-ink-500 transition hover:bg-white/5 hover:text-ink-100"
      >
        <motion.span whileHover={{ rotate: 90 }} transition={{ type: "spring", stiffness: 200 }}>
          <Settings size={19} />
        </motion.span>
      </button>
    </nav>
  );
}
