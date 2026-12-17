import { createContext, memo, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkDirective from "remark-directive";
import rehypeKatex from "rehype-katex";
import { visit } from "unist-util-visit";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneDark } from "react-syntax-highlighter/dist/esm/styles/prism";
import { Activity, AlertTriangle, AppWindow, Check, ChevronDown, Code2, Copy, Pill, ShieldAlert, Shapes, Sparkles, Stethoscope } from "lucide-react";
import { motion } from "motion/react";
import { normalizeMath } from "../lib/format";
import { pdfPageImage } from "../lib/thumbs";
import { copyText } from "../lib/bridge";

/** Clic sur une citation [p. 14] : saute à la page dans le lecteur PDF ouvert. */
export const CitationContext = createContext<((page: number) => void) | null>(null);
/** PDF auquel renvoient les citations « p. N » (pour afficher la page au survol). */
export const CitationPdfContext = createContext<{ id: string; size: number } | null>(null);

/** Contenu affichable dans le panneau d'aperçu (équivalent des « artifacts »). */
export interface PreviewArtifact {
  kind: "html" | "svg";
  code: string;
  title: string;
}

/** Ouvre le panneau d'aperçu. Absent (impression, export) → simple bloc de code. */
export const PreviewContext = createContext<((a: PreviewArtifact) => void) | null>(null);

/** Bloc de code affichable en aperçu ? */
export function previewKind(lang: string, code: string): PreviewArtifact["kind"] | null {
  const l = lang.toLowerCase();
  const head = code.trimStart().slice(0, 200).toLowerCase();
  if (l === "svg" || ((l === "xml" || l === "") && head.startsWith("<svg"))) return "svg";
  if (l === "html" || l === "htm" || (l === "" && (head.startsWith("<!doctype html") || head.startsWith("<html")))) return "html";
  return null;
}

