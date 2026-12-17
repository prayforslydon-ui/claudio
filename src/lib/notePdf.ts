/**
 * Fiche Markdown → vrai PDF (texte sélectionnable), mis en page pour l'impression.
 * - Titres, listes, tableaux, citations, code, blocs médicaux colorés (:::clinique…) ;
 * - arbres Mermaid rendus en image (thème clair) ;
 * - formules LaTeX conservées sous forme de texte TeX (pdfmake ne compose pas les maths).
 * Les bibliothèques (pdfmake, unified, mermaid) sont chargées à la demande.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkDirective from "remark-directive";
import { loadMermaid, preprocess } from "../components/Markdown";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Block = any;
type Inline = any;
type MdNode = {
  type: string;
  name?: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  lang?: string | null;
  url?: string;
  alt?: string;
  align?: (string | null)[];
  children?: MdNode[];
};

const ACCENT = "#b4532f";
const PAGE_WIDTH = 499; // A4 (595 pt) − marges 48 + 48

const MED: Record<string, { label: string; color: string; tint: string }> = {
  clinique: { label: "CLINIQUE", color: "#2563eb", tint: "#eef4ff" },
  physiopath: { label: "PHYSIOPATHOLOGIE", color: "#9333ea", tint: "#f6efff" },
  traitement: { label: "TRAITEMENT", color: "#16a34a", tint: "#eefaf2" },
  piege: { label: "PIÈGE", color: "#d97706", tint: "#fff7e8" },
  alerte: { label: "ALERTE FIABILITÉ", color: "#dc2626", tint: "#fff0f0" },
  ajout: { label: "AJOUT IA", color: "#7c5cc4", tint: "#f4effd" },
};

// ---------------------------------------------------------------------------
// Mermaid → PNG
// ---------------------------------------------------------------------------

let mermaidCount = 0;

async function mermaidImage(code: string): Promise<{ image: string; width: number } | null> {
  try {
    const mermaid = await loadMermaid();
    // Thème clair et libellés en SVG pur (pas de <foreignObject>, qui bloquerait l'export en image).
    const init = '%%{init: {"theme":"default","htmlLabels":false,"flowchart":{"htmlLabels":false}}}%%\n';
    const { svg } = await mermaid.render(`pdf-mermaid-${++mermaidCount}`, init + code);
    return await svgToPng(svg);
  } catch {
    return null;
  }
}

function svgToPng(svg: string): Promise<{ image: string; width: number } | null> {
  const vb = /viewBox="\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*"/.exec(svg);
  const w = vb ? Number(vb[1]) : 600;
  const h = vb ? Number(vb[2]) : 400;
  const sized = svg.replace(/<svg([^>]*?)\swidth="[^"]*"/, "<svg$1").replace("<svg", `<svg width="${w}" height="${h}"`);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return resolve(null);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      try {
        resolve({ image: canvas.toDataURL("image/png"), width: Math.min(w, PAGE_WIDTH) });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
  });
}

// ---------------------------------------------------------------------------
// mdast → pdfmake
// ---------------------------------------------------------------------------

function inlines(nodes: MdNode[] = []): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "text":
        out.push(n.value ?? "");
        break;
      case "strong":
        out.push({ text: inlines(n.children), bold: true });
        break;
      case "emphasis":
        out.push({ text: inlines(n.children), italics: true });
        break;
      case "delete":
        out.push({ text: inlines(n.children), decoration: "lineThrough" });
        break;
      case "inlineCode":
        out.push({ text: ` ${n.value ?? ""} `, color: ACCENT, background: "#f4f1ec", fontSize: 9.5 });
        break;
      case "inlineMath":
        out.push({ text: n.value ?? "", italics: true, color: "#33415c" });
        break;
      case "break":
        out.push("\n");
        break;
      case "link":
        if (n.url?.startsWith("#page-")) out.push({ text: inlines(n.children), color: ACCENT, bold: true });
        else out.push({ text: inlines(n.children), link: n.url, color: "#1d4ed8", decoration: "underline" });
        break;
      case "image":
        out.push({ text: `[image : ${n.alt || n.url || ""}]`, italics: true, color: "#777" });
        break;
      case "textDirective":
        if (n.name === "hors") out.push({ text: " Hors polycopié ", color: "#9a3412", background: "#ffedd5", fontSize: 8.5, bold: true });
        else if (n.name === "gap") out.push({ text: "[ … ]", bold: true, color: ACCENT });
        else out.push({ text: inlines(n.children), bold: n.name === "fill" });
        break;
      case "html":
        out.push(n.value ?? "");
        break;
      default:
        if (n.children) out.push(...inlines(n.children));
        else if (n.value) out.push(n.value);
    }
  }
  return out;
}

function boxed(content: Block[], color: string, tint: string, margin: number[] = [0, 4, 0, 10]): Block {
  return {
    table: { widths: ["*"], body: [[{ stack: content, fillColor: tint }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === 0 ? 3 : 0),
      vLineColor: () => color,
      paddingLeft: () => 10,
      paddingRight: () => 10,
      paddingTop: () => 7,
      paddingBottom: () => 7,
    },
    margin,
  };
}

async function blocks(nodes: MdNode[] = []): Promise<Block[]> {
  const out: Block[] = [];
  for (const n of nodes) {
    const b = await block(n);
    if (b) out.push(b);
  }
  return out;
}

async function block(n: MdNode): Promise<Block | null> {
  switch (n.type) {
    case "heading": {
      const d = n.depth ?? 1;
      const style = d === 1 ? "h1" : d === 2 ? "h2" : d === 3 ? "h3" : "h4";
      if (d === 2) {
        return {
          stack: [
            { text: inlines(n.children), style },
            { canvas: [{ type: "line", x1: 0, y1: 2, x2: PAGE_WIDTH, y2: 2, lineWidth: 0.8, lineColor: "#ead8cf" }] },
          ],
          margin: [0, 12, 0, 6],
        };
      }
      return { text: inlines(n.children), style };
    }
    case "paragraph":
      return { text: inlines(n.children), margin: [0, 0, 0, 6] };
    case "list": {
      const items = await Promise.all(
        (n.children ?? []).map(async (li) => {
          const content = await blocks(li.children);
          if (li.checked === true || li.checked === false) content.unshift({ text: li.checked ? "[x] " : "[ ] ", bold: true });
          return { stack: content.map((c) => ({ ...c, margin: [0, 0, 0, 2] })) };
        }),
      );
      return n.ordered ? { ol: items, start: n.start ?? 1, margin: [0, 0, 0, 6] } : { ul: items, margin: [0, 0, 0, 6] };
    }
    case "blockquote":
      return boxed(await blocks(n.children), "#c9c2b8", "#faf8f5");
    case "code": {
      if (n.lang === "mermaid") {
        const img = await mermaidImage(n.value ?? "");
        if (img) return { image: img.image, width: img.width, alignment: "center", margin: [0, 6, 0, 10] };
      }
      return {
        table: {
          widths: ["*"],
          body: [[{ text: n.value ?? "", fontSize: 8.5, preserveLeadingSpaces: true, color: "#2b2b2b", fillColor: "#f6f5f2" }]],
        },
        layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 9, paddingRight: () => 9, paddingTop: () => 7, paddingBottom: () => 7 },
        margin: [0, 2, 0, 10],
      };
    }
    case "math":
      return { text: n.value ?? "", italics: true, alignment: "center", color: "#33415c", margin: [0, 4, 0, 10] };
    case "table": {
      const rows = n.children ?? [];
      const cols = Math.max(1, ...rows.map((r) => r.children?.length ?? 0));
      const body = rows.map((r, ri) =>
        Array.from({ length: cols }, (_, ci) => {
          const cell = r.children?.[ci];
          const align = n.align?.[ci] ?? undefined;
          return {
            text: cell ? inlines(cell.children) : "",
            bold: ri === 0,
            fillColor: ri === 0 ? "#f3ece6" : ri % 2 === 0 ? "#fbfaf8" : undefined,
            alignment: align === "center" || align === "right" ? align : "left",
            fontSize: 9.5,
          };
        }),
      );
      return {
        table: { headerRows: 1, widths: Array(cols).fill("*"), body },
        layout: {
          hLineWidth: () => 0.5,
          vLineWidth: () => 0.5,
          hLineColor: () => "#ddd5cc",
          vLineColor: () => "#ddd5cc",
          paddingLeft: () => 5,
          paddingRight: () => 5,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [0, 2, 0, 10],
      };
    }
    case "thematicBreak":
      return { canvas: [{ type: "line", x1: 0, y1: 4, x2: PAGE_WIDTH, y2: 4, lineWidth: 0.6, lineColor: "#d8d2ca" }], margin: [0, 4, 0, 10] };
    case "containerDirective": {
      const med = n.name ? MED[n.name] : undefined;
      const inner = await blocks(n.children);
      if (!med) return { stack: inner };
      return boxed([{ text: med.label, fontSize: 8, bold: true, color: med.color, characterSpacing: 0.8, margin: [0, 0, 0, 4] }, ...inner], med.color, med.tint);
    }
    case "leafDirective":
      return { text: inlines(n.children), margin: [0, 0, 0, 6] };
    case "html":
      return { text: n.value ?? "", fontSize: 8.5, color: "#555", margin: [0, 0, 0, 6] };
    default:
      return n.children ? { stack: await blocks(n.children) } : null;
  }
}

// ---------------------------------------------------------------------------
// Génération
// ---------------------------------------------------------------------------

type PdfMake = {
  vfs?: unknown;
  addVirtualFileSystem?: (vfs: unknown) => void;
  createPdf: (doc: unknown) => { getBuffer: (cb?: (b: Uint8Array) => void) => unknown };
};

async function loadPdfMake(): Promise<PdfMake> {
  const [pm, fonts] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const pdfMake = ((pm as any).default ?? pm) as PdfMake;
  const f = (fonts as any).default ?? fonts;
  const vfs = f?.pdfMake?.vfs ?? f?.vfs ?? f;
  if (typeof pdfMake.addVirtualFileSystem === "function") pdfMake.addVirtualFileSystem(vfs);
  else pdfMake.vfs = vfs;
  return pdfMake;
}

export async function buildNotePdf(title: string, markdown: string): Promise<Uint8Array> {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkDirective).parse(preprocess(markdown)) as unknown as MdNode;
  const content = await blocks(tree.children);
  const startsWithTitle = tree.children?.[0]?.type === "heading" && tree.children[0].depth === 1;
  if (!startsWithTitle && title.trim()) content.unshift({ text: title.trim(), style: "h1" });

  const docDefinition = {
    info: { title, creator: "Claudio", producer: "Claudio" },
    pageSize: "A4",
    pageMargins: [48, 52, 48, 56],
    content,
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.28, color: "#222222" },
    styles: {
      h1: { fontSize: 21, bold: true, color: "#1a1a1a", margin: [0, 0, 0, 12] },
      h2: { fontSize: 14.5, bold: true, color: ACCENT },
      h3: { fontSize: 12, bold: true, color: "#2a2a2a", margin: [0, 8, 0, 4] },
      h4: { fontSize: 10.5, bold: true, color: "#444444", margin: [0, 6, 0, 3] },
    },
    footer: (page: number, pages: number) => ({
      columns: [
        { text: `Claudio · ${title}`, fontSize: 7.5, color: "#999999" },
        { text: `${page} / ${pages}`, alignment: "right", fontSize: 7.5, color: "#999999" },
      ],
      margin: [48, 18, 48, 0],
    }),
  };

  const pdfMake = await loadPdfMake();
  return new Promise<Uint8Array>((resolve, reject) => {
    try {
      const doc = pdfMake.createPdf(docDefinition);
      const r = doc.getBuffer((b) => resolve(b));
      // pdfmake ≥ 0.3 renvoie une promesse au lieu d'appeler le rappel.
      if (r && typeof (r as Promise<Uint8Array>).then === "function") (r as Promise<Uint8Array>).then(resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}
