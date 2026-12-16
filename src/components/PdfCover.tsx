/** Couvertures de polycopiés (1re page réelle), partagées par la Bibliothèque et l'accueil. */
import { useEffect, useState } from "react";
import { pdfCover } from "../lib/thumbs";

/** Couverture (1re page) d'un PDF, rendue puis mise en cache par lib/thumbs. */
export function useCover(id: string, size: number) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    pdfCover(id, size)
      .then((u) => alive && setSrc(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [id, size]);
  return { src, failed };
}

export function CoverImage({ id, size }: { id: string; size: number }) {
  const { src, failed } = useCover(id, size);
  return src ? <img src={src} alt="" draggable={false} /> : <span className={`page-thumb block h-full ${failed ? "" : "animate-pulse-soft"}`} />;
}

/** Feuille de garde : la 1re page, avec une ou deux feuilles derrière selon le nombre de pages. */
const TAB_COLORS: Record<string, string> = { definition: "#93c5fd", formule: "#86efac", piege: "#fca5a5", cle: "#fde047" };
const TAB_LABELS: Record<string, string> = { definition: "Définitions", formule: "Formules", piege: "Pièges", cle: "Idées clés" };

/**
 * Feuille de garde : la 1re page, avec une ou deux feuilles derrière selon le nombre de pages.
 * `tabs` : onglets colorés qui dépassent du bord (un par type de surlignage présent).
 * `mastery` : ruban marque-page dont la longueur suit la part de cartes maîtrisées (0 → 1).
 */
export function PdfCover({ id, size, pages, tabs, mastery }: { id: string; size: number; pages: number; tabs?: string[]; mastery?: number | null }) {
  return (
    <span className="relative mx-auto block h-full w-[64%] max-w-[176px]">
      {pages > 2 && <span aria-hidden className="pdf-sheet absolute inset-0 translate-x-[9px] translate-y-[5px] rotate-[3deg] transition-transform duration-300 group-hover:translate-x-[13px] group-hover:rotate-[5deg]" />}
      {pages > 1 && <span aria-hidden className="pdf-sheet absolute inset-0 translate-x-[4px] translate-y-[2px] rotate-[1.4deg] transition-transform duration-300 group-hover:translate-x-[6px] group-hover:rotate-[2.4deg]" />}
      <span className="relative block h-full transition-transform duration-300 group-hover:-translate-y-1">
        {tabs?.map((t, i) => (
          <span
            key={t}
            title={TAB_LABELS[t] ?? t}
            className="absolute -right-[7px] z-0 h-[15px] w-[10px] rounded-r-[3px] shadow-[1px_1px_3px_rgb(0_0_0/0.4)]"
            style={{ top: 12 + i * 19, background: TAB_COLORS[t] ?? "#ddd" }}
          />
        ))}
        <span className="pdf-cover relative z-[1] block h-full">
          <CoverImage id={id} size={size} />
        </span>
        {mastery != null && (
          <span
            title={`${Math.round(mastery * 100)} % des cartes maîtrisées`}
            className="bookmark-ribbon absolute left-3 top-0 z-[2] w-[11px]"
            style={{ height: 16 + mastery * 56 }}
          />
        )}
      </span>
    </span>
  );
}

