import { useEffect, useRef, useState } from "react";
import { ChevronDown, FoldVertical } from "lucide-react";
import type { ChatSummary, Exchange, ViewMode } from "../lib/types";
import { ExchangeView } from "./ExchangeView";
import { Markdown } from "./Markdown";

interface Props {
  chat: ChatSummary | null;
  exchanges: Exchange[];
  mode: ViewMode;
  anyLive: boolean;
  onFuse: (id: string) => void;
  onCancel: (id: string) => void;
  onResendRaw: (id: string) => void;
  onAddToCourse?: (text: string) => void;
}

function CompactionDivider({ chat }: { chat: ChatSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-2">
      <button
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full items-center gap-3 text-[11px] font-medium text-ink-500"
      >
        <span className="h-px flex-1 bg-ink-700" />
        <FoldVertical size={13} />
        Session compactée · {chat.summary_count} échange{chat.summary_count > 1 ? "s" : ""} résumé{chat.summary_count > 1 ? "s" : ""}
        <ChevronDown size={13} className={`transition ${open ? "rotate-180" : ""}`} />
        <span className="h-px flex-1 bg-ink-700" />
      </button>
      {open && chat.summary && (
        <div className="mt-3 animate-fade-in rounded-2xl border border-ink-700 bg-ink-850 px-5 py-3">
          <p className="mb-2 text-xs text-ink-500">Ce résumé remplace les échanges ci-dessus dans le contexte envoyé aux IA.</p>
          <Markdown text={chat.summary} />
        </div>
      )}
    </div>
  );
}

export function ChatView(p: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Défilement automatique tant que l'utilisateur est en bas de la conversation.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const upto = p.chat?.summary ? p.chat.summary_upto : 0;
  const lastCompacted = upto ? p.exchanges.filter((e) => e.createdAt <= upto).slice(-1)[0]?.id : undefined;

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="flex-1 overflow-y-auto"
    >
      <div className={`mx-auto flex flex-col gap-10 px-4 pb-6 pt-5 md:px-6 md:pb-10 md:pt-8 ${p.mode === "fusion" ? "max-w-3xl 2xl:max-w-4xl" : "max-w-6xl 2xl:max-w-[1500px]"}`}>
        {p.exchanges.map((ex) => (
          <div key={ex.id} className="flex flex-col gap-6">
            <div className={upto && ex.createdAt <= upto ? "opacity-55 transition hover:opacity-100" : undefined}>
              <ExchangeView
                ex={ex}
                mode={p.mode}
                anyLive={p.anyLive}
                actions={{ onFuse: p.onFuse, onCancel: p.onCancel, onResendRaw: p.onResendRaw, onAddToCourse: p.onAddToCourse }}
              />
            </div>
            {ex.id === lastCompacted && p.chat && <CompactionDivider chat={p.chat} />}
          </div>
        ))}
      </div>
    </div>
  );
}
