import { useEffect, useState } from "react";

const QUERY = "(max-width: 767px)";

/** Écran de téléphone (ou fenêtre très étroite) : mise en page tactile, une colonne à la fois. */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setMobile(mq.matches);
    mq.addEventListener("change", on);
    on();
    return () => mq.removeEventListener("change", on);
  }, []);
  return mobile;
}
