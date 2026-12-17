import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowUp, BookOpen, BookPlus, Brain, Database, Eye, FoldVertical, Lightbulb, Merge, Paperclip, Plus, Scissors, Square, X, Zap } from "lucide-react";
import { BottomSheet } from "./BottomSheet";
import type { Attachment, ChatFlags, ImageData, KeyStatus, PdfDoc, PendingImage, Settings } from "../lib/types";
import { CoverImage } from "./PdfCover";
import { extractPdfPagesFromBytes, readDroppedFile, renderPdfPagesAsImages } from "../lib/extract";
import { api } from "../lib/api";
import { LogoPulse } from "./Greeting";
import { formatChars, prettyModel } from "../lib/format";

/** Au-delà, un collage devient une pièce jointe (comme Claude Desktop) : la question reste lisible
 *  et le backend peut compresser/indexer le bloc séparément. */
const PASTE_TO_ATTACHMENT = 1500;
const OFFCONTEXT = 8000;

interface Props {
  settings: Settings | null;
  keys: KeyStatus;
  flags: ChatFlags;
  onFlags: (f: ChatFlags) => void;
  busy: boolean;
  liveIds: string[];
  onSend: (text: string, attachments: Attachment[]) => void;
  onStop: (ids: string[]) => void;
  onError: (msg: string) => void;
  centered?: boolean;
  images: PendingImage[];
  onRemoveImage: (id: string) => void;
  /** Images jointes depuis le disque, le presse-papiers ou un glisser-déposer. */
  onAddImages: (images: { image: ImageData; label: string }[]) => void;
  /** Texte injecté de l'extérieur (ex. « Analyse cette image »), avec un compteur pour le réappliquer. */
  preset?: { text: string; nonce: number } | null;
  placeholder?: string;
  libraryPdfs?: PdfDoc[];
  onOpenPdf?: (id: string) => void;
  /** Téléphone : saisie sur une ligne (＋ · texte · envoi), options dans un panneau du bas. */
  mobile?: boolean;
  /** Affiché juste au-dessus de la saisie (pastille modèles + mode sur téléphone). */
  topBar?: ReactNode;
  /** Discussion d'un cours créé par Claudio : texte, documents et photos envoyés dans le cours plutôt que dans la discussion. */
  onAddToCourse?: (text: string, attachments: Attachment[]) => void;
  /** Discussion d'un cours : demande à l'IA ce qui manque au cours. */
  onAskMissing?: () => void;
}

const FLAGS: { key: "caveman" | "ponytail" | "heavy" | "auto_fuse"; label: string; hint: string; icon: typeof Zap; color: string }[] = [
  { key: "caveman", label: "Concis", hint: "Seulement l'info utile, sans préambule", icon: Zap, color: "#e7b75f" },
  { key: "ponytail", label: "Code minimal", hint: "Le code le plus simple possible", icon: Scissors, color: "#7fc8a9" },
  { key: "heavy", label: "Raisonnement lourd", hint: "Claude passe sur le modèle le plus puissant", icon: Brain, color: "#f0997b" },
  { key: "auto_fuse", label: "Auto-fusion", hint: "Fusionne les deux réponses automatiquement", icon: Merge, color: "var(--color-fusion)" },
];

function Toggle({
  on,
  onClick,
  icon: Icon,
  label,
  title,
  color,
}: {
  on: boolean;
  onClick: () => void;
  icon: typeof Zap;
  label: string;
  title: string;
  color: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={on}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
        on ? "border-transparent text-ink-950" : "border-ink-700 text-ink-400 hover:border-ink-600 hover:text-ink-200"
      }`}
      style={on ? { background: color } : undefined}
    >
      <Icon size={12} strokeWidth={2.4} />
      {label}
    </button>
  );
}

function ProviderStatus({ label, ok, live, color }: { label: string; ok: boolean; live: boolean; color: string }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] text-ink-500"
      title={ok ? `${label} : clé configurée` : `${label} : aucune clé API (Paramètres)`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${live ? "animate-pulse-soft" : ""}`}
        style={{ background: ok ? color : "var(--color-ink-600)" }}
      />
      {label}
    </span>
  );
}

