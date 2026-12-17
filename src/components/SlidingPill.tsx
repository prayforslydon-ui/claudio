import { motion, PresenceContext } from "motion/react";

const SPRING = { type: "spring", stiffness: 520, damping: 42 } as const;

/**
 * Surbrillance qui glisse d'un élément à l'autre (onglet actif, discussion sélectionnée…).
 * Les éléments portant le même `id` se passent le relais en douceur.
 *
 * Elle est isolée de toute animation de sortie (AnimatePresence) autour d'elle : avec Motion 11,
 * un `layoutId` dans une fenêtre qui se ferme empêche son retrait, et la fenêtre resterait
 * invisible par-dessus l'app en bloquant les clics.
 */
export function SlidingPill({ id, className, color }: { id: string; className: string; color?: string }) {
  return (
    <PresenceContext.Provider value={null}>
      <motion.span layoutId={id} className={className} style={color ? { background: color } : undefined} transition={SPRING} aria-hidden />
    </PresenceContext.Provider>
  );
}
