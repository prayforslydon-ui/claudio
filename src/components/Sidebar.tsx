import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { SlidingPill } from "./SlidingPill";
import { Check, MessageSquare, PanelLeftClose, Pencil, Plus, Search, Settings, Trash2, X } from "lucide-react";
import type { ChatSummary } from "../lib/types";
import logo from "../assets/logo.png";

interface Props {
  title?: string;
  chats: ChatSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onCollapse: () => void;
  /** Téléphone : accès aux réglages en bas du tiroir (comme l'app Claude). */
  onSettings?: () => void;
}

function groupLabel(ts: number): string {
  const day = 86_400_000;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (ts >= startOfToday) return "Aujourd'hui";
  if (ts >= startOfToday - day) return "Hier";
  if (ts >= startOfToday - 7 * day) return "7 derniers jours";
  if (ts >= startOfToday - 30 * day) return "30 derniers jours";
  return "Plus ancien";
}

export function Logo() {
  return (
    <div className="flex items-center gap-2">
      <img src={logo} alt="" width={24} height={24} className="h-6 w-6 select-none" draggable={false} />
      <span className="font-serif text-[18px] tracking-tight text-ink-100">Claudio</span>
    </div>
  );
}

export function Sidebar(p: Props) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? p.chats.filter((c) => c.title.toLowerCase().includes(q)) : p.chats;
    const map = new Map<string, ChatSummary[]>();
    for (const c of filtered) {
      const g = groupLabel(c.updated_at);
      map.set(g, [...(map.get(g) ?? []), c]);
    }
    return [...map.entries()];
  }, [p.chats, query]);
  // Rang global de chaque discussion : sert au décalage de l'animation d'entrée en cascade.
  const rank = useMemo(() => new Map(groups.flatMap(([, items]) => items).map((c, i) => [c.id, i])), [groups]);

  const commitRename = (id: string) => {
    if (draft.trim()) p.onRename(id, draft.trim());
    setEditing(null);
  };

  return (
    <aside className="flex h-full w-[248px] shrink-0 flex-col border-r border-white/[0.07] bg-ink-950">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        {p.title ? <span className="truncate text-[13px] font-medium text-ink-300">{p.title}</span> : <Logo />}
        <button onClick={p.onCollapse} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100" title="Masquer la barre latérale">
          <PanelLeftClose size={17} />
        </button>
      </div>

      <div className="px-3 pt-2">
        <button
          onClick={p.onNew}
          title="Nouvelle discussion (Ctrl N)"
          className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-ink-100 transition hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude"
        >
          <span className="grid h-6 w-6 place-items-center rounded-full bg-claude text-ink-950 transition-transform duration-300 ease-out-soft group-hover:rotate-90 group-active:scale-90">
            <Plus size={15} strokeWidth={2.5} />
          </span>
          <span className="min-w-0 flex-1 truncate whitespace-nowrap text-left">Nouvelle discussion</span>
        </button>
        <div className="relative mt-2">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher…"
            className="w-full rounded-lg border border-transparent bg-ink-850 py-1.5 pl-8 pr-3 text-sm placeholder:text-ink-500 focus:border-ink-700 focus:outline-none"
          />
        </div>
      </div>

      <nav className="mt-3 flex-1 overflow-y-auto px-2 pb-3">
        {groups.length === 0 && <p className="animate-rise-in px-3 py-6 text-center text-xs text-ink-500">Aucune conversation</p>}
        {groups.map(([label, items]) => (
          <div key={label} className="mb-3">
            <div className="px-3 pb-1 pt-2 text-xs font-medium text-ink-500">{label}</div>
            <AnimatePresence initial={false}>
            {items.map((c) => {
              const active = c.id === p.activeId;
              const i = rank.get(c.id) ?? 0;
              return (
                <motion.div
                  key={c.id}
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                <div
                  className={`group stagger-in relative flex items-center rounded-lg text-sm transition-colors ${
                    active ? "text-ink-100" : "text-ink-300 hover:bg-ink-850 hover:text-ink-100"
                  }`}
                  style={{ ["--i" as string]: i }}
                >
                  {/* La surbrillance glisse d'une discussion à l'autre. */}
                  {active && <SlidingPill id="chat-active" className="absolute inset-0 rounded-lg bg-ink-800" />}
                  {editing === c.id ? (
                    <div className="relative flex w-full animate-rise-in items-center gap-1 px-2 py-1">
                      <input
                        autoFocus
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename(c.id);
                          if (e.key === "Escape") setEditing(null);
                        }}
                        className="min-w-0 flex-1 rounded bg-ink-900 px-2 py-1 text-sm outline-none ring-1 ring-ink-600"
                      />
                      <button onClick={() => commitRename(c.id)} className="p-1 text-ink-300 hover:text-ink-100">
                        <Check size={14} />
                      </button>
                    </div>
                  ) : confirmDelete === c.id ? (
                    <div className="relative flex w-full animate-rise-in items-center gap-2 px-3 py-2">
                      <span className="flex-1 truncate text-xs text-red-300">Supprimer définitivement ?</span>
                      <button
                        onClick={() => {
                          p.onDelete(c.id);
                          setConfirmDelete(null);
                        }}
                        className="rounded p-1 text-red-300 hover:bg-red-500/20"
                        title="Confirmer la suppression"
                      >
                        <Check size={14} />
                      </button>
                      <button onClick={() => setConfirmDelete(null)} className="rounded p-1 text-ink-400 hover:bg-ink-700" title="Annuler">
                        <X size={14} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button onClick={() => p.onSelect(c.id)} className="relative flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left [@media(hover:none)]:py-3 [@media(hover:none)]:pr-16">
                        <MessageSquare size={14} className="shrink-0 opacity-50" />
                        <span className="truncate">{c.title}</span>
                      </button>
                      <div className={`absolute right-1 hidden items-center gap-0.5 rounded-md pl-2 group-hover:flex [@media(hover:none)]:flex ${active ? "bg-ink-800" : "bg-inherit"}`}>
                        <button
                          onClick={() => {
                            setEditing(c.id);
                            setDraft(c.title);
                          }}
                          className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
                          title="Renommer"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          onClick={() => setConfirmDelete(c.id)}
                          className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-red-300"
                          title="Supprimer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
                </motion.div>
              );
            })}
            </AnimatePresence>
          </div>
        ))}
      </nav>

      {p.onSettings && (
        <button
          onClick={p.onSettings}
          className="safe-bottom flex min-h-12 shrink-0 items-center gap-3 border-t border-white/5 px-5 py-3 text-sm text-ink-300 transition hover:bg-ink-850 hover:text-ink-100"
        >
          <Settings size={18} />
          Réglages
        </button>
      )}
    </aside>
  );
}
