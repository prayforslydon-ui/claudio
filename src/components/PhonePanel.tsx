import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Copy, Eye, EyeOff, Loader2, LogOut, RefreshCw, ShieldCheck, Smartphone, Wifi, WifiOff } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { copyText, getConnection, isNativeMobile, isRemote, listen, setConnection } from "../lib/bridge";
import type { LanInfo } from "../lib/types";

type QrFn = (text: string, opts: Record<string, unknown>) => Promise<string>;

/** Onglet « Téléphone » des paramètres : QR code d'appairage sur le PC, état de la connexion sur le téléphone. */
export function PhonePanel() {
  return isRemote ? <RemoteInfo /> : <DesktopServer />;
}

function RemoteInfo() {
  const c = getConnection();
  return (
    <div className="space-y-4">
      <div className="glass flex items-center gap-3 rounded-2xl p-4">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-saver/15 text-saver">
          <Wifi size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-ink-100">Connecté à Claudio sur ton PC</div>
          <div className="truncate font-mono text-xs text-ink-400">{c?.base ?? "—"}</div>
        </div>
      </div>
      <p className="text-xs leading-relaxed text-ink-400">
        Les IA tournent sur le PC avec tes abonnements : le téléphone envoie les questions et reçoit les réponses en direct. Le PC doit rester allumé avec Claudio ouvert, sur le même Wi-Fi.
      </p>
      <button
        onClick={() => {
          setConnection(null);
          location.reload();
        }}
        className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 hover:bg-white/5 hover:text-red-300"
      >
        <LogOut size={15} /> {isNativeMobile ? "Changer de PC" : "Déconnecter ce téléphone"}
      </button>
    </div>
  );
}

