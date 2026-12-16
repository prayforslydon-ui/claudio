import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";

/** Panneau qui monte du bas de l'écran (téléphone), fermé par un appui sur le fond ou un glissé vers le bas. */
export function BottomSheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div key="sheet" className="fixed inset-0 z-[60] flex flex-col justify-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <button className="absolute inset-0 bg-black/55" aria-label="Fermer" onClick={onClose} />
          <motion.div
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_, info) => (info.offset.y > 90 || info.velocity.y > 500) && onClose()}
            className="safe-bottom relative flex max-h-[82dvh] flex-col rounded-t-3xl border-t border-white/10 bg-ink-900 shadow-2xl"
          >
            <div className="flex shrink-0 justify-center pb-1 pt-3">
              <span className="h-1.5 w-10 rounded-full bg-ink-600" />
            </div>
            {title && <div className="shrink-0 px-5 pb-2 pt-1 text-[13px] font-semibold uppercase tracking-wider text-ink-400">{title}</div>}
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4" onPointerDownCapture={(e) => e.stopPropagation()}>
              {children}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
