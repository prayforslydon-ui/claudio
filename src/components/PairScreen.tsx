import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Camera, ClipboardPaste, Loader2, Wifi, WifiOff } from "lucide-react";
import logoUrl from "../assets/logo.png";
import { isNativeMobile, parsePairing, reconnect, setConnection, testConnection, copyText, type LinkState } from "../lib/bridge";

/** Écran du téléphone tant qu'aucun PC n'est appairé. */
export function PairScreen() {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async (text: string) => {
    const c = parsePairing(text);
    if (!c) return setError("Ce n'est pas un lien Claudio. Il ressemble à http://192.168.x.x:47830/?t=…");
    setBusy(true);
    setError(null);
    try {
      await testConnection(c);
      setConnection(c);
      location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const photo = useRef<HTMLInputElement>(null);

  /** Photo du QR code → lien d'appairage, décodé dans l'app (aucun module natif). */
  const fromPhoto = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const text = await decodeQr(file);
      if (!text) {
        setBusy(false);
        return setError("QR code non reconnu : rapproche-toi, évite les reflets et cadre tout le code. Tu peux aussi coller le lien.");
      }
      setLink(text);
      await connect(text);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="safe-area flex min-h-full flex-col items-center justify-center gap-6 overflow-y-auto px-6 py-10 text-center">
      <motion.img
        src={logoUrl}
        alt=""
        className="h-20 w-20 drop-shadow-[0_12px_36px_rgba(217,119,87,0.5)]"
        initial={{ scale: 0, rotate: -160 }}
        animate={{ scale: 1, rotate: 0 }}
        transition={{ type: "spring", stiffness: 120, damping: 12 }}
      />
      <div>
        <h1 className="font-serif text-3xl text-ink-100">Claudio sur ton téléphone</h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-ink-400">
          Ton PC fait tourner les IA ; ce téléphone s'y connecte par le Wi-Fi. Sur le PC : <b className="text-ink-200">Paramètres → Téléphone</b>, active l'accès, puis scanne le QR code.
        </p>
      </div>

      {isNativeMobile ? (
        <>
          <motion.button
            whileTap={{ scale: 0.96 }}
            onClick={() => photo.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-2.5 rounded-2xl bg-gradient-to-r from-claude via-fusion to-gemini px-6 py-3.5 text-base font-semibold text-ink-950 shadow-[0_12px_40px_-10px_rgba(217,119,87,0.8)] disabled:opacity-60"
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />} Photographier le QR code
          </motion.button>
          <input
            ref={photo}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              fromPhoto(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </>
      ) : (
        <p className="glass max-w-sm rounded-2xl px-4 py-3 text-sm text-ink-300">
          Scanne le QR code avec l'<b className="text-ink-100">appareil photo</b> du téléphone : le lien ouvre Claudio directement, déjà connecté.
        </p>
      )}

      <div className="w-full max-w-sm">
        <div className="mb-2 text-xs text-ink-500">ou colle le lien affiché sous le QR code</div>
        <div className="flex gap-2">
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="http://192.168.1.20:47830/?t=…"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            className="min-w-0 flex-1 rounded-xl border border-white/10 bg-ink-900 px-3 py-2.5 text-sm text-ink-100 outline-none placeholder:text-ink-600 focus:border-claude/50"
          />
          <button
            onClick={() => connect(link)}
            disabled={busy || !link.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-100 px-4 text-sm font-semibold text-ink-950 disabled:opacity-40"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <ClipboardPaste size={15} />} OK
          </button>
        </div>
      </div>

      <AnimatePresence>
        {error && (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="w-full max-w-sm rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-left text-xs text-red-200">
            <pre className="whitespace-pre-wrap break-all font-mono">{error}</pre>
            <button
              type="button"
              onClick={() => copyText(error)}
              className="mt-2 rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-medium text-red-100 hover:bg-white/15"
            >
              Copier le diagnostic
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Décode un QR code dans une photo : API native du navigateur si présente, sinon jsQR. */
async function decodeQr(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: ImageBitmap) => Promise<{ rawValue: string }[]> } })
      .BarcodeDetector;
    if (Detector) {
      try {
        const found = await new Detector({ formats: ["qr_code"] }).detect(bitmap);
        if (found[0]?.rawValue) return found[0].rawValue;
      } catch {
        /* repli sur jsQR */
      }
    }
    const jsQR = (await import("jsqr")).default;
    // Plusieurs tailles : les grandes photos sont lentes, les petites perdent les détails.
    for (const max of [1200, 800, 1800, 500]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const r = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
      if (r?.data) return r.data;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** Bandeau discret quand le téléphone perd le PC (veille, Wi-Fi coupé, Claudio fermé). */
export function LinkBanner({ state }: { state: LinkState }) {
  const show = state === "offline" || state === "connecting";
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -40, opacity: 0 }}
          className="fixed inset-x-0 top-0 z-[70] flex justify-center p-2"
          style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }}
        >
          <button
            onClick={reconnect}
            className={`glass inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-xs shadow-xl ${state === "offline" ? "text-piege" : "text-ink-300"}`}
          >
            {state === "offline" ? <WifiOff size={13} /> : <Wifi size={13} className="animate-pulse" />}
            {state === "offline" ? "PC injoignable — toucher pour réessayer" : "Connexion au PC…"}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
