import { useEffect, useRef } from "react";
import { listen, type UnlistenFn } from "../lib/bridge";
import type { ChatStats, ChatSummary, Exchange, Source } from "../lib/types";

type Store = Record<string, Exchange>;
type SetStore = (fn: (s: Store) => Store) => void;

interface Handlers {
  onStats: (chatId: string, stats: ChatStats) => void;
  onChatUpdated: (chat: ChatSummary) => void;
}

function patch(store: Store, id: string, source: Source, fn: (ex: Exchange) => Partial<Exchange[Source]>): Store {
  const ex = store[id];
  if (!ex) return store;
  return { ...store, [id]: { ...ex, [source]: { ...ex[source], ...fn(ex) } } };
}

/**
 * Écoute les événements du backend Rust. Les fragments de texte sont regroupés et appliqués
 * une fois par frame (requestAnimationFrame) : le rendu Markdown reste fluide même à haut débit.
 */
export function useClaudioEvents(setStore: SetStore, handlers: Handlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const pending = new Map<string, string>(); // "exchangeId|source" → texte accumulé
    let frame = 0;

    const flush = () => {
      frame = 0;
      if (pending.size === 0) return;
      const batch = new Map(pending);
      pending.clear();
      setStore((s) => {
        let next = s;
        for (const [key, delta] of batch) {
          const [id, source] = key.split("|") as [string, Source];
          next = patch(next, id, source, (ex) => ({ text: ex[source].text + delta, status: "streaming" }));
        }
        return next;
      });
    };

    const subs: Promise<UnlistenFn>[] = [
      listen<{ exchange_id: string; source: Source }>("claudio:start", ({ payload }) => {
        flush();
        setStore((s) =>
          patch(s, payload.exchange_id, payload.source, () => ({ text: "", status: "streaming", error: null })),
        );
        setStore((s) => (s[payload.exchange_id] ? { ...s, [payload.exchange_id]: { ...s[payload.exchange_id], live: true } } : s));
      }),
      listen<{ exchange_id: string; source: Source; delta: string }>("claudio:chunk", ({ payload }) => {
        const key = `${payload.exchange_id}|${payload.source}`;
        pending.set(key, (pending.get(key) ?? "") + payload.delta);
        if (!frame) frame = requestAnimationFrame(flush);
      }),
      listen<{ exchange_id: string; source: Source; text: string; error: string | null }>("claudio:done", ({ payload }) => {
        pending.delete(`${payload.exchange_id}|${payload.source}`);
        setStore((s) =>
          patch(s, payload.exchange_id, payload.source, () => ({
            text: payload.text,
            status: payload.error ? "error" : "done",
            error: payload.error,
          })),
        );
      }),
      listen<{ exchange_id: string }>("claudio:complete", ({ payload }) => {
        flush();
        setStore((s) => {
          const ex = s[payload.exchange_id];
          if (!ex) return s;
          const fusion = ex.fusion.status === "waiting" ? { ...ex.fusion, status: "idle" as const } : ex.fusion;
          return { ...s, [ex.id]: { ...ex, fusion, live: false, statusMessage: null } };
        });
      }),
      listen<{ exchange_id: string; message: string | null }>("claudio:status", ({ payload }) => {
        setStore((s) =>
          s[payload.exchange_id] ? { ...s, [payload.exchange_id]: { ...s[payload.exchange_id], statusMessage: payload.message } } : s,
        );
      }),
      listen<{ chat_id: string; stats: ChatStats }>("claudio:stats", ({ payload }) => {
        handlersRef.current.onStats(payload.chat_id, payload.stats);
      }),
      listen<ChatSummary>("claudio:chat-updated", ({ payload }) => {
        handlersRef.current.onChatUpdated(payload);
      }),
    ];

    return () => {
      if (frame) cancelAnimationFrame(frame);
      subs.forEach((p) => p.then((un) => un()));
    };
  }, [setStore]);
}
