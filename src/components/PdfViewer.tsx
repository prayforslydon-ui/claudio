import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence, motion } from "motion/react";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { copyText, listen } from "../lib/bridge";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Highlighter,
  Layers3,
  ListTree,
  Loader2,
  MessageCircleQuestion,
  NotebookPen,
  Search,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import type { Highlight, HighlightCategory, ImageData, PdfDoc, PdfHit } from "../lib/types";
import { LogoPulse } from "./Greeting";

export const HL_CATEGORIES: { id: HighlightCategory; label: string; color: string }[] = [
  { id: "definition", label: "Définition", color: "#93c5fd" },
  { id: "formule", label: "Formule / chiffre", color: "#86efac" },
  { id: "piege", label: "Piège d'examen", color: "#fca5a5" },
  { id: "cle", label: "À retenir", color: "#fde047" },
];

/** Même normalisation que `highlights::compact` côté Rust : minuscules, sans espaces ni tirets, ligatures dépliées. */
function compactChar(ch: string): string {
  if (/\s/.test(ch)) return "";
  switch (ch) {
    case "-":
    case "\u2010":
    case "\u2011":
    case "\u00ad":
      return "";
    case "\u2019":
    case "\u2018":
    case "\u02bc":
      return "'";
    case "\ufb00":
      return "ff";
    case "\ufb01":
      return "fi";
    case "\ufb02":
      return "fl";
    case "\ufb03":
      return "ffi";
    case "\ufb04":
      return "ffl";
    default:
      return ch.toLowerCase();
  }
}

function compact(s: string): string {
  let out = "";
  for (const ch of s) out += compactChar(ch);
  return out;
}

type HlBox = { id: string; category: HighlightCategory; x: number; y: number; w: number; h: number };