export function Composer(p: Props) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [libMenuOpen, setLibMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pasteCount = useRef(0);

  // Hauteur automatique du textarea
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + "px";
  }, [text]);

  useEffect(() => {
    if (!p.mobile) area.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!p.preset) return;
    setText(p.preset.text);
    requestAnimationFrame(() => {
      const el = area.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [p.preset?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const [reading, setReading] = useState<string | null>(null);

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    const images: { image: ImageData; label: string }[] = [];
    for (const f of list) {
      try {
        const r = await readDroppedFile(f, setReading);
        if (r.kind === "image") images.push({ image: r.image, label: r.label });
        else if (r.kind === "images") images.push(...r.images);
        else setAttachments((a) => [...a, r.attachment]);
      } catch (e) {
        p.onError(e instanceof Error ? e.message : String(e));
      }
    }
    setReading(null);
    if (images.length) p.onAddImages(images);
  };

  // Couverture des PDF joints depuis la Bibliothèque (clé : nom de la pièce jointe).
  const [libCovers, setLibCovers] = useState<Record<string, PdfDoc>>({});
  const attachLibraryPdf = async (pdf: PdfDoc) => {
    setLibMenuOpen(false);
    setReading(`Lecture de ${pdf.title}…`);
    try {
      const buf = await api.readPdf(pdf.id);
      const bytes = new Uint8Array(buf);
      const { pages, chars } = await extractPdfPagesFromBytes(bytes, (pg, tot) => setReading(`Lecture de ${pdf.title} — page ${pg}/${tot}`));
      if (!pdf.indexed) {
        api.indexPdf(pdf.id, pages).catch(() => {});
      }
      if (chars < 20 * Math.max(1, Math.min(pages.length, 5))) {
        const imgs = await renderPdfPagesAsImages(bytes, 6, (pg, tot) => setReading(`PDF scanné : ${pdf.title} — page ${pg}/${tot}`));
        if (imgs.length === 0) throw new Error(`« ${pdf.title} » ne contient aucun texte ni page exploitable.`);
        p.onAddImages(imgs.map((im) => ({ ...im, label: `${pdf.title} (${im.label})` })));
      } else {
        const content = pages
          .map((t, idx) => (t ? `[Page ${idx + 1}]\n${t}` : ""))
          .filter(Boolean)
          .join("\n\n");
        const name = pdf.file_name || `${pdf.title}.pdf`;
        setLibCovers((c) => ({ ...c, [name]: pdf }));
        setAttachments((a) => [...a, { name, content }]);
      }
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(null);
    }
  };

  const isCompact = text.trim().startsWith("/compact");
  const canSend = !p.busy && (text.trim().length > 0 || attachments.length > 0 || p.images.length > 0);

  const submit = () => {
    if (!canSend) return;
    p.onSend(text, isCompact ? [] : attachments);
    setText("");
    if (!isCompact) setAttachments([]);
  };

  const canAddToCourse = !p.busy && !isCompact && (text.trim().length > 0 || attachments.length > 0 || p.images.length > 0);
  const addToCourse = () => {
    if (!canAddToCourse || !p.onAddToCourse) return;
    p.onAddToCourse(text, attachments);
    setText("");
    setAttachments([]);
  };

  const flag = (k: keyof ChatFlags) => p.onFlags({ ...p.flags, [k]: !p.flags[k] });
  const live = p.liveIds.length > 0;
  const keysOk = (prov: "claude" | "gemini") =>
    p.settings?.[prov === "claude" ? "claude_backend" : "gemini_backend"] === "cli" || p.keys[prov];

  const sendButton = live ? (
    <button
      onClick={() => p.onStop(p.liveIds)}
      className={`grid place-items-center rounded-lg bg-ink-200 text-ink-950 transition hover:bg-white ${p.mobile ? "h-10 w-10 shrink-0 rounded-full" : "h-8 w-8"}`}
      title="Arrêter la génération"
    >
      <Square size={12} fill="currentColor" />
    </button>
  ) : (
    <motion.button
      whileTap={{ scale: 0.88 }}
      whileHover={canSend ? { scale: 1.06 } : undefined}
      onClick={submit}
      disabled={!canSend}
      className={`grid place-items-center rounded-lg bg-claude text-ink-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-ink-700 disabled:text-ink-500 ${p.mobile ? "h-10 w-10 shrink-0 rounded-full" : "h-8 w-8"}`}
      title="Envoyer (Entrée)"
    >
      <ArrowUp size={p.mobile ? 20 : 17} strokeWidth={2.5} />
    </motion.button>
  );

  const fileInputEl = (
    <input
      ref={fileInput}
      type="file"
      multiple
      hidden
      accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.markdown,.csv,.json,.tex,.html,.py,.js,.ts,.rs,.c,.cpp,.java,image/*,text/*"
      onChange={(e) => {
        if (e.target.files) addFiles(e.target.files);
        e.target.value = "";
      }}
    />
  );

  return (
    <div className={`mx-auto w-full max-w-3xl ${p.mobile ? "px-3 pb-2 pt-2" : `px-4 ${p.centered ? "" : "pb-4"}`}`}>
      {p.topBar}
      {(p.onAddToCourse || p.onAskMissing) && (
        <div className="mb-2 flex animate-rise-in flex-wrap items-center gap-2">
          {p.onAddToCourse && (
            <button
              type="button"
              onClick={addToCourse}
              disabled={!canAddToCourse}
              className="inline-flex items-center gap-1.5 rounded-full border border-fusion/40 bg-fusion/10 px-3 py-1.5 text-xs font-medium text-ink-100 transition hover:bg-fusion/20 disabled:cursor-not-allowed disabled:border-ink-700 disabled:bg-transparent disabled:text-ink-500 max-md:min-h-9"
              title="Envoie ton texte, tes photos et tes documents dans le cours (et pas dans la discussion) : Claudio les range au bon endroit, tu valides avant"
            >
              <BookPlus size={13} /> Ajouter au cours
            </button>
          )}
          {p.onAskMissing && (
            <button
              type="button"
              onClick={p.onAskMissing}
              disabled={p.busy}
              className="inline-flex items-center gap-1.5 rounded-full border border-ink-700 px-3 py-1.5 text-xs text-ink-300 transition hover:border-ink-500 hover:text-ink-100 disabled:opacity-40 max-md:min-h-9"
              title="L'IA liste ce qui manque à ton cours ; tu ajoutes ensuite ce qui t'intéresse"
            >
              <Lightbulb size={13} /> Que manque-t-il à ce cours ?
            </button>
          )}
        </div>
      )}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
        className={`glass relative rounded-2xl shadow-2xl shadow-black/30 transition ${live ? "thinking-border" : ""} ${
          dragging ? "ring-2 ring-claude" : "focus-within:ring-1 focus-within:ring-ink-600"
        }`}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-ink-900/80 text-sm text-ink-200">
            Dépose tes fichiers texte ici
          </div>
        )}

        {p.images.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {p.images.map((img) => (
              <motion.div
                key={img.id}
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="group relative overflow-hidden rounded-xl border border-ink-700"
              >
                <img src={`data:${img.media_type};base64,${img.data}`} alt={img.label} className="h-20 max-w-[180px] object-cover" />
                <span className="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-0.5 text-[10px] text-ink-200">{img.label}</span>
                <button
                  onClick={() => p.onRemoveImage(img.id)}
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-ink-200 opacity-0 transition group-hover:opacity-100"
                >
                  <X size={12} />
                </button>
              </motion.div>
            ))}
          </div>
        )}

        {reading && (
          <div className="mx-3 mt-3 flex items-center gap-2 rounded-xl border border-ink-700 bg-ink-800/80 px-3 py-1.5 text-xs text-ink-300">
            <LogoPulse size={14} />
            <span className="truncate">{reading}</span>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {attachments.map((a, i) => {
              const big = a.content.length > OFFCONTEXT;
              return (
                <div key={i} className="group flex items-center gap-2.5 rounded-xl border border-ink-700 bg-ink-800 py-1.5 pl-2 pr-1.5 text-xs">
                  {libCovers[a.name] ? (
                    <span className="pdf-cover block h-9 w-7 shrink-0 overflow-hidden rounded-[2px]">
                      <CoverImage id={libCovers[a.name].id} size={libCovers[a.name].size} />
                    </span>
                  ) : (
                    <span className="mini-sheet" aria-hidden />
                  )}
                  <span className="min-w-0">
                    <span className="block max-w-[200px] truncate text-ink-100">{a.name}</span>
                    <span className="block text-[10.5px] text-ink-500">{formatChars(a.content.length)}</span>
                  </span>
                  {big && p.settings?.offcontext_enabled && (
                    <span title="Sera indexé en FTS5 : seuls les extraits pertinents partiront à chaque question">
                      <Database size={11} className="text-gemini" />
                    </span>
                  )}
                  <button onClick={() => setAttachments((x) => x.filter((_, j) => j !== i))} className="rounded p-0.5 text-ink-500 hover:bg-ink-700 hover:text-ink-100">
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {p.mobile && FLAGS.some((f) => p.flags[f.key]) && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {FLAGS.filter((f) => p.flags[f.key]).map(({ key, label, icon: Icon, color }) => (
              <button
                key={key}
                type="button"
                onClick={() => flag(key)}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full pl-2.5 pr-2 text-[13px] font-medium text-ink-950"
                style={{ background: color }}
                aria-label={`Désactiver ${label}`}
              >
                <Icon size={13} strokeWidth={2.4} />
                {label}
                <X size={13} />
              </button>
            ))}
          </div>
        )}

        <div className={p.mobile ? "flex items-end gap-1.5 p-1.5" : ""}>
        {p.mobile && (
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink-300 active:bg-ink-700"
            aria-label="Joindre un fichier et options"
          >
            <Plus size={22} />
          </button>
        )}
        <textarea
          ref={area}
          value={text}
          rows={1}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.length) {
              e.preventDefault();
              addFiles(files);
              return;
            }
            const pasted = e.clipboardData.getData("text");
            if (pasted.length > PASTE_TO_ATTACHMENT) {
              e.preventDefault();
              pasteCount.current += 1;
              setAttachments((a) => [...a, { name: `collage-${pasteCount.current}.txt`, content: pasted }]);
            }
          }}
          placeholder={p.placeholder ?? (p.mobile ? (p.centered ? "Pose ta question…" : "Répondre…") : p.centered ? "Pose ta question à Claude et Gemini…" : "Répondre… (Maj+Entrée pour un saut de ligne, /compact pour résumer)")}
          enterKeyHint={p.mobile ? "send" : undefined}
          className={`block w-full resize-none bg-transparent text-[15px] leading-relaxed text-ink-100 placeholder:text-ink-500 focus:outline-none ${
            p.mobile ? "max-h-[30vh] min-w-0 flex-1 px-1 py-2" : "max-h-[40vh] px-4 pb-2 pt-3.5"
          }`}
        />
        {p.mobile && sendButton}
        </div>

        {isCompact && (
          <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg bg-ink-800 px-3 py-1.5 text-xs text-ink-300">
            <FoldVertical size={13} />
            <span>
              <b>/compact</b> [focus optionnel] — résume les anciens échanges avec {prettyModel(p.settings?.utility_model ?? "")} et garde les 2 derniers intacts.
            </span>
          </div>
        )}

        {p.mobile && fileInputEl}
        {!p.mobile && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="rounded-lg p-1.5 text-ink-400 transition hover:bg-ink-700 hover:text-ink-100"
            title="Joindre des fichiers : PDF, Word (.docx), images, texte, Markdown"
          >
            <Paperclip size={17} />
          </button>
          {p.libraryPdfs && p.libraryPdfs.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setLibMenuOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs transition ${
                  libMenuOpen ? "bg-ink-700 text-ink-100" : "text-ink-400 hover:bg-ink-700 hover:text-ink-100"
                }`}
                title="Joindre ou ouvrir un PDF de ta Bibliothèque"
              >
                <BookOpen size={14} />
                <span>PDF</span>
              </button>
              {libMenuOpen && (
                <div className="glass absolute bottom-full left-0 z-30 mb-2 max-h-64 w-72 overflow-y-auto rounded-xl p-1.5 shadow-2xl">
                  <div className="px-2 py-1 text-[10px] font-medium text-ink-500">
                    PDF de la Bibliothèque
                  </div>
                  {p.libraryPdfs.map((d) => (
                    <div key={d.id} className="flex items-center gap-1 rounded-lg hover:bg-white/5">
                      <button
                        type="button"
                        onClick={() => attachLibraryPdf(d)}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs text-ink-200"
                        title="Joindre le contenu de ce PDF au message"
                      >
                        <span className="pdf-cover block h-9 w-7 shrink-0 overflow-hidden rounded-[2px]">
                          <CoverImage id={d.id} size={d.size} />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate">{d.title}</span>
                          <span className="block text-[10.5px] text-ink-500">{d.pages ? `${d.pages} pages` : "PDF"}</span>
                        </span>
                      </button>
                      {p.onOpenPdf && (
                        <button
                          type="button"
                          onClick={() => {
                            setLibMenuOpen(false);
                            p.onOpenPdf!(d.id);
                          }}
                          className="rounded p-1.5 text-ink-500 hover:bg-white/10 hover:text-ink-100"
                          title="Ouvrir dans la visionneuse"
                        >
                          <Eye size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {fileInputEl}

          <Toggle
            on={p.flags.caveman}
            onClick={() => flag("caveman")}
            icon={Zap}
            label="Concis"
            color="#e7b75f"
            title="Mode Caveman : ni politesse, ni préambule, ni récapitulatif — seulement l'info utile, le code et les erreurs exactes"
          />
          <Toggle
            on={p.flags.ponytail}
            onClick={() => flag("ponytail")}
            icon={Scissors}
            label="Code minimal"
            color="#7fc8a9"
            title="Mode Ponytail (YAGNI) : bibliothèque standard et code existant avant toute nouvelle dépendance ou abstraction"
          />
          <Toggle
            on={p.flags.heavy}
            onClick={() => flag("heavy")}
            icon={Brain}
            label="Raisonnement lourd"
            color="#f0997b"
            title={`Mode Raisonnement Lourd : Claude passe sur ${prettyModel(p.settings?.heavy_model ?? "claude-opus-5-5")} — pour les cas cliniques complexes, la LCA ou la physiopathologie poussée`}
          />
          <Toggle
            on={p.flags.auto_fuse}
            onClick={() => flag("auto_fuse")}
            icon={Merge}
            label="Auto-fusion"
            color="var(--color-fusion)"
            title="Fusionner automatiquement les deux réponses (désactive pour les questions simples : bouton « Fusionner » à la demande)"
          />

          <div className="ml-auto flex items-center gap-3">
            <ProviderStatus label="Claude" ok={keysOk("claude")} live={live} color="var(--color-claude)" />
            <ProviderStatus label="Gemini" ok={keysOk("gemini")} live={live} color="var(--color-gemini)" />
            {sendButton}
          </div>
        </div>
        )}
      </div>

      {p.mobile && (
        <BottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)}>
          <button
            type="button"
            onClick={() => {
              setSheetOpen(false);
              fileInput.current?.click();
            }}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] text-ink-100 active:bg-ink-800"
          >
            <Paperclip size={19} className="text-ink-400" />
            Joindre un fichier
            <span className="ml-auto text-[12px] text-ink-500">PDF, Word, image, texte</span>
          </button>
          {p.libraryPdfs && p.libraryPdfs.length > 0 && (
            <>
              <div className="px-3 pb-1 pt-4 text-[12px] font-medium text-ink-500">PDF de la Bibliothèque</div>
              <div className="max-h-56 overflow-y-auto">
                {p.libraryPdfs.map((d) => (
                  <div key={d.id} className="flex items-center rounded-xl active:bg-ink-800">
                    <button
                      type="button"
                      onClick={() => {
                        setSheetOpen(false);
                        attachLibraryPdf(d);
                      }}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 text-left text-[15px] text-ink-200"
                    >
                      <span className="pdf-cover block h-10 w-8 shrink-0 overflow-hidden rounded-[2px]">
                        <CoverImage id={d.id} size={d.size} />
                      </span>
                      <span className="truncate">{d.title}</span>
                    </button>
                    {p.onOpenPdf && (
                      <button
                        type="button"
                        onClick={() => {
                          setSheetOpen(false);
                          p.onOpenPdf!(d.id);
                        }}
                        className="grid h-11 w-11 place-items-center text-ink-500"
                        aria-label="Ouvrir dans la visionneuse"
                      >
                        <Eye size={17} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="px-3 pb-1 pt-4 text-[12px] font-medium text-ink-500">Options</div>
          {FLAGS.map(({ key, label, hint, icon: Icon, color }) => {
            const on = p.flags[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => flag(key)}
                aria-pressed={on}
                className="flex min-h-14 w-full items-center gap-3 rounded-xl px-3 text-left active:bg-ink-800"
              >
                <Icon size={19} style={{ color: on ? color : undefined }} className={on ? "" : "text-ink-400"} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] text-ink-100">{label}</span>
                  <span className="block truncate text-[12.5px] text-ink-500">{hint}</span>
                </span>
                <span className={`relative h-6 w-10 shrink-0 rounded-full transition ${on ? "" : "bg-ink-700"}`} style={on ? { background: color } : undefined}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
                </span>
              </button>
            );
          })}
        </BottomSheet>
      )}
    </div>
  );
}