function DesktopServer() {
  const [info, setInfo] = useState<LanInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [port, setPort] = useState("");
  const [showLink, setShowLink] = useState(false);

  useEffect(() => {
    api
      .lanStatus()
      .then((i) => {
        setInfo(i);
        setPort(String(i.port));
      })
      .catch((e) => setError(errorMessage(e)));
    const sub = listen<number>("claudio:lan-clients", ({ payload }) => setInfo((i) => (i ? { ...i, clients: payload } : i)));
    return () => {
      sub.then((un) => un());
    };
  }, []);

  useEffect(() => {
    if (!info?.running || !info.url) return setQr(null);
    import("qrcode")
      .then((m) => {
        // Module CommonJS : la fonction peut être exposée directement ou sous `default`.
        const mod = m as unknown as { toDataURL?: QrFn; default?: { toDataURL: QrFn } };
        const toDataURL = mod.toDataURL ?? mod.default!.toDataURL;
        return toDataURL(info.url!, { margin: 1, width: 260, color: { dark: "#121110", light: "#ffffff" } });
      })
      .then(setQr)
      .catch(() => setQr(null));
  }, [info?.running, info?.url]);

  const run = async (fn: () => Promise<LanInfo>) => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const enabled = !!info?.enabled;

  return (
    <div className="space-y-5">
      <p className="text-xs leading-relaxed text-ink-400">
        Utilise Claudio depuis ton <b className="text-ink-200">iPhone ou Android</b> : le PC reste le moteur IA (tes abonnements Claude et Gemini), le téléphone affiche tout en direct.
        Les deux appareils doivent être sur le <b className="text-ink-200">même Wi-Fi</b>.
      </p>

      <button
        type="button"
        disabled={busy || !info}
        onClick={() => run(() => api.lanSet(!enabled, Number(port) || undefined))}
        className="flex w-full items-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-4 text-left disabled:opacity-60"
      >
        <span className={`grid h-10 w-10 place-items-center rounded-xl ${info?.running ? "bg-saver/15 text-saver" : "bg-ink-800 text-ink-400"}`}>
          {busy ? <Loader2 size={18} className="animate-spin" /> : info?.running ? <Wifi size={18} /> : <WifiOff size={18} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-ink-100">Accès depuis le téléphone</span>
          <span className="block text-xs text-ink-400">
            {info?.running ? `Actif sur ${info.ip ?? "?"}:${info.port} · ${info.clients} appareil${info.clients > 1 ? "s" : ""} connecté${info.clients > 1 ? "s" : ""}` : "Désactivé"}
          </span>
        </span>
        <span className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition ${enabled ? "bg-claude" : "bg-ink-700"}`}>
          <motion.span layout className={`h-5 w-5 rounded-full bg-white shadow ${enabled ? "ml-auto" : ""}`} />
        </span>
      </button>

      {(error || info?.error) && <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">{error ?? info?.error}</p>}

      <AnimatePresence>
        {info?.running && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="flex flex-col gap-5 sm:flex-row">
            <div className="flex shrink-0 flex-col items-center gap-2">
              <motion.div
                initial={{ scale: 0.85, rotate: -4 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: "spring", stiffness: 220, damping: 16 }}
                className="rounded-2xl bg-white p-2 shadow-[0_10px_40px_-10px_rgba(217,119,87,0.6)]"
              >
                {qr ? <img src={qr} alt="QR code d'appairage" className="h-52 w-52" /> : <div className="grid h-52 w-52 place-items-center text-ink-500"><Loader2 className="animate-spin" /></div>}
              </motion.div>
              <span className="text-[11px] text-ink-500">Scanne avec l'appareil photo ou l'app Claudio</span>
            </div>
            <ol className="min-w-0 flex-1 space-y-3 text-sm text-ink-300">
              <li className="flex gap-2.5">
                <Step n={1} />
                <span>
                  <b className="text-ink-100">Navigateur :</b> scanne le QR code avec l'appareil photo, puis « Partager → Sur l'écran d'accueil » (iPhone) ou « Ajouter à l'écran d'accueil » (Android).
                </span>
              </li>
              <li className="flex gap-2.5">
                <Step n={2} />
                <span>
                  <b className="text-ink-100">App Claudio :</b> ouvre l'app sur le téléphone et touche « Scanner le QR code ».
                </span>
              </li>
              <li className="flex gap-2.5">
                <Step n={3} />
                <span>Si Windows demande l'autorisation du pare-feu pour Claudio, coche « Réseaux privés » et accepte.</span>
              </li>
              <li className="flex items-start gap-2.5 rounded-xl bg-white/[0.03] p-2.5 text-xs text-ink-400">
                <ShieldCheck size={15} className="mt-0.5 shrink-0 text-saver" />
                <span>
                  Le QR code contient un jeton secret : quiconque le scanne peut utiliser tes IA et voir tes cours. Ne le partage pas ; en cas de doute, génère un nouveau jeton.
                </span>
              </li>
              <li className="flex flex-wrap items-center gap-2">
                <button onClick={() => setShowLink((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-300 hover:bg-white/5">
                  {showLink ? <EyeOff size={13} /> : <Eye size={13} />} {showLink ? "Masquer le lien" : "Afficher le lien"}
                </button>
                <button onClick={() => info.url && copyText(info.url)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-300 hover:bg-white/5">
                  <Copy size={13} /> Copier
                </button>
                <button
                  onClick={() => run(api.lanNewToken)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-300 hover:bg-white/5 hover:text-piege"
                  title="Déconnecte tous les téléphones : il faudra rescanner"
                >
                  <RefreshCw size={13} /> Nouveau jeton
                </button>
              </li>
              {showLink && <li className="break-all rounded-lg bg-black/30 p-2 font-mono text-[11px] text-ink-400 select-text">{info.url}</li>}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex items-end gap-3">
        <label className="text-xs text-ink-300">
          Port
          <input
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
            className="mt-1.5 block w-24 rounded-lg border border-ink-700 bg-ink-900 px-3 py-1.5 text-sm text-ink-100 outline-none focus:border-ink-500"
          />
        </label>
        {enabled && Number(port) !== info?.port && (
          <button onClick={() => run(() => api.lanSet(true, Number(port)))} className="rounded-lg bg-ink-700 px-3 py-1.5 text-xs text-ink-100 hover:bg-ink-600">
            Appliquer
          </button>
        )}
        <span className="flex items-center gap-1.5 pb-1.5 text-[11px] text-ink-500">
          <Smartphone size={12} /> Apps iPhone et Android : voir « Téléphone » dans le README.
        </span>
      </div>
    </div>
  );
}

function Step({ n }: { n: number }) {
  return <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-claude/20 text-[11px] font-bold text-claude">{n}</span>;
}
