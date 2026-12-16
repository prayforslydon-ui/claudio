/** Couvertures de polycopiés (1re page réelle), partagées par la Bibliothèque et l'accueil. */
import { useEffect, useState } from "react";
import { pdfCover } from "../lib/thumbs";
import type { PdfDoc } from "../lib/types";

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
export function PdfCover({ id, size, pages }: { id: string; size: number; pages: number }) {
  return (
    <span className="relative mx-auto block h-full w-[64%] max-w-[176px]">
      {pages > 2 && <span aria-hidden className="pdf-sheet absolute inset-0 translate-x-[9px] translate-y-[5px] rotate-[3deg] transition-transform duration-300 group-hover:translate-x-[13px] group-hover:rotate-[5deg]" />}
      {pages > 1 && <span aria-hidden className="pdf-sheet absolute inset-0 translate-x-[4px] translate-y-[2px] rotate-[1.4deg] transition-transform duration-300 group-hover:translate-x-[6px] group-hover:rotate-[2.4deg]" />}
      <span className="pdf-cover relative block h-full transition-transform duration-300 group-hover:-translate-y-1">
        <CoverImage id={id} size={size} />
      </span>
    </span>
  );
}

/** Petit éventail des couvertures contenues dans un dossier. */
export function CoverFan({ docs }: { docs: PdfDoc[] }) {
  const shown = docs.slice(0, 3);
  const tilt = shown.length === 1 ? [0] : shown.length === 2 ? [-5, 5] : [-9, 0, 9];
  return (
    <span aria-hidden className="relative mr-1 block h-12 w-[52px] shrink-0">
      {shown.map((d, i) => (
        <span
          key={d.id}
          className="pdf-cover absolute bottom-0 left-1/2 block h-11 w-8 origin-bottom overflow-hidden rounded-[2px] transition-transform duration-300"
          style={{ transform: `translateX(-50%) translateX(${tilt[i] * 1.1}px) rotate(${tilt[i]}deg)`, zIndex: i === 1 || shown.length === 1 ? 2 : 1 }}
        >
          <CoverImage id={d.id} size={d.size} />
        </span>
      ))}
    </span>
  );
}
