import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { isRemote } from "../lib/bridge";
import {
  AlertTriangle,
  BookMarked,
  Camera,
  Mic,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  Layers,
  ListChecks,
  MessageSquare,
  NotebookPen,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { extractPdfPagesFromBytes, readDroppedFile } from "../lib/extract";
import { LogoPulse } from "./Greeting";
import { RecorderPanel } from "./RecorderPanel";
import { pendingRecordingIds } from "../lib/recorder";
import { CoverImage, PdfCover } from "./PdfCover";
import { isScienceFolder } from "../lib/paper";
import type { Card, ChatSummary, Folder, Highlight, ImageData, Library, Note, PdfDoc, Recording } from "../lib/types";

const KINDS: { id: string; label: string; hint: string }[] = [
  { id: "annee", label: "Année / Semestre", hint: "ex. DFASM1 — S1" },
  { id: "ue", label: "UE / Matière", hint: "ex. Cardiologie" },
  { id: "chapitre", label: "Chapitre / Item", hint: "ex. Item 232 — Fibrillation atriale" },
];

export type GenerateRequest = { pdf?: PdfDoc; note?: Note };

interface Props {
  library: Library;
  chats: ChatSummary[];
  onRefresh: () => Promise<void> | void;
  onOpenPdf: (id: string) => void;
  onOpenNote: (note: Note) => void;
  onOpenChat: (chat: ChatSummary) => void;
  onGenerate: (req: GenerateRequest) => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
  /** Un enregistrement de cours est en cours (micro ouvert ou passages à envoyer). */
  onRecordingChange?: (on: boolean) => void;
}

const UNFILED = "__unfiled__";
const NEW_CHAPTER = "__new__";
const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/** Photos de cours manuscrit → chapitre détecté (à confirmer) → PDF réécrit rangé dans le chapitre. */
type PhotoFlow =
  | { step: "reading"; count: number }
  | { step: "confirm"; target: string; newName: string; title: string; markdown: string; error?: string; recordingId?: string }
  | { step: "saving" }
  | { step: "error"; images: ImageData[]; message: string };

function formatSize(b: number) {
  return b < 1_000_000 ? `${Math.round(b / 1000)} Ko` : `${(b / 1_000_000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
}

/** Début lisible d'une fiche : sans titres ni balisage Markdown. */
function excerpt(md: string) {
  return md
    .split("\n")
    .filter((l) => l.trim() && !/^\s*(#|:::|```|---|\|)/.test(l))
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>~]|\$+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n > 1 ? many : one}`;


const HL_ORDER = ["definition", "formule", "piege", "cle"];

/** Durée approximative d'un enregistrement (morceaux de 20 s). */
const recDuration = (r: Recording) => {
  const min = Math.round(((r.last_seq + 1) * 20) / 60);
  return r.last_seq < 0 ? null : min < 1 ? "moins d'une minute" : `≈ ${min} min`;
};

export function LibraryView(p: Props) {
  const [selected, setSelectedRaw] = useState<string | null>(null);
  /** Téléphone : arborescence repliée derrière une barre « Dossiers », pour laisser l'écran au contenu. */
  const [treeOpen, setTreeOpen] = useState(false);
  const setSelected = (id: string | null) => {
    setSelectedRaw(id);
    setTreeOpen(false);
  };
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState<{ parent: string | null; kind: string } | null>(null);
  const [draftName, setDraftName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(0);

  const { folders, pdfs, notes } = p.library;
  /** Par polycopié : types de surlignage présents (onglets) et part de cartes maîtrisées (ruban). */
  const [marks, setMarks] = useState<Record<string, { tabs: string[]; mastery: number | null }>>({});
  useEffect(() => {
    let alive = true;
    const ids = pdfs.map((d) => d.id);
    Promise.all([api.listCards().catch((): Card[] => []), Promise.all(ids.map((id) => api.listHighlights(id).catch((): Highlight[] => [])))]).then(([cards, hls]) => {
      if (!alive) return;
      const out: Record<string, { tabs: string[]; mastery: number | null }> = {};
      ids.forEach((id, i) => {
        const cs = cards.filter((c) => c.pdf_id === id);
        out[id] = { tabs: HL_ORDER.filter((cat) => hls[i].some((h) => h.category === cat)), mastery: cs.length ? cs.filter((c) => c.stability >= 21).length / cs.length : null };
      });
      setMarks(out);
    });
    return () => {
      alive = false;
    };
  }, [pdfs]);
  const children = useMemo(() => {
    const m = new Map<string | null, Folder[]>();
    for (const f of folders) m.set(f.parent_id, [...(m.get(f.parent_id) ?? []), f]);
    return m;
  }, [folders]);

  const subtree = useMemo(() => {
    if (!selected || selected === UNFILED) return null;
    const ids = new Set<string>([selected]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) (ids.add(f.id), (grew = true));
    }
    return ids;
  }, [selected, folders]);

  const inScope = (folderId: string | null) =>
    selected === null ? true : selected === UNFILED ? folderId === null : !!folderId && !!subtree?.has(folderId);

  const shownPdfs = pdfs.filter((d) => inScope(d.folder_id));
  const shownNotes = notes.filter((n) => inScope(n.folder_id));
  const pdfIds = new Set(shownPdfs.map((d) => d.id));
  const noteIds = new Set(shownNotes.map((n) => n.id));
  const shownChats = p.chats.filter((c) => (c.pdf_id && pdfIds.has(c.pdf_id)) || (c.note_id && noteIds.has(c.note_id))).slice(0, 12);
  const current = folders.find((f) => f.id === selected) ?? null;
  const folderContents = (id: string) => {
    const ids = new Set<string>([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const f of folders) if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) (ids.add(f.id), (grew = true));
    }
    return { pdfs: pdfs.filter((d) => d.folder_id && ids.has(d.folder_id)), notes: notes.filter((n) => n.folder_id && ids.has(n.folder_id)).length, sub: (children.get(id) ?? []).length };
  };
  const isScience = (folderId: string | null) => isScienceFolder(folders, folderId);
  const totalPages = shownPdfs.reduce((t, d) => t + (d.pages || 0), 0);

  const [photo, setPhoto] = useState<PhotoFlow | null>(null);
  const chapters = folders.filter((f) => f.kind === "chapitre");

  /** Résultat de l'IA (photos ou cours oral) → confirmation du chapitre avant de ranger. */
  const confirmCourse = (r: { chapter: string; title?: string; markdown: string }, recordingId?: string) => {
    const name = (r.chapter ?? "").trim();
    const match = chapters.find((c) => norm(c.name) === norm(name));
    setPhoto({ step: "confirm", target: match?.id ?? NEW_CHAPTER, newName: name, title: r.title?.trim() || name, markdown: r.markdown, recordingId });
  };

  // Enregistreur de cours : transcriptions à finir (texte sur le PC ou passages restés sur l'appareil).
  const [recorder, setRecorder] = useState<Recording | "new" | null>(null);
  const [resumable, setResumable] = useState<Recording[]>([]);
  const refreshResumable = () =>
    Promise.all([api.recordingList().catch(() => [] as Recording[]), pendingRecordingIds().catch(() => [] as string[])]).then(([list, ids]) => {
      const extra = ids
        .filter((id) => !list.some((r) => r.id === id))
        .map((id): Recording => ({ id, created_at: Date.now(), title: null, transcript: "", status: "recording", last_seq: -1 }));
      setResumable([...extra, ...list]);
    });
  useEffect(() => {
    refreshResumable();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const readPhotos = async (images: ImageData[]) => {
    setPhoto({ step: "reading", count: images.length });
    try {
      confirmCourse(await api.photosToCourse(images, chapters.map((c) => c.name)));
    } catch (e) {
      setPhoto({ step: "error", images, message: errorMessage(e) });
    }
  };

  const pickPhotos = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    input.onchange = async () => {
      // Ordre de prise : pour une photo, la date de modification du fichier est l'heure du cliché.
      const files = Array.from(input.files ?? []).sort((a, b) => a.lastModified - b.lastModified);
      if (!files.length) return;
      try {
        const images = await Promise.all(
          files.map(async (f) => {
            const r = await readDroppedFile(f);
            if (r.kind !== "image") throw new Error(`« ${f.name} » n'est pas une photo.`);
            return r.image;
          }),
        );
        await readPhotos(images);
      } catch (e) {
        setPhoto({ step: "error", images: [], message: errorMessage(e) });
      }
    };
    input.click();
  };

  const savePhotoCourse = async () => {
    if (photo?.step !== "confirm") return;
    const prev = photo;
    const isNew = prev.target === NEW_CHAPTER;
    if (isNew && !prev.newName.trim()) return setPhoto({ ...prev, error: "Donne un nom au chapitre." });
    setPhoto({ step: "saving" });
    try {
      // Nouveau chapitre : dans le dossier ouvert (ou à côté, si c'est déjà un chapitre), sinon à la racine.
      const parent = current ? (current.kind === "chapitre" ? current.parent_id : current.id) : null;
      const folderId = isNew ? await api.createFolder(parent, prev.newName.trim(), "chapitre") : prev.target;
      const name = prev.title.trim() || prev.newName.trim() || "Cours";
      const { buildNotePdf } = await import("../lib/notePdf");
      const doc = await api.importPdfBytes(`${name}.pdf`, await buildNotePdf(name, prev.markdown), folderId);
      // Texte gardé (version 1) : le cours pourra être complété depuis sa discussion (« Ajouter au cours »).
      await api.courseInit(doc.id, prev.markdown, prev.recordingId ? "Cours créé depuis l'enregistrement" : "Cours créé depuis tes photos").catch(() => {});
      setPhoto(null);
      if (prev.recordingId) await api.recordingDelete(prev.recordingId).catch(() => {});
      refreshResumable();
      await p.onRefresh();
      setSelected(folderId);
      p.onToast("Cours réécrit et rangé dans son chapitre.", "info");
      p.onOpenPdf(doc.id);
    } catch (e) {
      // Le cours réécrit par l'IA est conservé : on revient à la confirmation.
      setPhoto({ ...prev, error: errorMessage(e) });
    }
  };
  const subfolders = selected && selected !== UNFILED ? children.get(selected) ?? [] : selected === null ? children.get(null) ?? [] : [];

  const breadcrumb = useMemo(() => {
    const out: Folder[] = [];
    let f = current;
    while (f) {
      out.unshift(f);
      f = folders.find((x) => x.id === f!.parent_id) ?? null;
    }
    return out;
  }, [current, folders]);

  const autoIndexImported = async (docs: PdfDoc[]) => {
    for (const d of docs) {
      if (d.indexed) continue;
      try {
        const buf = await api.readPdf(d.id);
        const { pages } = await extractPdfPagesFromBytes(new Uint8Array(buf));
        await api.indexPdf(d.id, pages);
      } catch {
        /* l'indexation se fera à l'ouverture si besoin */
      }
    }
  };

  const importFiles = async (files: File[]) => {
    const target = selected && selected !== UNFILED ? selected : null;
    const list = files.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (list.length === 0) return p.onToast("Dépose des fichiers PDF.", "info");
    setImporting((n) => n + list.length);
    const imported: PdfDoc[] = [];
    for (const f of list) {
      try {
        const doc = await api.importPdfBytes(f.name, new Uint8Array(await f.arrayBuffer()), target);
        imported.push(doc);
      } catch (e) {
        p.onToast(errorMessage(e));
      } finally {
        setImporting((n) => n - 1);
      }
    }
    await autoIndexImported(imported);
    await p.onRefresh();
    p.onToast(`${list.length} PDF importé${list.length > 1 ? "s" : ""} et prêt${list.length > 1 ? "s" : ""} pour l'IA.`, "info");
  };

  const importDialog = async () => {
    // Sur le téléphone : sélecteur de fichiers du système (Fichiers, Drive, iCloud…), envoi au PC.
    if (isRemote) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/pdf,.pdf";
      input.multiple = true;
      input.onchange = () => input.files && importFiles(Array.from(input.files));
      input.click();
      return;
    }
    const res = await openDialog({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    const paths = Array.isArray(res) ? res : res ? [res] : [];
    if (!paths.length) return;
    setImporting((n) => n + paths.length);
    try {
      const docs = await api.importPdfPaths(paths, selected && selected !== UNFILED ? selected : null);
      await autoIndexImported(docs);
      await p.onRefresh();
      p.onToast(`${paths.length} PDF importé${paths.length > 1 ? "s" : ""} et prêt${paths.length > 1 ? "s" : ""} pour l'IA.`, "info");
    } catch (e) {
      p.onToast(errorMessage(e));
    } finally {
      setImporting((n) => n - paths.length);
    }
  };

  const createFolder = async () => {
    if (!creating || !draftName.trim()) return setCreating(null);
    try {
      const id = await api.createFolder(creating.parent, draftName.trim(), creating.kind);
      if (creating.parent) setExpanded((e) => ({ ...e, [creating.parent!]: true }));
      await p.onRefresh();
      setSelected(id);
    } catch (e) {
      p.onToast(errorMessage(e));
    }
    setCreating(null);
    setDraftName("");
  };

  const renderTree = (parent: string | null, depth: number): ReactNode =>
    (children.get(parent) ?? []).map((f) => {
      const kids = children.get(f.id) ?? [];
      const isOpen = expanded[f.id] ?? depth < 1;
      const active = selected === f.id;
      return (
        <div key={f.id}>
          <div
            className={`group flex items-center gap-1 rounded-lg py-1.5 pr-1 text-sm transition max-md:min-h-11 ${active ? "bg-white/[0.07] text-ink-100" : "text-ink-300 hover:bg-white/[0.04]"}`}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <button onClick={() => setExpanded((e) => ({ ...e, [f.id]: !isOpen }))} className={`rounded p-0.5 text-ink-500 ${kids.length ? "" : "invisible"}`}>
              <motion.span animate={{ rotate: isOpen ? 90 : 0 }} className="block">
                <ChevronRight size={13} />
              </motion.span>
            </button>
            {renaming === f.id ? (
              <input
                autoFocus
                defaultValue={f.name}
                onBlur={async (e) => {
                  await api.renameFolder(f.id, e.target.value).catch(() => {});
                  setRenaming(null);
                  p.onRefresh();
                }}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                className="min-w-0 flex-1 rounded bg-ink-900 px-1.5 py-0.5 text-sm outline-none ring-1 ring-ink-600"
              />
            ) : confirmDel === f.id ? (
              <span className="flex flex-1 items-center gap-1 text-xs text-red-300">
                Supprimer le dossier ?
                <button
                  onClick={async () => {
                    await api.deleteFolder(f.id).catch((e) => p.onToast(errorMessage(e)));
                    setConfirmDel(null);
                    if (selected === f.id) setSelected(null);
                    p.onRefresh();
                  }}
                  className="ml-auto rounded p-0.5 hover:bg-red-500/20"
                >
                  <Check size={13} />
                </button>
                <button onClick={() => setConfirmDel(null)} className="rounded p-0.5 hover:bg-ink-700">
                  <X size={13} />
                </button>
              </span>
            ) : (
              <>
                <button onClick={() => setSelected(f.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                  {active ? <FolderOpen size={15} className="shrink-0 text-claude" /> : <FolderIcon size={15} className="shrink-0 text-ink-500" />}
                  <span className="truncate">{f.name}</span>
                </button>
                <span className="hidden items-center group-hover:flex [&>button]:max-md:p-2.5">
                  <button title="Sous-dossier" onClick={() => setCreating({ parent: f.id, kind: f.kind === "annee" ? "ue" : "chapitre" })} className="rounded p-1 text-ink-500 hover:text-ink-100">
                    <FolderPlus size={12} />
                  </button>
                  <button title="Renommer" onClick={() => setRenaming(f.id)} className="rounded p-1 text-ink-500 hover:text-ink-100">
                    <Pencil size={12} />
                  </button>
                  <button title="Supprimer" onClick={() => setConfirmDel(f.id)} className="rounded p-1 text-ink-500 hover:text-red-300">
                    <Trash2 size={12} />
                  </button>
                </span>
              </>
            )}
          </div>
          <AnimatePresence initial={false}>
            {isOpen && kids.length > 0 && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                {renderTree(f.id, depth + 1)}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      );
    });

  const container = { hidden: {}, show: { transition: { staggerChildren: 0.035 } } };
  const item = { hidden: { opacity: 0, y: 10, scale: 0.98 }, show: { opacity: 1, y: 0, scale: 1 } };

  return (
    <div
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex-row"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        importFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {/* Arborescence */}
      <aside className={`flex w-full shrink-0 flex-col overflow-y-auto border-b border-white/5 bg-ink-950 md:max-h-none md:w-[270px] md:overflow-visible md:border-b-0 md:border-r ${treeOpen ? "max-h-[60dvh]" : ""}`}>
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-2 md:pt-4">
          <span className="hidden text-[13px] font-medium text-ink-400 md:inline">Dossiers</span>
          <button onClick={() => setTreeOpen((o) => !o)} className="flex min-h-10 min-w-0 items-center gap-2 text-[15px] text-ink-100 md:hidden">
            <FolderOpen size={17} className="shrink-0 text-claude" />
            <span className="truncate">{selected === UNFILED ? "Non classés" : breadcrumb.at(-1)?.name ?? "Tous les dossiers"}</span>
            <motion.span animate={{ rotate: treeOpen ? 180 : 0 }} className="shrink-0 text-ink-500">
              <ChevronDown size={16} />
            </motion.span>
          </button>
          <button
            onClick={() => setCreating({ parent: current?.id ?? null, kind: !current ? "annee" : current.kind === "annee" ? "ue" : "chapitre" })}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-ink-400 transition hover:bg-white/5 hover:text-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude max-md:min-h-9 ${treeOpen ? "" : "max-md:hidden"}`}
            title={current ? `Nouveau dossier dans « ${current.name} »` : "Nouveau dossier"}
          >
            <FolderPlus size={14} /> Nouveau
          </button>
        </div>
        <div className={`flex-1 overflow-y-auto px-2 pb-4 ${treeOpen ? "" : "max-md:hidden"}`}>
          <button
            onClick={() => setSelected(null)}
            className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm ${selected === null ? "bg-white/[0.07] text-ink-100" : "text-ink-300 hover:bg-white/[0.04]"}`}
          >
            <Layers size={15} className="text-ink-500" /> Tout
          </button>
          {renderTree(null, 0)}
          <button
            onClick={() => setSelected(UNFILED)}
            className={`mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm ${selected === UNFILED ? "bg-white/[0.07] text-ink-100" : "text-ink-400 hover:bg-white/[0.04]"}`}
          >
            <FolderIcon size={15} className="text-ink-600" /> Non classés
          </button>
          {folders.length === 0 && (
            <p className="mt-4 px-3 text-xs leading-relaxed text-ink-500">
              Crée ton arborescence : <b>Année / Semestre</b> → <b>UE / Matière</b> → <b>Chapitre / Item</b>, puis glisse tes PDF dedans.
            </p>
          )}
        </div>
      </aside>

      {/* Contenu */}
      <section className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl 2xl:max-w-[1500px] px-4 py-4 md:px-8 md:py-7">
          <div className="mb-6 flex flex-wrap items-end gap-3 md:mb-8">
            <div className="min-w-0 flex-1">
              {selected !== null && (
                <nav aria-label="Chemin" className="mb-1 flex min-w-0 items-center gap-1 text-[13px] text-ink-500">
                  <button onClick={() => setSelected(null)} className="rounded hover:text-ink-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                    Bibliothèque
                  </button>
                  {breadcrumb.slice(0, -1).map((f) => (
                    <span key={f.id} className="flex min-w-0 items-center gap-1">
                      <ChevronRight size={12} className="shrink-0" />
                      <button onClick={() => setSelected(f.id)} className="truncate rounded hover:text-ink-200">
                        {f.name}
                      </button>
                    </span>
                  ))}
                </nav>
              )}
              <h1 className="truncate font-serif text-[26px] leading-tight text-ink-100 md:text-[30px]">
                {selected === UNFILED ? "Non classés" : current?.name ?? "Bibliothèque"}
              </h1>
              <p className="mt-1.5 text-sm text-ink-400">
                {shownPdfs.length + shownNotes.length === 0
                  ? "Rien ici pour l'instant."
                  : [plural(shownPdfs.length, "polycopié"), totalPages ? plural(totalPages, "page") : null, plural(shownNotes.length, "fiche")].filter(Boolean).join(" · ")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 max-md:w-full">
            <motion.button
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={pickPhotos}
              disabled={!!photo && photo.step !== "error"}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-2 text-sm font-medium text-ink-100 transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude disabled:opacity-50 max-md:min-h-11 max-md:flex-1"
            >
              <Camera size={15} /> Photos de cours
            </motion.button>
            <motion.button
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => setRecorder("new")}
              disabled={!!recorder}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-2 text-sm font-medium text-ink-100 transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude disabled:opacity-50 max-md:min-h-11 max-md:flex-1"
            >
              <Mic size={15} /> Enregistrer
            </motion.button>
            <motion.button
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={importDialog}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-claude px-4 py-2 text-sm font-medium text-ink-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-100 max-md:min-h-11 max-md:flex-1"
            >
              <Upload size={15} /> Importer des PDF
            </motion.button>
            </div>
          </div>

          <AnimatePresence>
            {creating && (
              <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="glass mb-6 flex flex-wrap items-center gap-3 rounded-xl p-3">
                <FolderPlus size={17} className="text-claude" />
                <select
                  value={creating.kind}
                  onChange={(e) => setCreating({ ...creating, kind: e.target.value })}
                  className="rounded-lg bg-ink-900 px-2 py-1.5 text-sm outline-none"
                >
                  {KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
                <input
                  autoFocus
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") createFolder();
                    if (e.key === "Escape") setCreating(null);
                  }}
                  placeholder={KINDS.find((k) => k.id === creating.kind)?.hint}
                  className="min-w-0 flex-1 rounded-lg bg-ink-900 px-3 py-1.5 text-sm outline-none ring-1 ring-ink-700 focus:ring-ink-500"
                />
                <span className="text-xs text-ink-500">dans {creating.parent ? folders.find((f) => f.id === creating.parent)?.name : "la racine"}</span>
                <button onClick={createFolder} className="rounded-lg bg-ink-100 px-3 py-1.5 text-sm font-medium text-ink-950">
                  Créer
                </button>
                <button onClick={() => setCreating(null)} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700">
                  <X size={15} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {!recorder && resumable.length > 0 && (
            <div className="mb-8">
              <h3 className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-300">
                <Mic size={13} /> Cours enregistrés à transformer
                <span aria-hidden className="h-px flex-1 bg-white/6" />
              </h3>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                {resumable.map((r) => {
                  const phoneOnly = r.last_seq < 0 && !r.transcript;
                  const words = r.transcript.trim().split(/(?<=[.!?])\s+/)[0]?.slice(0, 160);
                  return (
                    <div key={r.id} className="ticket flex flex-col gap-2 py-3 pl-6 pr-4">
                      <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.12em] text-[#8a8478]">
                        <span className="h-2 w-2 rounded-full bg-[#d0533a]" aria-hidden />
                        {phoneOnly ? "Sur le téléphone" : new Date(r.created_at).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                        {recDuration(r) && <span className="ml-auto normal-case tracking-normal">{recDuration(r)}</span>}
                      </div>
                      <p className="ticket-text line-clamp-3 min-h-[3.2em]">{words ? `« ${words} »` : "Transcription pas encore envoyée au PC."}</p>
                      <div className="flex justify-end border-t border-dashed border-[#2b2a27]/20 pt-2">
                        <button onClick={() => setRecorder(r)} className="rounded-md bg-[#2b2a27] px-3 py-1.5 text-xs font-medium text-[#f5f0e4] transition hover:bg-[#1f1e1c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude max-md:min-h-10">
                          Transformer en cours
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {recorder && (
            <RecorderPanel
              key={recorder === "new" ? "new" : recorder.id}
              chapters={chapters.map((c) => c.name)}
              resume={recorder === "new" ? null : recorder}
              onActive={p.onRecordingChange}
              onCourse={(course, recordingId) => {
                setRecorder(null);
                confirmCourse(course, recordingId);
              }}
              onClose={() => {
                setRecorder(null);
                refreshResumable();
              }}
            />
          )}

          <AnimatePresence>
            {photo && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="glass mb-6 rounded-xl p-4"
                role="region"
                aria-label="Cours en photos"
                aria-live="polite"
              >
                {(photo.step === "reading" || photo.step === "saving") && (
                  <div className="flex items-center gap-3">
                    <LogoPulse size={22} />
                    <div>
                      <p className="text-sm text-ink-100">
                        {photo.step === "reading" ? `Lecture de ${photo.count} photo${photo.count > 1 ? "s" : ""} et réécriture du cours…` : "Création du PDF…"}
                      </p>
                      {photo.step === "reading" && <p className="text-xs text-ink-500">Ça peut prendre une minute selon la longueur du cours.</p>}
                    </div>
                  </div>
                )}

                {photo.step === "error" && (
                  <div className="flex flex-wrap items-center gap-3">
                    <AlertTriangle size={17} className="shrink-0 text-red-300" />
                    <p className="min-w-0 flex-1 text-sm text-red-200">{photo.message}</p>
                    {photo.images.length > 0 && (
                      <button onClick={() => readPhotos(photo.images)} className="rounded-lg bg-ink-100 px-3 py-1.5 text-sm font-medium text-ink-950 max-md:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                        Réessayer
                      </button>
                    )}
                    <button onClick={() => setPhoto(null)} className="rounded-lg px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-700 max-md:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                      Fermer
                    </button>
                  </div>
                )}

                {photo.step === "confirm" && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      savePhotoCourse();
                    }}
                    className="flex flex-col gap-3"
                  >
                    <div className="flex items-center gap-2 text-sm text-ink-100">
                      <FolderOpen size={16} className="text-claude" />
                      {photo.target === NEW_CHAPTER ? "Nouveau chapitre détecté — vérifie avant de ranger" : "Chapitre reconnu — vérifie avant de ranger"}
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                      <label className="flex flex-col gap-1 text-xs text-ink-400">
                        Chapitre
                        <select
                          value={photo.target}
                          onChange={(e) => setPhoto({ ...photo, target: e.target.value, error: undefined })}
                          className="rounded-lg bg-ink-900 px-2 py-2 text-sm text-ink-100 outline-none ring-1 ring-ink-700 focus:ring-claude"
                        >
                          <option value={NEW_CHAPTER}>+ Nouveau chapitre</option>
                          {chapters.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {photo.target === NEW_CHAPTER && (
                        <label className="flex flex-col gap-1 text-xs text-ink-400">
                          Nom du chapitre
                          <input
                            name="chapter"
                            autoComplete="off"
                            value={photo.newName}
                            onChange={(e) => setPhoto({ ...photo, newName: e.target.value, error: undefined })}
                            className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-ink-100 outline-none ring-1 ring-ink-700 focus:ring-claude"
                          />
                        </label>
                      )}
                      <label className="flex flex-col gap-1 text-xs text-ink-400 md:col-span-2">
                        Titre du PDF
                        <input
                          name="title"
                          autoComplete="off"
                          value={photo.title}
                          onChange={(e) => setPhoto({ ...photo, title: e.target.value })}
                          className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-ink-100 outline-none ring-1 ring-ink-700 focus:ring-claude"
                        />
                      </label>
                    </div>
                    {photo.error && <p className="text-sm text-red-300">{photo.error}</p>}
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setPhoto(null)} className="rounded-lg px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-700 max-md:min-h-11">
                        Annuler
                      </button>
                      <button type="submit" className="rounded-lg bg-claude px-4 py-1.5 text-sm font-medium text-ink-950 hover:brightness-110 max-md:min-h-11 max-md:flex-1">
                        Créer le PDF
                      </button>
                    </div>
                  </form>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {importing > 0 && (
            <div className="mb-5 overflow-hidden rounded-xl border border-ink-700">
              <div className="skeleton h-1.5" />
              <p className="px-4 py-2 text-xs text-ink-400">Import de {importing} PDF…</p>
            </div>
          )}

          {subfolders.length > 0 && (
            <motion.div variants={container} initial="hidden" animate="show" className="mb-10 grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-x-4 gap-y-7 pt-4">
              {subfolders.map((f) => {
                const c = folderContents(f.id);
                const parts = [c.pdfs.length ? plural(c.pdfs.length, "polycopié") : null, c.notes ? plural(c.notes, "fiche") : null, !c.pdfs.length && c.sub ? plural(c.sub, "dossier") : null].filter(Boolean);
                const papers = c.pdfs.slice(0, 3);
                const tilt = papers.length === 1 ? [0] : papers.length === 2 ? [-4, 5] : [-7, 1, 8];
                return (
                  <motion.button
                    key={f.id}
                    variants={item}
                    onClick={() => setSelected(f.id)}
                    className="group relative block h-[138px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude focus-visible:ring-offset-4 focus-visible:ring-offset-ink-900"
                  >
                    <span aria-hidden className="folder-back absolute inset-x-0 bottom-0 top-2" data-tab={KINDS.find((k) => k.id === f.kind)?.label.split(" ")[0] ?? "Dossier"} />
                    <span aria-hidden className="absolute inset-x-6 bottom-10 top-5 flex items-end justify-center">
                      {papers.length === 0 && <span className="h-[70%] w-[58%] rounded-t-[3px] bg-[#e9e5da] opacity-80" />}
                      {papers.map((d, i) => (
                        <span
                          key={d.id}
                          className="pdf-cover absolute bottom-0 h-full w-[46%] overflow-hidden rounded-t-[3px] transition-transform duration-300 ease-out group-hover:-translate-y-2"
                          style={{ transform: `translateX(${tilt[i] * 3.2}px) rotate(${tilt[i]}deg)`, transitionDelay: `${i * 40}ms` }}
                        >
                          <CoverImage id={d.id} size={d.size} />
                        </span>
                      ))}
                    </span>
                    <span className="folder-front absolute inset-x-0 bottom-0 flex h-[58%] flex-col justify-end px-4 pb-3">
                      <span className="block truncate text-sm font-medium text-[#f3e6d4]">{f.name}</span>
                      <span className="block truncate text-xs text-[#f3e6d4]/50">{parts.length ? parts.join(" · ") : "Vide"}</span>
                    </span>
                  </motion.button>
                );
              })}
            </motion.div>
          )}

          <h3 className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-300">
            <FileText size={13} /> Polycopiés
                <span className="rounded-full bg-white/5 px-1.5 py-px text-[10px] tabular-nums text-ink-400">{shownPdfs.length}</span>
                <span aria-hidden className="h-px flex-1 bg-white/6" />
          </h3>
          {shownPdfs.length === 0 ? (
            <button onClick={importDialog} className="mb-8 flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-ink-700 py-12 text-sm text-ink-500 transition hover:border-claude/60 hover:text-ink-300">
              <Upload size={22} />
              Glisse tes PDF ici, ou clique pour les choisir
            </button>
          ) : (
            <motion.div variants={container} initial="hidden" animate="show" className="mb-8 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
              {shownPdfs.map((d) => (
                <motion.div key={d.id} variants={item} className="glass group flex flex-col overflow-hidden rounded-xl transition hover:border-white/20">
                  <button onClick={() => p.onOpenPdf(d.id)} className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-claude">
                    <span className="relative block h-40 overflow-hidden border-b border-white/[0.06] bg-ink-850 pt-5">
                      <PdfCover id={d.id} size={d.size} pages={d.pages} tabs={marks[d.id]?.tabs} mastery={marks[d.id]?.mastery} />
                    </span>
                    <span className="block min-w-0 px-4 pb-3 pt-3">
                      <span className="line-clamp-2 text-sm font-medium leading-snug text-ink-100">{d.title}</span>
                      <span className="mt-1.5 flex items-center gap-2 text-xs text-ink-400">
                        {d.pages ? `${d.pages} pages` : "—"} · {formatSize(d.size)}
                        {d.indexed ? (
                          <span className="inline-flex items-center gap-1 text-saver"><Check size={12} /> indexé</span>
                        ) : (
                          <span className="text-ink-500">à indexer</span>
                        )}
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center gap-1 border-t border-white/5 px-2.5 py-1.5">
                    <button onClick={() => p.onGenerate({ pdf: d })} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-ink-300 hover:bg-white/5 hover:text-fusion max-md:min-h-10 max-md:text-[13px]">
                      <Sparkles size={13} /> Générer
                    </button>
                    <select
                      value={d.folder_id ?? ""}
                      onChange={async (e) => {
                        await api.updatePdf(d.id, { folderId: e.target.value || null, moveFolder: true }).catch((er) => p.onToast(errorMessage(er)));
                        p.onRefresh();
                      }}
                      className="min-w-0 flex-1 truncate rounded-lg bg-transparent px-1 py-1 text-xs text-ink-500 outline-none hover:bg-white/5 max-md:min-h-10"
                      title="Déplacer"
                    >
                      <option value="">Non classé</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    {confirmDel === d.id ? (
                      <button
                        onClick={async () => {
                          await api.deletePdf(d.id).catch((er) => p.onToast(errorMessage(er)));
                          setConfirmDel(null);
                          p.onRefresh();
                        }}
                        className="rounded-lg bg-red-500/15 px-2 py-1 text-xs text-red-300"
                      >
                        Confirmer
                      </button>
                    ) : (
                      <button onClick={() => setConfirmDel(d.id)} className="rounded-lg p-1.5 text-ink-500 opacity-0 transition hover:text-red-300 group-hover:opacity-100 max-md:p-3" title="Supprimer">
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </motion.div>
              ))}
            </motion.div>
          )}

          {shownNotes.length > 0 && (
            <>
              <h3 className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-300">
                <NotebookPen size={13} /> Fiches
                <span className="rounded-full bg-white/5 px-1.5 py-px text-[10px] tabular-nums text-ink-400">{shownNotes.length}</span>
                <span aria-hidden className="h-px flex-1 bg-white/6" />
              </h3>
              <motion.div variants={container} initial="hidden" animate="show" className="mb-8 grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
                {shownNotes.map((n) => (
                  <motion.button
                    key={n.id}
                    variants={item}
                    onClick={() => p.onOpenNote(n)}
                    className={`bristol ${isScience(n.folder_id) ? "grid-paper" : ""} group relative flex h-[168px] flex-col overflow-hidden px-4 pb-3 pl-10 pt-2.5 text-left transition duration-300 hover:-translate-y-1 hover:-rotate-[0.6deg] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude`}
                  >
                    {n.format === "pieges" && <span aria-hidden className="postit-corner" />}
                    <span className="flex h-[24px] items-center gap-1.5 text-[11px] text-[#7a756a]">
                      {n.format === "pieges" ? <ListChecks size={12} /> : <BookMarked size={12} />}
                      {{ synthese: "Fiche synthétique", complet: "Cours complet", pieges: "Fiche pièges" }[n.format] ?? "Fiche"}
                      <span className="ml-auto pr-3 tabular-nums">{new Date(n.updated_at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}</span>
                    </span>
                    <span className="line-clamp-1 text-[14px] font-semibold leading-[22px] text-[#1f1e1c]">{n.title}</span>
                    <span className="bristol-text line-clamp-4">{excerpt(n.content) || "Fiche vide pour l'instant."}</span>
                  </motion.button>
                ))}
              </motion.div>
            </>
          )}

          {shownChats.length > 0 && (
            <>
              <h3 className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-300">
                <MessageSquare size={13} /> Discussions liées
                <span aria-hidden className="h-px flex-1 bg-white/6" />
              </h3>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2">
                {shownChats.map((c) => (
                  <button key={c.id} onClick={() => p.onOpenChat(c)} className="flex items-center gap-2.5 rounded-xl border border-white/5 bg-ink-850/70 px-3.5 py-2.5 text-left text-sm text-ink-300 transition hover:border-white/12 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
                    <MessageSquare size={14} className="shrink-0 text-ink-500" />
                    <span className="truncate">{c.title}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      <AnimatePresence>
        {dragging && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-claude bg-ink-950/80 backdrop-blur-sm"
          >
            <motion.div animate={{ y: [0, -8, 0] }} transition={{ repeat: Infinity, duration: 1.6 }} className="flex flex-col items-center gap-3 text-ink-100">
              <Upload size={36} className="text-claude" />
              <span className="text-lg">Dépose tes PDF {current ? `dans « ${current.name} »` : "dans la bibliothèque"}</span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
