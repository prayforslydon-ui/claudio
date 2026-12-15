/**
 * Pièces jointes universelles : transforme un fichier déposé dans le chat en
 * - texte (TXT, Markdown, code, PDF via pdf.js, DOCX via le backend Rust),
 * - ou image (PNG, JPG, WebP, GIF), redimensionnée pour rester légère.
 */
import { invoke } from "./bridge";
import type { Attachment, ImageData } from "./types";
import { isTextFile } from "./format";

export const MAX_TEXT_FILE = 2_000_000; // texte brut
export const MAX_DOC_FILE = 60_000_000; // PDF / DOCX
export const MAX_IMAGE_FILE = 25_000_000;
/** Taille maximale d'une image envoyée (côté le plus long), comme le recommande Anthropic. */
const IMAGE_MAX_SIDE = 1568;

export type FileKind = "text" | "pdf" | "docx" | "image" | "unsupported";

export function fileKind(f: File): FileKind {
  const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
  if (f.type === "application/pdf" || ext === "pdf") return "pdf";
  if (ext === "docx" || f.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext) || /^image\/(png|jpe?g|webp|gif)$/.test(f.type)) return "image";
  if (isTextFile(f)) return "text";
  return "unsupported";
}

export async function extractPdfPagesFromBytes(
  bytes: Uint8Array,
  onProgress?: (page: number, total: number) => void,
): Promise<{ pages: string[]; chars: number }> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  try {
    const pages: string[] = [];
    let chars = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      onProgress?.(i, doc.numPages);
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items as { str?: string; hasEOL?: boolean }[]) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      chars += text.length;
      pages.push(text);
      page.cleanup();
    }
    return { pages, chars };
  } finally {
    doc.destroy();
  }
}

export async function renderPdfPagesAsImages(
  bytes: Uint8Array,
  maxPages = 6,
  onProgress?: (page: number, total: number) => void,
): Promise<{ image: ImageData; label: string }[]> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  try {
    const count = Math.min(doc.numPages, maxPages);
    const out: { image: ImageData; label: string }[] = [];
    for (let i = 1; i <= count; i++) {
      onProgress?.(i, count);
      const page = await doc.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(2, IMAGE_MAX_SIDE / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const data = canvas.toDataURL("image/jpeg", 0.88).split(",")[1] ?? "";
        if (data) out.push({ image: { media_type: "image/jpeg", data }, label: `Page ${i}/${doc.numPages}` });
      }
      page.cleanup();
    }
    return out;
  } finally {
    doc.destroy();
  }
}

export async function extractPdfText(file: File, onProgress?: (page: number, total: number) => void): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { pages, chars } = await extractPdfPagesFromBytes(bytes, onProgress);
  if (chars < 20 * Math.max(1, Math.min(pages.length, 5))) {
    throw new Error(
      `« ${file.name} » ne contient presque pas de texte (PDF scanné ?). Importe-le dans la Bibliothèque et utilise l'outil capture, ou envoie des photos des pages.`,
    );
  }
  return pages
    .map((t, idx) => (t ? `[Page ${idx + 1}]\n${t}` : ""))
    .filter(Boolean)
    .join("\n\n");
}

export async function extractDocxText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<string>("extract_docx", bytes);
}

/** Image → base64 (JPEG/PNG), réduite à 1568 px au plus grand côté si besoin. */
export async function imageToData(file: File): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const keepOriginal = scale === 1 && file.size < 3_500_000 && /^image\/(png|jpeg|webp|gif)$/.test(file.type);
    if (keepOriginal) {
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
      });
      return { media_type: file.type, data };
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas indisponible");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { media_type: "image/jpeg", data: canvas.toDataURL("image/jpeg", 0.88).split(",")[1] ?? "" };
  } finally {
    bitmap.close();
  }
}

export type Extracted =
  | { kind: "attachment"; attachment: Attachment }
  | { kind: "image"; image: ImageData; label: string }
  | { kind: "images"; images: { image: ImageData; label: string }[] };

/** Lit un fichier déposé dans le chat. Lève une erreur lisible si le format n'est pas pris en charge. */
export async function readDroppedFile(file: File, onProgress?: (msg: string) => void): Promise<Extracted> {
  const kind = fileKind(file);
  switch (kind) {
    case "image": {
      if (file.size > MAX_IMAGE_FILE) throw new Error(`« ${file.name} » dépasse 25 Mo.`);
      onProgress?.(`Préparation de ${file.name}…`);
      return { kind: "image", image: await imageToData(file), label: file.name };
    }
    case "pdf": {
      if (file.size > MAX_DOC_FILE) throw new Error(`« ${file.name} » dépasse 60 Mo : importe-le plutôt dans la Bibliothèque.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { pages, chars } = await extractPdfPagesFromBytes(bytes, (p, t) => onProgress?.(`Lecture de ${file.name} — page ${p}/${t}`));
      if (chars < 20 * Math.max(1, Math.min(pages.length, 5))) {
        const imgs = await renderPdfPagesAsImages(bytes, 6, (p, t) => onProgress?.(`PDF scanné : rendu de ${file.name} — page ${p}/${t}`));
        if (imgs.length === 0) {
          throw new Error(`« ${file.name} » ne contient aucun texte ni page exploitable.`);
        }
        return { kind: "images", images: imgs.map((im) => ({ ...im, label: `${file.name} (${im.label})` })) };
      }
      const content = pages
        .map((t, idx) => (t ? `[Page ${idx + 1}]\n${t}` : ""))
        .filter(Boolean)
        .join("\n\n");
      return { kind: "attachment", attachment: { name: file.name, content } };
    }
    case "docx": {
      if (file.size > MAX_DOC_FILE) throw new Error(`« ${file.name} » dépasse 60 Mo.`);
      onProgress?.(`Lecture de ${file.name}…`);
      return { kind: "attachment", attachment: { name: file.name, content: await extractDocxText(file) } };
    }
    case "text": {
      if (file.size > MAX_TEXT_FILE) throw new Error(`« ${file.name} » dépasse 2 Mo.`);
      const content = await file.text();
      if (content.includes("\u0000")) throw new Error(`« ${file.name} » semble binaire.`);
      return { kind: "attachment", attachment: { name: file.name, content } };
    }
    default:
      throw new Error(
        /\.doc$/i.test(file.name)
          ? `« ${file.name} » : ancien format Word. Ouvre-le et enregistre-le en .docx.`
          : `« ${file.name} » : format non pris en charge (PDF, DOCX, images, TXT, Markdown et fichiers de code acceptés).`,
      );
  }
}
