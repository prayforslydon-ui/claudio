import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { AppWindow, Code2, Download, Maximize2, Minimize2, RotateCw, Shapes, X } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { downloadBlob, isRemote } from "../lib/bridge";
import { CopyButton, type PreviewArtifact } from "./Markdown";
import { SlidingPill } from "./SlidingPill";

/** Document complet à afficher dans le cadre isolé. */
function toDocument(a: PreviewArtifact): string {
  if (a.kind === "svg") {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}svg{max-width:96vw;max-height:96vh;height:auto}</style></head><body>${a.code}</body></html>`;
  }
  const code = a.code.trim();
  if (/^<!doctype|^<html/i.test(code)) return code;
  // Fragment HTML : on lui donne un document minimal.
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:Inter,Segoe UI,system-ui,sans-serif;margin:16px}</style></head><body>${code}</body></html>`;
}

function fileName(title: string, ext: string) {
  const base = title.replace(/[^\p{L}\p{N} _.-]+/gu, " ").replace(/\s+/g, " ").trim() || "apercu";
  return `${base}.${ext}`;
}

interface Props {
  artifact: PreviewArtifact;
  onClose: () => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
}

/**
 * Panneau d'aperçu (équivalent des artifacts de Claude Desktop).
 * La page tourne dans un <iframe sandbox> SANS allow-same-origin : origine opaque, aucun accès
 * à Claudio, à ses données ni à l'API Tauri — seulement son propre JavaScript.
 */
export function ArtifactPanel({ artifact, onClose, onToast }: Props) {
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [full, setFull] = useState(false);
  const [nonce, setNonce] = useState(0);
  const doc = useMemo(() => toDocument(artifact), [artifact]);
  const Icon = artifact.kind === "svg" ? Shapes : AppWindow;

  useEffect(() => {
    setTab("preview");
  }, [artifact]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (full) setFull(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onClose]);

  const download = async () => {
    const ext = artifact.kind === "svg" ? "svg" : "html";
    if (isRemote) {
      const body = artifact.kind === "svg" ? artifact.code : doc;
      return downloadBlob(fileName(artifact.title, ext), new Blob([body], { type: ext === "svg" ? "image/svg+xml" : "text/html;charset=utf-8" }));
    }
    const path = await saveDialog({ defaultPath: fileName(artifact.title, ext), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (!path) return;
    try {
      await api.writeTextFile(path, artifact.kind === "svg" ? artifact.code : doc);
      onToast("Fichier enregistré.", "info");
    } catch (e) {
      onToast(errorMessage(e));
    }
  };

  return (
    <motion.aside
      layout
      initial={{ x: 60, opacity: 0, scale: 0.98 }}
      animate={{ x: 0, opacity: 1, scale: 1 }}
      exit={{ x: 60, opacity: 0, scale: 0.98 }}
      transition={{ type: "spring", stiffness: 260, damping: 28 }}
      className={`fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-ink-900/95 shadow-2xl shadow-black/60 backdrop-blur-xl ${
        full ? "inset-3" : "bottom-3 right-3 top-3 w-[min(820px,52vw)]"
      }`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-white/5 px-3 py-2">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-claude/30 to-gemini/30">
          <Icon size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-100">{artifact.title}</span>
        <div className="flex rounded-lg bg-ink-950 p-0.5">
          {(
            [
              ["preview", AppWindow, "Aperçu"],
              ["code", Code2, "Code"],
            ] as const
          ).map(([t, TIcon, label]) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${tab === t ? "text-ink-100" : "text-ink-500 hover:text-ink-200"}`}
            >
              {tab === t && <SlidingPill id="artifact-tab" className="absolute inset-0 rounded-md bg-ink-700" />}
              <TIcon size={12} className="relative" />
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <button onClick={() => setNonce((n) => n + 1)} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" title="Recharger">
          <RotateCw size={14} />
        </button>
        <CopyButton text={artifact.code} />
        <button onClick={download} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" title="Enregistrer le fichier">
          <Download size={14} />
        </button>
        <button onClick={() => setFull((f) => !f)} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" title={full ? "Réduire" : "Plein écran"}>
          {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button onClick={onClose} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" title="Fermer (Échap)">
          <X size={15} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {tab === "preview" ? (
          <motion.iframe
            key={nonce}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.25 }}
            title={artifact.title}
            srcDoc={doc}
            sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <pre className="h-full overflow-auto bg-ink-950 p-4 font-mono text-[12.5px] leading-relaxed text-ink-200 select-text">{artifact.code}</pre>
        )}
      </div>
    </motion.aside>
  );
}