export function artifactTitle(kind: PreviewArtifact["kind"], code: string): string {
  const t = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(code)?.[1]?.trim();
  if (t) return t;
  const h = /<h1[^>]*>([^<]{1,80})<\/h1>/i.exec(code)?.[1]?.trim();
  if (h) return h;
  return kind === "svg" ? "Illustration SVG" : "Page HTML";
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-400 transition hover:bg-ink-700 hover:text-ink-100 active:scale-95"
      title="Copier"
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
      {label && <span>{done ? "Copié" : label}</span>}
    </button>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="not-prose my-4 overflow-hidden rounded-xl border border-ink-700 bg-ink-950">
      <div className="flex items-center justify-between border-b border-ink-800 bg-ink-850 px-3 py-1">
        <span className="font-mono text-[11px] uppercase tracking-wider text-ink-400">{lang || "texte"}</span>
        <CopyButton text={code} label="Copier" />
      </div>
      <SyntaxHighlighter
        language={lang || "text"}
        style={oneDark}
        PreTag="div"
        customStyle={{ margin: 0, padding: "14px 16px", background: "transparent", fontSize: "13px", lineHeight: 1.6 }}
        codeTagProps={{ style: { fontFamily: "var(--font-mono)" } }}
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

/** Carte cliquable façon Claude Desktop : ouvre la page rendue dans le panneau d'aperçu. */
function ArtifactCard({ kind, code, streaming }: { kind: PreviewArtifact["kind"]; code: string; streaming?: boolean }) {
  const open = useContext(PreviewContext);
  const [showCode, setShowCode] = useState(false);
  const title = artifactTitle(kind, code);
  const lines = code.split("\n").length;
  const Icon = kind === "svg" ? Shapes : AppWindow;
  return (
    <div className="not-prose my-4">
      <motion.button
        type="button"
        disabled={streaming}
        whileHover={streaming ? undefined : { y: -2 }}
        whileTap={streaming ? undefined : { scale: 0.985 }}
        onClick={() => open?.({ kind, code, title })}
        className="group flex w-full items-center gap-3.5 rounded-2xl border border-ink-700 bg-ink-900/80 p-3 text-left transition hover:border-claude/50 hover:bg-ink-850 disabled:cursor-progress"
      >
        <span className="relative grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-claude/25 via-fusion/20 to-gemini/25 text-ink-100">
          {streaming && <span className="skeleton absolute inset-0 opacity-60" />}
          <Icon size={22} className="relative" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink-100">{title}</span>
          <span className="block text-xs text-ink-500">
            {streaming ? "Écriture en cours…" : `${kind === "svg" ? "SVG" : "HTML"} · ${lines} lignes · cliquer pour afficher`}
          </span>
        </span>
        {!streaming && (
          <span className="rounded-lg bg-white/5 px-2.5 py-1.5 text-xs text-ink-300 transition group-hover:bg-claude group-hover:text-ink-950">Aperçu</span>
        )}
      </motion.button>
      <button
        type="button"
        onClick={() => setShowCode((v) => !v)}
        className="mt-1.5 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ink-500 hover:bg-white/5 hover:text-ink-200"
      >
        <Code2 size={12} /> {showCode ? "Masquer le code" : "Voir le code"}
        <ChevronDown size={12} className={`transition ${showCode ? "rotate-180" : ""}`} />
      </button>
      {showCode && <CodeBlock lang={kind} code={code} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mermaid (arbres décisionnels) — chargé à la demande, il est volumineux.
// ---------------------------------------------------------------------------

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
export function loadMermaid() {
  if (!mermaidReady) {
    mermaidReady = import("mermaid").then((m) => {
      m.default.initialize({
        startOnLoad: false,
        theme: "dark",
        securityLevel: "strict",
        fontFamily: "Inter, Segoe UI, sans-serif",
        themeVariables: { primaryColor: "#2a2927", primaryBorderColor: "#d97757", lineColor: "#8f8a81", primaryTextColor: "#ece8e1" },
      });
      return m.default;
    });
  }
  return mermaidReady;
}

function Mermaid({ code, streaming }: { code: string; streaming?: boolean }) {
  const id = "mmd-" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (streaming) return; // on attend la fin du bloc pour ne pas rendre un graphe incomplet
    let cancelled = false;
    loadMermaid()
      .then((m) => m.render(id, code))
      .then(({ svg }) => !cancelled && (setSvg(svg), setError(null)))
      .catch((e) => !cancelled && setError(String(e?.message ?? e)));
    return () => {
      cancelled = true;
    };
  }, [code, id, streaming]);

  if (svg) return <div className="mermaid-box not-prose" dangerouslySetInnerHTML={{ __html: svg }} />;
  if (error) return <CodeBlock lang="mermaid" code={code} />;
  return <div className="mermaid-box not-prose skeleton h-40" />;
}

// ---------------------------------------------------------------------------
// Blocs médicaux (remark-directive)
// ---------------------------------------------------------------------------

const MED: Record<string, { label: string; icon: typeof Pill }> = {
  clinique: { label: "Clinique", icon: Stethoscope },
  physiopath: { label: "Physiopathologie", icon: Activity },
  traitement: { label: "Traitement", icon: Pill },
  piege: { label: "Piège", icon: AlertTriangle },
  alerte: { label: "Alerte fiabilité", icon: ShieldAlert },
  ajout: { label: "Ajout IA", icon: Sparkles },
};

type MdNode = { type: string; name?: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };

function textOf(n: MdNode): string {
  return n.value ?? (n.children ?? []).map(textOf).join("");
}

/** :::clinique … ::: → <div class="med-block med-clinique">, :hors[…] → badge ; tout le reste redevient du texte. */
function remarkMedical() {
  return (tree: MdNode) => {
    visit(tree as never, (node: MdNode, index?: number, parent?: MdNode) => {
      if (node.type === "containerDirective") {
        const known = node.name && MED[node.name];
        node.data = { hName: "div", hProperties: { className: known ? `med-block med-${node.name}` : "med-block", "data-kind": node.name } };
      } else if (node.type === "textDirective" || node.type === "leafDirective") {
        const SPANS: Record<string, string> = { hors: "hors-poly", gap: "cloze-gap", fill: "cloze-fill" };
        if (node.name && SPANS[node.name]) {
          node.data = { hName: "span", hProperties: { className: SPANS[node.name] } };
        } else if (parent?.children && index !== undefined) {
          // « 10:30 », « Note:important »… ne sont pas des directives : on restitue le texte d'origine.
          const inner = textOf(node);
          parent.children[index] = { type: "text", value: `${node.type === "leafDirective" ? "::" : ":"}${node.name}${inner ? `[${inner}]` : ""}` };
        }
      }
    });
  };
}

/** [p. 14] → lien cliquable ; (Hors polycopié) → badge. Hors blocs de code. */
export function preprocess(md: string): string {
  return normalizeMath(md)
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .replace(/\[p\.\s?(\d+)(?:\s?[-–]\s?(\d+))?\](?!\()/g, (_, a, b) => `[p. ${a}${b ? `–${b}` : ""}](#page-${a})`)
            .replace(/\(?\s*Hors polycopi[ée]\s*\)?/gi, " :hors[Hors polycopié]"),
    )
    .join("");
}

function Citation({ href, children }: { href: string; children: ReactNode }) {
  const jump = useContext(CitationContext);
  const pdf = useContext(CitationPdfContext);
  const page = Number(href.slice("#page-".length));
  const [peek, setPeek] = useState<string | null | "loading">(null);
  const [open, setOpen] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const show = (e: { currentTarget: HTMLElement }) => {
    if (!pdf) return;
    // Bulle en position fixe, recalée dans la fenêtre ; sous la citation s'il manque de place au-dessus.
    const r = e.currentTarget.getBoundingClientRect();
    const W = 190;
    const H = 300;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - W / 2), window.innerWidth - W - 8);
    setOpen(r.top > H + 16 ? { left, bottom: window.innerHeight - r.top + 8 } : { left, top: r.bottom + 8 });
    if (peek === null) {
      setPeek("loading");
      pdfPageImage(pdf.id, pdf.size, page).then(setPeek, () => setPeek(null));
    }
  };
  return (
    <a
      href={href}
      className="cite-page relative"
      title={pdf ? undefined : jump ? `Aller à la page ${page} du PDF` : `Page ${page} du polycopié`}
      onMouseEnter={show}
      onMouseLeave={() => setOpen(null)}
      onFocus={show}
      onBlur={() => setOpen(null)}
      onClick={(e) => {
        e.preventDefault();
        jump?.(page);
      }}
    >
      {children}
      {pdf &&
        open &&
        createPortal(
          <span className="page-peek" role="tooltip" style={open}>
            {typeof peek === "string" && peek !== "loading" ? <img src={peek} alt={`Page ${page}`} /> : <span className="page-thumb block aspect-[3/4] animate-pulse-soft" />}
            <span className="page-peek-cap">Page {page}{jump ? " · clique pour l'ouvrir" : ""}</span>
          </span>,
          document.body,
        )}
    </a>
  );
}

