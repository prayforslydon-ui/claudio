import { useEffect, useState } from "react";

const isTyping = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable);
};

/** Clavier virtuel ouvert (téléphone) : un champ a le focus et la zone visible a nettement rétréci. */
export function useKeyboardOpen(enabled: boolean): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!enabled || !vv) return;
    let base = vv.height; // plus grande hauteur vue = hauteur sans clavier
    const check = () => {
      base = Math.max(base, vv.height);
      setOpen(isTyping() && vv.height < base * 0.8);
    };
    const later = () => setTimeout(check, 60);
    vv.addEventListener("resize", check);
    window.addEventListener("focusin", later);
    window.addEventListener("focusout", later);
    return () => {
      vv.removeEventListener("resize", check);
      window.removeEventListener("focusin", later);
      window.removeEventListener("focusout", later);
    };
  }, [enabled]);
  return open;
}