/** Place chaque passage sur le calque de texte de la page et renvoie ses rectangles (px, relatifs à la page). */
function locateHighlights(container: HTMLElement, page: HTMLElement, items: Highlight[]): HlBox[] {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let text = "";
  const map: { node: Text; off: number; len: number }[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    const data = node.data;
    let i = 0;
    for (const ch of data) {
      const piece = compactChar(ch);
      for (let k = 0; k < piece.length; k++) {
        text += piece[k];
        map.push({ node, off: i, len: ch.length });
      }
      i += ch.length;
    }
  }
  const origin = page.getBoundingClientRect();
  const boxes: HlBox[] = [];
  for (const h of items) {
    const q = compact(h.quote);
    if (q.length < 2) continue;
    const at = text.indexOf(q);
    if (at < 0) continue;
    const a = map[at];
    const b = map[at + q.length - 1];
    const range = document.createRange();
    try {
      range.setStart(a.node, a.off);
      range.setEnd(b.node, b.off + b.len);
    } catch {
      continue;
    }
    for (const r of Array.from(range.getClientRects())) {
      if (r.width < 1 || r.height < 1) continue;
      boxes.push({ id: h.id, category: h.category, x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
    }
  }
  return boxes;
}

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const NO_HIGHLIGHTS: Highlight[] = [];

interface Props {
  pdf: PdfDoc;
  jump?: { page: number; nonce: number };
  onIndexed: () => void;
  onExplain: (text: string, page: number) => void;
  onMakeCard: (text: string, page: number) => void;
  onAddToNote: (text: string, page: number) => void;
  onSnip: (img: ImageData, page: number) => void;
  onGenerate: () => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
}

type OutlineItem = { title: string; page: number | null; depth: number };

async function flattenOutline(doc: PDFDocumentProxy): Promise<OutlineItem[]> {
  const out: OutlineItem[] = [];
  const raw = (await doc.getOutline()) ?? [];
  const walk = async (items: typeof raw, depth: number) => {
    for (const it of items) {
      let page: number | null = null;
      try {
        const dest = typeof it.dest === "string" ? await doc.getDestination(it.dest) : it.dest;
        if (Array.isArray(dest) && dest[0]) page = (await doc.getPageIndex(dest[0])) + 1;
      } catch {
        /* destination invalide : on garde le titre */
      }
      out.push({ title: it.title, page, depth });
      if (it.items?.length) await walk(it.items, depth + 1);
    }
  };
  await walk(raw, 0);
  return out;
}

/** Une page : canvas haute définition + calque de texte sélectionnable, rendus seulement à l'approche de l'écran. */
function PageView({
  doc,
  index,
  scale,
  baseSize,
  snipping,
  onSnip,
  highlights,
  flash,
}: {
  doc: PDFDocumentProxy;
  index: number;
  scale: number;
  baseSize: { w: number; h: number };
  snipping: boolean;
  onSnip: (img: ImageData, page: number) => void;
  highlights: Highlight[];
  flash?: string | null;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textDiv = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [size, setSize] = useState(baseSize);
  const [rendered, setRendered] = useState(false);
  const [rect, setRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [textReady, setTextReady] = useState(0);
  const [boxes, setBoxes] = useState<HlBox[]>([]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const page: PDFPageProxy = await doc.getPage(index + 1);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      setSize({ w: viewport.width / scale, h: viewport.height / scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const c = canvas.current!;
      const hi = page.getViewport({ scale: scale * dpr });
      c.width = Math.floor(hi.width);
      c.height = Math.floor(hi.height);
      c.style.width = `${Math.floor(viewport.width)}px`;
      c.style.height = `${Math.floor(viewport.height)}px`;
      task = page.render({ canvasContext: c.getContext("2d")!, viewport: hi });
      try {
        await task.promise;
      } catch {
        return; // rendu annulé (zoom pendant le rendu)
      }
      if (cancelled) return;
      setRendered(true);
      const t = textDiv.current!;
      t.replaceChildren();
      const content = await page.getTextContent();
      if (cancelled) return;
      const layer = new pdfjs.TextLayer({ textContentSource: content, container: t, viewport });
      await layer.render().catch(() => {});
      if (!cancelled) setTextReady((n) => n + 1);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, scale, doc, index]);

  // Surlignages : recalculés quand le calque de texte est prêt (rendu, zoom) ou que la liste change.
  useEffect(() => {
    if (!textReady || !textDiv.current || !wrap.current) return;
    setBoxes(highlights.length ? locateHighlights(textDiv.current, wrap.current, highlights) : []);
  }, [textReady, highlights]);

  const pageNo = index + 1;
  const w = size.w * scale;
  const h = size.h * scale;

  const finishSnip = () => {
    if (!rect || !canvas.current) return setRect(null);
    const x = Math.min(rect.x0, rect.x1);
    const y = Math.min(rect.y0, rect.y1);
    const rw = Math.abs(rect.x1 - rect.x0);
    const rh = Math.abs(rect.y1 - rect.y0);
    setRect(null);
    if (rw < 12 || rh < 12) return;
    const c = canvas.current;
    const k = c.width / c.clientWidth;
    const maxW = 1600;
    const outScale = Math.min(1, maxW / (rw * k));
    const out = document.createElement("canvas");
    out.width = Math.round(rw * k * outScale);
    out.height = Math.round(rh * k * outScale);
    out.getContext("2d")!.drawImage(c, x * k, y * k, rw * k, rh * k, 0, 0, out.width, out.height);
    const data = out.toDataURL("image/png").split(",")[1];
    onSnip({ media_type: "image/png", data }, pageNo);
  };

  return (
    <div
      ref={wrap}
      data-page={pageNo}
      className="pdf-page"
      style={{ width: w, height: h, "--scale-factor": scale, "--user-unit": 1, "--total-scale-factor": scale } as CSSProperties}
    >
      {!rendered && <div className="skeleton absolute inset-0 rounded" />}
      <canvas ref={canvas} />
      {boxes.length > 0 && (
        <div className="hl-layer">
          {boxes.map((b, i) => (
            <div
              key={`${b.id}-${i}`}
              className={`hl hl-${b.category} ${flash === b.id ? "hl-flash" : ""}`}
              style={{ left: b.x, top: b.y, width: b.w, height: b.h, animationDelay: `${Math.min(i * 40, 600)}ms` }}
            />
          ))}
        </div>
      )}
      <div ref={textDiv} className="textLayer" />
      {snipping && (
        <div
          className="snip-overlay"
          onMouseDown={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setRect({ x0: e.clientX - b.left, y0: e.clientY - b.top, x1: e.clientX - b.left, y1: e.clientY - b.top });
          }}
          onMouseMove={(e) => {
            if (!rect) return;
            const b = e.currentTarget.getBoundingClientRect();
            setRect({ ...rect, x1: e.clientX - b.left, y1: e.clientY - b.top });
          }}
          onMouseUp={finishSnip}
          onMouseLeave={() => rect && finishSnip()}
        >
          {rect && (
            <div
              className="snip-rect"
              style={{
                left: Math.min(rect.x0, rect.x1),
                top: Math.min(rect.y0, rect.y1),
                width: Math.abs(rect.x1 - rect.x0),
                height: Math.abs(rect.y1 - rect.y0),
              }}
            />
          )}
        </div>
      )}
      <span className="pointer-events-none absolute -bottom-5 right-1 text-[10px] text-ink-500">{pageNo}</span>
    </div>
  );
}

export function PdfViewer(p: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [baseSize, setBaseSize] = useState({ w: 595, h: 842 });
  const [scale, setScale] = useState(1);
  const [current, setCurrent] = useState(1);
  const [indexing, setIndexing] = useState<number | null>(null);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [showOutline, setShowOutline] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<PdfHit[] | null>(null);
  const [snipping, setSnipping] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; text: string; page: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fitted = useRef(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [hidden, setHidden] = useState<Set<HighlightCategory>>(new Set());
  const [hlPanel, setHlPanel] = useState(false);
  const [hlMenu, setHlMenu] = useState(false);
  const [hlRange, setHlRange] = useState({ from: "", to: "" });
  const [hlBusy, setHlBusy] = useState<{ done: number; total: number } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    setHighlights([]);
    api.listHighlights(p.pdf.id).then(setHighlights).catch(() => {});
    const sub = listen<{ pdf_id: string; done: number; total: number }>("claudio:hl-progress", ({ payload }) => {
      if (payload.pdf_id === p.pdf.id) setHlBusy({ done: payload.done, total: payload.total });
    });
    return () => {
      sub.then((un) => un());
    };
  }, [p.pdf.id]);

  const byPage = useMemo(() => {
    const m = new Map<number, Highlight[]>();
    for (const h of highlights) {
      if (hidden.has(h.category)) continue;
      const list = m.get(h.page) ?? [];
      list.push(h);
      m.set(h.page, list);
    }
    return m;
  }, [highlights, hidden]);

  const runAiHighlight = async () => {
    if (!doc) return;
    const from = Math.max(1, Number(hlRange.from) || current);
    const to = Math.min(doc.numPages, Math.max(from, Number(hlRange.to) || Math.min(doc.numPages, from + 9)));
    setHlMenu(false);
    setHlBusy({ done: 0, total: to - from + 1 });
    try {
      const added = await api.aiHighlightPdf(p.pdf.id, from, to);
      setHighlights(await api.listHighlights(p.pdf.id));
      setHidden(new Set());
      p.onToast(
        added.length
          ? `${added.length} passages surlignés (p. ${from}–${to}). Chaque passage a été vérifié mot pour mot dans le PDF.`
          : "Aucun nouveau passage à surligner sur ces pages.",
        "info",
      );
    } catch (e) {
      p.onToast(errorMessage(e));
    } finally {
      setHlBusy(null);
    }
  };

  const addUserHighlight = async (text: string, page: number, category: HighlightCategory) => {
    try {
      const h = await api.addHighlight(p.pdf.id, page, text, category);
      setHighlights((x) => [...x, h]);
      setHidden((s) => {
        const n = new Set(s);
        n.delete(category);
        return n;
      });
    } catch (e) {
      p.onToast(errorMessage(e));
    }
  };

  const removeHighlight = async (id: string) => {
    await api.deleteHighlight(id).catch((e) => p.onToast(errorMessage(e)));
    setHighlights((x) => x.filter((h) => h.id !== id));
  };

  // Chargement + indexation FTS5 au premier affichage.
  useEffect(() => {
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    fitted.current = false;
    (async () => {
      try {
        const buf = await api.readPdf(p.pdf.id);
        const d = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
        loaded = d;
        if (cancelled) return;
        const first = await d.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        setBaseSize({ w: vp.width, h: vp.height });
        setDoc(d);
        flattenOutline(d).then((o) => !cancelled && setOutline(o)).catch(() => {});
        if (!p.pdf.indexed) {
          setIndexing(0);
          const pages: string[] = [];
          for (let i = 1; i <= d.numPages; i++) {
            const page = await d.getPage(i);
            const tc = await page.getTextContent();
            pages.push(tc.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : " ") : "")).join(""));
            if (cancelled) return;
            setIndexing(i / d.numPages);
          }
          await api.indexPdf(p.pdf.id, pages);
          setIndexing(null);
          const chars = pages.join("").trim().length;
          p.onToast(
            chars < 200 * d.numPages * 0.1
              ? "PDF indexé, mais très peu de texte trouvé (scan ?). Utilise la capture de zone pour les images."
              : `Polycopié indexé : ${d.numPages} pages prêtes pour la recherche et les citations.`,
            "info",
          );
          p.onIndexed();
        }
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
      loaded?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.pdf.id]);

  // Ajustement à la largeur du panneau au premier rendu.
  useEffect(() => {
    if (!doc || fitted.current || !scroller.current) return;
    fitted.current = true;
    const avail = scroller.current.clientWidth - (scroller.current.clientWidth < 600 ? 16 : 48);
    setScale(Math.max(0.5, Math.min(2.2, avail / baseSize.w)));
  }, [doc, baseSize.w]);

  // Suivi de la page courante.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    const onScroll = () => {
      const mid = el.scrollTop + el.clientHeight * 0.35;
      const pages = el.querySelectorAll<HTMLElement>("[data-page]");
      for (const pg of pages) {
        if (pg.offsetTop + pg.offsetHeight > mid) {
          setCurrent(Number(pg.dataset.page));
          break;
        }
      }
      setMenu(null);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [doc]);

  const goto = useCallback((page: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    if (doc && p.jump) setTimeout(() => goto(p.jump!.page), 120);
  }, [p.jump?.nonce, doc, goto]); // eslint-disable-line react-hooks/exhaustive-deps

  // Recherche plein texte (FTS5, côté Rust).
  useEffect(() => {
    if (!query.trim()) return setHits(null);
    const t = setTimeout(() => {
      api.searchPdf(p.pdf.id, query).then(setHits).catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query, p.pdf.id]);

  const onMouseUp = () => {
    if (snipping) return;
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!sel || text.length < 3 || sel.rangeCount === 0) return;
    const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
    const pageEl = node?.closest<HTMLElement>("[data-page]");
    if (!pageEl) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    setMenu({ x: r.left + r.width / 2, y: r.top, text, page: Number(pageEl.dataset.page) });
  };

  const pages = useMemo(() => (doc ? Array.from({ length: doc.numPages }, (_, i) => i) : []), [doc]);
  const act = (fn: (t: string, p: number) => void) => () => {
    if (!menu) return;
    fn(menu.text, menu.page);
    setMenu(null);
    window.getSelection()?.removeAllRanges();
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-ink-950/50">
      {/* Barre d'outils */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-white/5 px-3 py-2 text-xs">
        <button onClick={() => setShowOutline((v) => !v)} className={`rounded-md p-1.5 ${showOutline ? "bg-white/10 text-ink-100" : "text-ink-400 hover:text-ink-100"}`} title="Sommaire">
          <ListTree size={15} />
        </button>
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button onClick={() => goto(Math.max(1, current - 1))} className="rounded-md p-1.5 text-ink-400 hover:text-ink-100">
          <ChevronLeft size={15} />
        </button>
        <input
          value={current}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (n >= 1 && doc && n <= doc.numPages) goto(n);
          }}
          className="w-9 rounded bg-ink-900 py-0.5 text-center font-mono text-ink-100 outline-none"
        />
        <span className="text-ink-500">/ {doc?.numPages ?? "…"}</span>
        <button onClick={() => doc && goto(Math.min(doc.numPages, current + 1))} className="rounded-md p-1.5 text-ink-400 hover:text-ink-100">
          <ChevronRight size={15} />
        </button>
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button onClick={() => setScale((s) => Math.max(0.4, s - 0.15))} className="rounded-md p-1.5 text-ink-400 hover:text-ink-100" title="Zoom arrière">
          <ZoomOut size={15} />
        </button>
        <span className="w-10 text-center font-mono text-ink-400">{Math.round(scale * 100)}%</span>
        <button onClick={() => setScale((s) => Math.min(3.5, s + 0.15))} className="rounded-md p-1.5 text-ink-400 hover:text-ink-100" title="Zoom avant">
          <ZoomIn size={15} />
        </button>
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button
          onClick={() => setSnipping((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 ${snipping ? "bg-claude text-ink-950" : "text-ink-400 hover:text-ink-100"}`}
          title="Capture de zone : sélectionne un schéma, un ECG ou une radio pour l'envoyer aux IA"
        >
          <Crop size={14} /> Capture
        </button>
        <div className="relative">
          <button
            onClick={() => setHlMenu((v) => !v)}
            disabled={!p.pdf.indexed || !!hlBusy}
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 disabled:opacity-50 ${hlMenu ? "bg-white/10 text-ink-100" : "text-ink-400 hover:text-ink-100"}`}
            title="Surlignage : l'IA repère définitions, formules et pièges d'examen"
          >
            {hlBusy ? <LogoPulse size={14} /> : <Highlighter size={14} />}
            {hlBusy ? `Surlignage ${hlBusy.done}/${hlBusy.total}` : "Surligner"}
          </button>
          <AnimatePresence>
            {hlMenu && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="glass absolute left-0 top-full z-30 mt-2 w-72 rounded-xl p-3 shadow-2xl"
              >
                <p className="mb-2 text-[12px] font-medium text-ink-100">Surlignage automatique par l'IA</p>
                <div className="mb-3 flex items-center gap-2 text-[11px] text-ink-400">
                  Pages
                  <input
                    value={hlRange.from}
                    onChange={(e) => setHlRange({ ...hlRange, from: e.target.value.replace(/\D/g, "") })}
                    placeholder={String(current)}
                    className="w-12 rounded bg-ink-900 py-1 text-center text-ink-100 outline-none ring-1 ring-ink-700"
                  />
                  à
                  <input
                    value={hlRange.to}
                    onChange={(e) => setHlRange({ ...hlRange, to: e.target.value.replace(/\D/g, "") })}
                    placeholder={String(Math.min(doc?.numPages ?? current, current + 9))}
                    className="w-12 rounded bg-ink-900 py-1 text-center text-ink-100 outline-none ring-1 ring-ink-700"
                  />
                  <span className="text-ink-500">(60 max)</span>
                </div>
                <div className="mb-3 space-y-1">
                  {HL_CATEGORIES.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-300">
                      <input
                        type="checkbox"
                        checked={!hidden.has(c.id)}
                        onChange={() =>
                          setHidden((s) => {
                            const n = new Set(s);
                            n.has(c.id) ? n.delete(c.id) : n.add(c.id);
                            return n;
                          })
                        }
                        className="accent-claude"
                      />
                      <span className="h-3 w-5 rounded-sm" style={{ background: c.color }} />
                      {c.label}
                      <span className="ml-auto text-ink-500">{highlights.filter((h) => h.category === c.id).length}</span>
                    </label>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button onClick={runAiHighlight} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-claude py-1.5 text-[12px] font-semibold text-ink-950">
                    <Sparkles size={13} /> Surligner
                  </button>
                  <button
                    onClick={() => {
                      setHlPanel((v) => !v);
                      setHlMenu(false);
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-[12px] text-ink-300 hover:bg-white/5"
                  >
                    Liste ({highlights.length})
                  </button>
                </div>
                {highlights.some((h) => h.source === "ia") && (
                  <button
                    onClick={async () => {
                      await api.clearAiHighlights(p.pdf.id, null, null).catch((e) => p.onToast(errorMessage(e)));
                      setHighlights((x) => x.filter((h) => h.source !== "ia"));
                      setHlMenu(false);
                    }}
                    className="mt-2 w-full rounded-lg py-1 text-[11px] text-ink-500 hover:bg-white/5 hover:text-red-300"
                  >
                    Effacer tous les surlignages de l'IA
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <div className="relative ml-auto">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={p.pdf.indexed ? "Rechercher dans le poly…" : "Indexation…"}
            disabled={!p.pdf.indexed && indexing !== null}
            className="w-40 rounded-lg bg-ink-900 py-1.5 pl-8 pr-7 md:w-52 text-xs text-ink-100 placeholder:text-ink-500 outline-none ring-1 ring-transparent focus:ring-ink-600"
          />
          {query && (
            <button onClick={() => setQuery("")} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-100">
              <X size={12} />
            </button>
          )}
          <AnimatePresence>
            {hits && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="glass absolute right-0 top-full z-30 mt-2 max-h-80 w-80 overflow-y-auto rounded-xl p-1 shadow-2xl"
              >
                {hits.length === 0 && <p className="p-3 text-xs text-ink-500">Aucun résultat.</p>}
                {hits.map((h, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      goto(h.page);
                      setHits(null);
                    }}
                    className="block w-full rounded-lg px-3 py-2 text-left hover:bg-white/5"
                  >
                    <span className="mr-2 rounded bg-gemini/15 px-1.5 py-0.5 text-[10px] font-semibold text-gemini">p. {h.page}</span>
                    <span className="text-[12px] leading-snug text-ink-300">
                      {h.text.split(/(«[^»]*»)/).map((part, j) =>
                        part.startsWith("«") ? (
                          <mark key={j} className="rounded bg-claude/30 px-0.5 text-ink-100">
                            {part.slice(1, -1)}
                          </mark>
                        ) : (
                          part
                        ),
                      )}
                    </span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <motion.button
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.95 }}
          onClick={p.onGenerate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-fusion/90 px-3 py-1.5 font-medium text-ink-950"
          title="Générer une fiche, des flashcards ou des QCM depuis ce PDF"
        >
          <Sparkles size={13} /> Générer
        </motion.button>
      </div>

      {indexing !== null && (
        <div className="shrink-0 border-b border-white/5 px-4 py-2">
          <div className="mb-1 flex justify-between text-[11px] text-ink-400">
            <span>Indexation du polycopié pour la recherche et les citations…</span>
            <span>{Math.round(indexing * 100)} %</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-ink-800">
            <motion.div className="h-full rounded-full bg-gradient-to-r from-claude via-fusion to-gemini" animate={{ width: `${indexing * 100}%` }} />
          </div>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <AnimatePresence>
          {showOutline && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 240, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              className="shrink-0 overflow-y-auto border-r border-white/5 bg-ink-950/60"
            >
              <div className="p-2">
                {outline.length === 0 && <p className="p-3 text-xs text-ink-500">Ce PDF n'a pas de sommaire intégré.</p>}
                {outline.map((o, i) => (
                  <button
                    key={i}
                    disabled={!o.page}
                    onClick={() => o.page && goto(o.page)}
                    className="flex w-full items-baseline gap-2 rounded-lg py-1.5 pr-2 text-left text-xs text-ink-300 hover:bg-white/5 hover:text-ink-100 disabled:opacity-50"
                    style={{ paddingLeft: 8 + o.depth * 12 }}
                  >
                    <span className="min-w-0 flex-1 truncate">{o.title}</span>
                    {o.page && <span className="font-mono text-[10px] text-ink-500">{o.page}</span>}
                  </button>
                ))}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        <div
          ref={scroller}
          onMouseUp={onMouseUp}
          // Tactile : la sélection (appui long) se termine après le relâchement.
          onTouchEnd={() => setTimeout(onMouseUp, 400)}
          className="min-w-0 flex-1 overflow-auto px-2 py-4 md:px-6 md:py-6"
        >
          {error && <p className="m-auto max-w-md rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">Impossible d'ouvrir le PDF : {error}</p>}
          {!doc && !error && (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-ink-400">
              <Loader2 size={16} className="animate-spin" /> Ouverture du polycopié…
            </div>
          )}
          {doc &&
            pages.map((i) => (
              <PageView
                key={i}
                doc={doc}
                index={i}
                scale={scale}
                baseSize={baseSize}
                snipping={snipping}
                onSnip={(img, pg) => (p.onSnip(img, pg), setSnipping(false))}
                highlights={byPage.get(i + 1) ?? NO_HIGHLIGHTS}
                flash={flash}
              />
            ))}
        </div>

        <AnimatePresence>
          {hlPanel && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 280, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              className="shrink-0 overflow-y-auto border-l border-white/5 bg-ink-950/60"
            >
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-white/5 bg-ink-950/90 px-3 py-2 text-xs font-medium text-ink-200 backdrop-blur">
                <Highlighter size={13} className="text-claude" /> Surlignages
                <button onClick={() => setHlPanel(false)} className="ml-auto rounded p-1 text-ink-500 hover:text-ink-100">
                  <X size={13} />
                </button>
              </div>
              {highlights.length === 0 && <p className="p-4 text-xs text-ink-500">Aucun surlignage. Lance « Surligner » ou sélectionne un passage et choisis une couleur.</p>}
              <div className="space-y-1 p-2">
                {highlights
                  .filter((h) => !hidden.has(h.category))
                  .map((h) => {
                    const cat = HL_CATEGORIES.find((c) => c.id === h.category) ?? HL_CATEGORIES[3];
                    return (
                      <div key={h.id} className="group rounded-lg px-2 py-1.5 hover:bg-white/5">
                        <button
                          onClick={() => {
                            goto(h.page);
                            setFlash(h.id);
                            setTimeout(() => setFlash(null), 3000);
                          }}
                          className="block w-full text-left"
                        >
                          <span className="flex items-center gap-1.5 text-[10px] text-ink-500">
                            <span className="h-2 w-2 rounded-full" style={{ background: cat.color }} />
                            {cat.label} · p. {h.page}
                            {h.source === "user" && " · toi"}
                          </span>
                          <span className="mt-0.5 line-clamp-3 block text-[12px] leading-snug text-ink-200">{h.quote}</span>
                          {h.note && <span className="mt-0.5 block text-[11px] italic text-ink-500">{h.note}</span>}
                        </button>
                        <button
                          onClick={() => removeHighlight(h.id)}
                          className="mt-1 hidden items-center gap-1 text-[10px] text-ink-500 hover:text-red-300 group-hover:inline-flex"
                        >
                          <Trash2 size={10} /> Retirer
                        </button>
                      </div>
                    );
                  })}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {snipping && (
          <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="glass absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full px-4 py-2 text-xs text-ink-200 shadow-xl">
            Trace un rectangle autour du schéma, de l'ECG ou de l'image à analyser · <button onClick={() => setSnipping(false)} className="text-claude">Annuler</button>
          </motion.div>
        )}
      </div>

      {/* Menu contextuel de sélection */}
      <AnimatePresence>
        {menu && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.96 }}
            transition={{ duration: 0.15 }}
            style={{ left: menu.x, top: menu.y - 10 }}
            className="glass fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-xl p-1 text-xs shadow-2xl"
            onMouseDown={(e) => e.preventDefault()}
          >
            <button onClick={act(p.onExplain)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-ink-100 hover:bg-white/10">
              <MessageCircleQuestion size={13} className="text-claude" /> Expliquer
            </button>
            <button onClick={act(p.onMakeCard)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-ink-100 hover:bg-white/10">
              <Layers3 size={13} className="text-fusion" /> Créer une flashcard
            </button>
            <button onClick={act(p.onAddToNote)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-ink-100 hover:bg-white/10">
              <NotebookPen size={13} className="text-saver" /> Ajouter à ma fiche
            </button>
            <span className="mx-0.5 h-4 w-px bg-white/10" />
            {HL_CATEGORIES.map((c) => (
              <button
                key={c.id}
                onClick={act((t, pg) => addUserHighlight(t, pg, c.id))}
                className="grid h-6 w-6 place-items-center rounded-md hover:bg-white/10"
                title={`Surligner : ${c.label}`}
              >
                <span className="h-3 w-3 rounded-full ring-1 ring-black/20" style={{ background: c.color }} />
              </button>
            ))}
            <span className="mx-0.5 h-4 w-px bg-white/10" />
            <button
              onClick={act((t) => copyText(t))}
              className="rounded-lg p-1.5 text-ink-400 hover:bg-white/10 hover:text-ink-100"
              title="Copier"
            >
              <Copy size={13} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
