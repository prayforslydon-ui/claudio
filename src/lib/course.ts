import { api } from "./api";
import { extractPdfPagesFromBytes } from "./extract";
import type { PdfDoc } from "./types";

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Enregistre une nouvelle version d'un cours vivant : PDF reconstruit à partir du Markdown,
 * remplacé sur le PC, puis réindexé (recherche et citations [p. X] sur le nouveau texte).
 * Renvoie le numéro de la nouvelle version.
 */
export async function applyCourse(pdf: PdfDoc, baseN: number, markdown: string, label: string): Promise<number> {
  const { buildNotePdf } = await import("./notePdf");
  const bytes = await buildNotePdf(pdf.title, markdown);
  const n = await api.courseApply(pdf.id, baseN, markdown, label, bytesToBase64(bytes));
  try {
    const { pages } = await extractPdfPagesFromBytes(bytes);
    await api.indexPdf(pdf.id, pages);
  } catch {
    // Le PDF reste marqué « à indexer » : le lecteur le relira à la prochaine ouverture.
  }
  return n;
}

/** Revient à une version précédente : elle devient la nouvelle version (l'historique est gardé). */
export async function restoreCourse(pdf: PdfDoc, currentN: number, n: number): Promise<number> {
  const markdown = await api.courseVersion(pdf.id, n);
  return applyCourse(pdf, currentN, markdown, `Retour à la version ${n}`);
}

/** Question préremplie : recommandations de l'IA sur ce qui manque au cours. */
export const MISSING_PROMPT =
  "Que manque-t-il à ce cours ? Liste les notions, définitions, exemples ou exercices importants de ce chapitre qui n'y sont pas encore, du plus utile au moins utile, avec pour chacun quelques lignes que je pourrais ajouter au cours.";
