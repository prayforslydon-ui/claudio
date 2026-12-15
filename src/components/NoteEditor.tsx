import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { downloadBlob, isRemote, listen } from "../lib/bridge";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  AlertTriangle,
  Columns2,
  Eye,
  FileDown,
  FileOutput,
  FileText,
  GitBranch,
  Layers3,
  Loader2,
  PencilLine,
  Pill,
  Printer,
  Sigma,
  Square,
  Stethoscope,
  Table,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import type { Note, PdfDoc } from "../lib/types";
import { CitationContext, Markdown, PreviewContext } from "./Markdown";
import { ThinkingText } from "./Greeting";

type Mode = "edit" | "split" | "read";

const SNIPPETS: { label: string; icon: typeof Pill; text: string; color: string }[] = [
  { label: "Clinique", icon: Stethoscope, color: "var(--color-clinique)", text: "\n:::clinique\n- \n:::\n" },
  { label: "Physiopath", icon: Activity, color: "var(--color-physio)", text: "\n:::physiopath\n\n:::\n" },
  { label: "Traitement", icon: Pill, color: "var(--color-traitement)", text: "\n:::traitement\n- **1re intention :** \n:::\n" },
  { label: "Piège", icon: AlertTriangle, color: "var(--color-piege)", text: "\n:::piege\n\n:::\n" },
  { label: "Arbre", icon: GitBranch, color: "var(--color-ink-300)", text: '\n```mermaid\nflowchart TD\n  A["Symptôme"] --> B{"Critère ?"}\n  B -- Oui --> C["Diagnostic 1"]\n  B -- Non --> D["Diagnostic 2"]\n```\n' },
  { label: "Tableau", icon: Table, color: "var(--color-ink-300)", text: "\n| Critère | Diagnostic A | Diagnostic B |\n|---|---|---|\n|  |  |  |\n" },
  { label: "Formule", icon: Sigma, color: "var(--color-ink-300)", text: "\n$$\n\\text{DFG} = \\dfrac{U \\times V}{P}\n$$\n" },
];

interface Props {
  noteId: string;
  generating: boolean;
  onSaved: () => void;
  onCitation?: (page: number) => void;
  onMakeCards: (note: Note) => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
  /** Le PDF généré depuis la fiche vient d'être ajouté à la bibliothèque. */
  onPdfCreated: (pdf: PdfDoc, note: Note) => void;
}