/** Carte d'aperçu si un panneau est disponible, sinon bloc de code (impression, export). */
function PreviewAware({ kind, code, lang, streaming }: { kind: PreviewArtifact["kind"]; code: string; lang: string; streaming?: boolean }) {
  const open = useContext(PreviewContext);
  if (!open) return <CodeBlock lang={lang || kind} code={code} />;
  return <ArtifactCard kind={kind} code={code} streaming={streaming} />;
}

function makeComponents(streaming?: boolean): Components {
  return {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const match = /language-([\w+#-]+)/.exec(className || "");
      const text = String(children ?? "").replace(/\n$/, "");
      if (!match && !text.includes("\n")) return <code>{children}</code>;
      if (match?.[1] === "mermaid") return <Mermaid code={text} streaming={streaming} />;
      const kind = previewKind(match?.[1] ?? "", text);
      if (kind) return <PreviewAware kind={kind} code={text} lang={match?.[1] ?? ""} streaming={streaming} />;
      return <CodeBlock lang={match?.[1] ?? ""} code={text} />;
    },
    a: ({ href, children }) =>
      href?.startsWith("#page-") ? (
        <Citation href={href}>{children}</Citation>
      ) : (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      ),
    div: ({ node: _node, className, children, ...rest }) => {
      const kind = (rest as Record<string, unknown>)["data-kind"] as string | undefined;
      const meta = kind ? MED[kind] : undefined;
      if (!className?.includes("med-block")) return <div className={className}>{children}</div>;
      const Icon = meta?.icon ?? AlertTriangle;
      return (
        <div className={className}>
          <div className="med-label">
            <Icon size={13} strokeWidth={2.4} />
            {meta?.label ?? kind}
          </div>
          {children}
        </div>
      );
    },
  };
}

const staticComponents = makeComponents(false);
const streamingComponents = makeComponents(true);

/** Rendu Markdown médical : GFM, LaTeX, blocs :::clinique…, Mermaid, citations [p. X]. Pas de HTML brut. */
export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className={`answer prose max-w-none ${streaming ? "streaming" : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkDirective, remarkMedical]}
        rehypePlugins={[rehypeKatex]}
        components={streaming ? streamingComponents : staticComponents}
      >
        {preprocess(text)}
      </ReactMarkdown>
    </div>
  );
});
