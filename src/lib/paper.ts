/** Choix du papier selon la matière : petits carreaux pour les sciences, lignes sinon. */
import type { Folder } from "./types";

const SCIENCE = /math|arithm|alg[eè]bre|g[ée]om|analyse|proba|statist|physique|chimie|nsi|informatique|svt|sciences?/i;

/** Le dossier (ou un de ses parents) porte-t-il un nom de matière scientifique ? */
export function isScienceFolder(folders: Folder[], folderId: string | null): boolean {
  for (let f = folders.find((x) => x.id === folderId); f; f = folders.find((x) => x.id === f!.parent_id)) if (SCIENCE.test(f.name)) return true;
  return false;
}