export function NoteEditor(p: Props) {
  const [note, setNote] = useState<Note | null>(null);
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<Mode>("split");
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [streaming, setStreaming] = useState(p.generating);
  const [printing, setPrinting] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = useRef(false);

  const load = () =>
    api.getNote(p.noteId).then((n) => {
      if (!n) return;
      setNote(n);
      setTitle(n.title);
      setContent(n.content);
      dirty.current = false;
    });

  useEffect(() => {
    setStreaming(p.generating);
    if (p.generating) setMode("read");
    load().catch((e) => p.onToast(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.noteId]);

  // Génération en direct : la fiche se remplit pendant que l'IA écrit.
  useEffect(() => {
    const subs = [
      listen<{ job_id: string; delta: string }>("claudio:gen", ({ payload }) => {
        if (payload.job_id !== p.noteId) return;
        setStreaming(true);
        setContent((c) => c + payload.delta);
      }),
      listen<{ job_id: string; error: string | null; model: string }>("claudio:gen-done", ({ payload }) => {
        if (payload.job_id !== p.noteId) return;
        setStreaming(false);
        if (payload.error) p.onToast(payload.error === "Interrompu" ? "Génération interrompue." : payload.error);
        else p.onToast("Fiche générée et enregistrée.", "info");
        load();
        p.onSaved();
      }),
    ];
    return () => subs.forEach((s) => s.then((un) => un()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.noteId]);

  // Sauvegarde automatique (0,8 s après la dernière frappe).
  useEffect(() => {
    if (!note || streaming || !dirty.current) return;
    setSaving("saving");
    const t = setTimeout(async () => {
      try {
        await api.saveNote({ id: note.id, folder_id: note.folder_id, pdf_id: note.pdf_id, title: title || "Sans titre", format: note.format, content });
        dirty.current = false;
        setSaving("saved");
        p.onSaved();
      } catch (e) {
        p.onToast(errorMessage(e));
        setSaving("idle");
      }
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, title]);

  const insert = (snippet: string) => {
    const el = area.current;
    if (!el) return setContent((c) => c + snippet);
    const { selectionStart: a, selectionEnd: b } = el;
    const next = content.slice(0, a) + snippet + content.slice(b);
    dirty.current = true;
    setContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = a + snippet.indexOf("\n", 1) + 1 || a + snippet.length;
      el.setSelectionRange(pos, pos);
    });
    if (mode === "read") setMode("split");
  };

  const exportMd = async () => {
    if (isRemote) return downloadBlob(`${title || "fiche"}.md`, new Blob([content], { type: "text/markdown;charset=utf-8" }));
    const path = await saveDialog({ defaultPath: `${title || "fiche"}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (!path) return;
    try {
      await api.writeTextFile(path, content);
      p.onToast("Fiche exportée en Markdown.", "info");
    } catch (e) {
      p.onToast(errorMessage(e));
    }
  };

  const exportPdf = () => {
    setPrinting(true);
    // Laisse le temps aux arbres Mermaid et aux formules de se rendre avant d'ouvrir l'impression.
    setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 900);
  };

  /** Génère un vrai PDF mis en page, l'ajoute à la bibliothèque et l'ouvre dans la visionneuse. */
  const generatePdf = async () => {
    if (!note || pdfBusy) return;
    if (!content.trim()) return p.onToast("La fiche est vide.", "info");
    setPdfBusy(true);
    try {
      const { buildNotePdf } = await import("../lib/notePdf");
      const bytes = await buildNotePdf(title || "Fiche", content);
      const doc = await api.importPdfBytes(`${(title || "Fiche").trim()}.pdf`, bytes, note.folder_id);
      p.onToast("PDF créé : il est dans ta bibliothèque et s'ouvre dans la visionneuse.", "info");
      p.onPdfCreated(doc, note);
    } catch (e) {
      p.onToast(`Génération du PDF impossible : ${errorMessage(e)}`);
    } finally {
      setPdfBusy(false);
    }
  };

  const preview = (
    <CitationContext.Provider value={p.onCitation ?? null}>
      <div className="mx-auto max-w-3xl px-8 py-8">
        <Markdown text={content || "_Fiche vide — commence à écrire ou génère-la depuis un PDF._"} streaming={streaming} />
      </div>
    </CitationContext.Provider>
  );

  if (!note) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-ink-400">
        <Loader2 size={16} className="animate-spin" /> Ouverture de la fiche…
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-ink-950/40">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/5 px-4 py-2">
        <FileText size={15} className="text-fusion" />
        <input
          value={title}
          onChange={(e) => {
            dirty.current = true;
            setTitle(e.target.value);
          }}
          className="min-w-[160px] flex-1 bg-transparent text-sm font-medium text-ink-100 outline-none"
        />
        <span className="text-[11px] text-ink-500">
          {streaming ? "" : saving === "saving" ? "Enregistrement…" : saving === "saved" ? "Enregistré ✓" : ""}
        </span>
        <div className="flex rounded-lg bg-ink-900 p-0.5">
          {(
            [
              ["edit", PencilLine, "Édition"],
              ["split", Columns2, "Split"],
              ["read", Eye, "Lecture"],
            ] as const
          ).map(([m, Icon, label]) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              disabled={streaming && m !== "read"}
              className={`relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition disabled:opacity-40 ${mode === m ? "text-ink-100" : "text-ink-500 hover:text-ink-200"}`}
            >
              {mode === m && <motion.span layoutId="note-mode" className="absolute inset-0 rounded-md bg-ink-700" />}
              <Icon size={12} className="relative" />
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <button onClick={() => p.onMakeCards(note)} disabled={streaming} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-ink-300 hover:bg-white/5 hover:text-fusion disabled:opacity-40" title="Générer des flashcards et des QCM depuis cette fiche">
          <Layers3 size={13} /> Réviser
        </button>
        <motion.button
          whileTap={{ scale: 0.95 }}
          onClick={generatePdf}
          disabled={streaming || pdfBusy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-claude/20 to-fusion/20 px-2.5 py-1.5 text-xs text-ink-100 hover:from-claude/35 hover:to-fusion/35 disabled:opacity-50"
          title="Créer un PDF mis en page, l'ajouter à la bibliothèque et l'ouvrir dans la visionneuse"
        >
          {pdfBusy ? <Loader2 size={13} className="animate-spin" /> : <FileOutput size={13} />}
          {pdfBusy ? "Création…" : "Générer en PDF"}
        </motion.button>
        <button onClick={exportMd} disabled={streaming} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100 disabled:opacity-40" title="Exporter en .md">
          <FileDown size={15} />
        </button>
        <button onClick={exportPdf} disabled={streaming} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100 disabled:opacity-40" title="Exporter en PDF (impression → Enregistrer au format PDF)">
          <Printer size={15} />
        </button>
      </div>

      <AnimatePresence>
        {streaming && (
          <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="shrink-0 overflow-hidden border-b border-white/5">
            <div className="flex items-center gap-3 px-4 py-2 text-xs">
              <Loader2 size={13} className="animate-spin text-fusion" />
              <ThinkingText source="claude" />
              <button onClick={() => api.cancelExchange(p.noteId)} className="ml-auto inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-ink-400 hover:bg-white/5 hover:text-ink-100">
                <Square size={10} fill="currentColor" /> Stop
              </button>
            </div>
            <div className="skeleton h-0.5" />
          </motion.div>
        )}
      </AnimatePresence>

      {mode !== "read" && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-white/5 px-3 py-1.5">
          {SNIPPETS.map((s) => (
            <motion.button
              key={s.label}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.94 }}
              onClick={() => insert(s.text)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-ink-300 hover:bg-white/5"
            >
              <s.icon size={12} style={{ color: s.color }} /> {s.label}
            </motion.button>
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {mode !== "read" && (
          <textarea
            ref={area}
            value={content}
            readOnly={streaming}
            onChange={(e) => {
              dirty.current = true;
              setContent(e.target.value);
            }}
            spellCheck
            className={`min-w-0 resize-none bg-transparent px-6 py-6 font-mono text-[13px] leading-relaxed text-ink-200 outline-none ${mode === "split" ? "w-1/2 border-r border-white/5" : "flex-1"}`}
          />
        )}
        {mode !== "edit" && <div className="min-w-0 flex-1 overflow-y-auto">{preview}</div>}
      </div>

      {printing && (
        <div className="print-target hidden print:block">
          {!content.trimStart().startsWith("# ") && <h1 style={{ fontFamily: "Inter, sans-serif", fontSize: "20pt", marginBottom: 12 }}>{title}</h1>}
          <PreviewContext.Provider value={null}>
            <Markdown text={content} />
          </PreviewContext.Provider>
        </div>
      )}
    </div>
  );
}
