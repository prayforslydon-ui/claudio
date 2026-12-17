import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { CheckCircle2, CreditCard, KeyRound, Loader2, LogIn, Plus, RotateCcw, Terminal, Trash2, X, XCircle } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { isRemote } from "../lib/bridge";
import { PhonePanel } from "./PhonePanel";
import { SlidingPill } from "./SlidingPill";
import { DISCLAIMER } from "./Greeting";
import { checkForUpdatesNow } from "./UpdateBanner";
import type { Backend, CliStatus, KeyStatus, Price, Provider, Settings, TestResult } from "../lib/types";

interface Props {
  settings: Settings;
  keys: KeyStatus;
  onClose: () => void;
  onSaved: (s: Settings) => void;
  onKeysChanged: () => void;
}

type Tab = "connexion" | "keys" | "models" | "fusion" | "saver" | "costs" | "planning" | "phone";
const TABS: { id: Tab; label: string }[] = [
  { id: "connexion", label: "Connexion" },
  { id: "keys", label: "Clés API" },
  { id: "models", label: "Modèles" },
  { id: "fusion", label: "Fusion" },
  { id: "saver", label: "Économies" },
  { id: "costs", label: "Coûts" },
  { id: "planning", label: "Planning" },
  { id: "phone", label: "Téléphone" },
];
/** Sur le téléphone, la connexion aux IA et les clés API se gèrent sur le PC. */
const VISIBLE_TABS = isRemote ? TABS.filter((t) => t.id !== "connexion" && t.id !== "keys") : TABS;

const input =
  "w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus:border-ink-500 focus:outline-none";

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-300">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[11.5px] leading-relaxed text-ink-500">{hint}</span>}
    </label>
  );
}

function Switch({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="flex w-full items-start gap-3 rounded-lg py-1.5 text-left">
      <span className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${on ? "bg-claude" : "bg-ink-700"}`}>
        <span className={`h-4 w-4 rounded-full bg-white shadow transition ${on ? "translate-x-4" : ""}`} />
      </span>
      <span>
        <span className="block text-sm text-ink-100">{label}</span>
        {hint && <span className="mt-0.5 block text-[11.5px] leading-relaxed text-ink-500">{hint}</span>}
      </span>
    </button>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg bg-ink-900 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          className={`rounded-md px-3 py-1.5 text-xs transition ${value === o.id ? "bg-ink-700 text-ink-100" : "text-ink-400 hover:text-ink-200"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function KeyCard({
  provider,
  label,
  stored,
  color,
  onModels,
  onChanged,
}: {
  provider: Provider;
  label: string;
  stored: boolean;
  color: string;
  onModels: (models: string[]) => void;
  onChanged: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"test" | "save" | "delete" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  const run = async (kind: "test" | "save" | "delete") => {
    setBusy(kind);
    setResult(null);
    try {
      if (kind === "delete") {
        await api.deleteApiKey(provider);
        onChanged();
        setResult({ ok: true, message: "Clé supprimée du Gestionnaire d'identifiants.", models: [] });
        return;
      }
      const r = await api.testApiKey(provider, value || undefined);
      setResult(r);
      if (r.ok) onModels(r.models);
      if (kind === "save" && r.ok && value) {
        await api.saveApiKey(provider, value);
        setValue("");
        onChanged();
        setResult({ ...r, message: r.message + " Enregistrée dans le Gestionnaire d'identifiants Windows." });
      }
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e), models: [] });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-ink-700 bg-ink-900/60 p-4">
      <div className="mb-3 flex items-center gap-2">
        <KeyRound size={15} style={{ color }} />
        <span className="text-sm font-semibold">{label}</span>
        <span className={`ml-auto rounded-md px-2 py-0.5 text-[11px] ${stored ? "bg-saver/15 text-saver" : "bg-ink-700 text-ink-400"}`}>
          {stored ? "Enregistrée" : "Absente"}
        </span>
      </div>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={stored ? "•••••••••••• (laisser vide pour tester la clé enregistrée)" : provider === "claude" ? "sk-ant-…" : "AIza…"}
        className={input + " font-mono"}
      />
      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={() => run("test")}
          disabled={!!busy || (!value && !stored)}
          className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs text-ink-200 hover:bg-ink-800 disabled:opacity-40"
        >
          {busy === "test" ? <Loader2 size={13} className="animate-spin" /> : "Tester"}
        </button>
        <button
          onClick={() => run("save")}
          disabled={!!busy || !value}
          className="rounded-lg bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-950 hover:bg-white disabled:opacity-40"
        >
          {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : "Tester et enregistrer"}
        </button>
        {stored && (
          <button onClick={() => run("delete")} disabled={!!busy} className="ml-auto rounded-lg p-1.5 text-ink-500 hover:bg-red-500/10 hover:text-red-300" title="Supprimer la clé">
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {result && (
        <p className={`mt-3 flex items-start gap-2 text-xs ${result.ok ? "text-saver" : "text-red-300"}`}>
          {result.ok ? <CheckCircle2 size={14} className="shrink-0" /> : <XCircle size={14} className="shrink-0" />}
          <span className="break-words">{result.message}</span>
        </p>
      )}
    </div>
  );
}

function ConnectionCard({
  provider,
  draft,
  set,
  status,
  onRefresh,
}: {
  provider: Provider;
  draft: Settings;
  set: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
  status: CliStatus | null;
  onRefresh: () => void;
}) {
  const isClaude = provider === "claude";
  const backendKey = isClaude ? "claude_backend" : "gemini_backend";
  const pathKey = isClaude ? "claude_cli_path" : "gemini_cli_path";
  const backend = draft[backendKey] as Backend;
  const info = status?.[provider];
  const [test, setTest] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const color = isClaude ? "var(--color-claude)" : "var(--color-gemini)";
  const tool = isClaude ? "Claude Code" : "Antigravity CLI (agy)";
  const install = isClaude ? "irm https://claude.ai/install.ps1 | iex" : "irm https://antigravity.google/cli/install.ps1 | iex";

  return (
    <div className="rounded-xl border border-ink-700 bg-ink-900/60 p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
        <span className="text-sm font-semibold">{isClaude ? "Claude" : "Gemini"}</span>
        <div className="ml-auto">
          <Segmented<Backend>
            value={backend}
            options={[
              { id: "cli", label: isClaude ? "Abonnement Claude" : "Compte Google (agy)" },
              { id: "api", label: "Clé API" },
            ]}
            onChange={(v) => set(backendKey, v)}
          />
        </div>
      </div>
      {backend === "api" ? (
        <p className="flex items-center gap-2 text-xs text-ink-400">
          <CreditCard size={13} /> Facturation à l'usage via la clé de l'onglet « Clés API ».
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-ink-400">
            {isClaude
              ? "Claudio pilote Claude Code avec ton abonnement Pro/Max : aucune clé, les messages entament tes limites d'abonnement. Outils de Claude Code désactivés, aucun accès à tes fichiers."
              : "Claudio pilote Antigravity CLI (remplaçant de Gemini CLI) connecté à ton compte Google (gratuit, AI Pro ou Ultra). Quotas plus serrés que l'API ; les images ne sont pas transmises dans ce mode."}
          </p>
          <div className="flex items-center gap-2 rounded-lg bg-ink-950/60 px-3 py-2 text-xs">
            <Terminal size={13} className="text-ink-500" />
            {info?.found ? (
              <span className="min-w-0 flex-1 truncate text-saver">
                {tool} trouvé {info.version ? `(${info.version})` : ""} — <span className="text-ink-500">{info.path}</span>
              </span>
            ) : (
              <span className="min-w-0 flex-1 text-piege">
                {tool} introuvable. Installe-le dans PowerShell : <code className="select-all rounded bg-ink-800 px-1">{install}</code>
              </span>
            )}
            <button onClick={onRefresh} className="rounded p-1 text-ink-500 hover:text-ink-100" title="Revérifier">
              <RotateCcw size={12} />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => api.openCliLogin(provider).catch((e) => setTest({ ok: false, msg: errorMessage(e) }))}
              disabled={!info?.found}
              className="inline-flex items-center gap-1.5 rounded-lg border border-ink-600 px-3 py-1.5 text-xs text-ink-200 hover:bg-ink-800 disabled:opacity-40"
              title="Ouvre une console : connecte-toi une fois à ton compte, puis ferme-la"
            >
              <LogIn size={13} /> Se connecter (1re fois)
            </button>
            <button
              onClick={async () => {
                setBusy(true);
                setTest(null);
                try {
                  await api.saveSettings(draft);
                  setTest({ ok: true, msg: await api.testCli(provider) });
                } catch (e) {
                  setTest({ ok: false, msg: errorMessage(e) });
                } finally {
                  setBusy(false);
                }
              }}
              disabled={!info?.found || busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-950 disabled:opacity-40"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Tester la connexion
            </button>
          </div>
          {test && (
            <p className={`flex items-start gap-2 text-xs ${test.ok ? "text-saver" : "text-red-300"}`}>
              {test.ok ? <CheckCircle2 size={14} className="shrink-0" /> : <XCircle size={14} className="shrink-0" />}
              <span className="break-words">{test.msg}</span>
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Chemin de l'exécutable (optionnel)">
              <input className={input + " font-mono text-xs"} value={draft[pathKey] as string} placeholder="détection automatique" onChange={(e) => set(pathKey, e.target.value)} />
            </Field>
            {!isClaude && (
              <Field label="Modèle agy (vide = défaut du compte)" hint="Liste : agy models (ex. gemini-4-hydrogen-medium)">
                <input className={input + " font-mono text-xs"} value={draft.gemini_cli_model} onChange={(e) => set("gemini_cli_model", e.target.value)} />
              </Field>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PriceTable({ prices, onChange }: { prices: Price[]; onChange: (p: Price[]) => void }) {
  const set = (i: number, k: keyof Price, v: string) => {
    const next = prices.map((p, j) => (j === i ? { ...p, [k]: k === "prefix" ? v : Number(v) || 0 } : p));
    onChange(next);
  };
  const cell = "w-full rounded-md border border-ink-700 bg-ink-900 px-2 py-1 font-mono text-xs focus:border-ink-500 focus:outline-none";
  return (
    <div className="overflow-x-auto rounded-xl border border-ink-700">
      <table className="w-full min-w-[520px] text-xs">
        <thead className="bg-ink-900 text-ink-400">
          <tr>
            <th className="px-2 py-2 text-left font-medium">Préfixe du modèle</th>
            <th className="px-2 py-2 text-left font-medium">Entrée $/M</th>
            <th className="px-2 py-2 text-left font-medium">Sortie $/M</th>
            <th className="px-2 py-2 text-left font-medium" title="Multiplicateur appliqué aux tokens lus depuis le cache">× cache lu</th>
            <th className="px-2 py-2 text-left font-medium" title="Multiplicateur appliqué aux tokens écrits dans le cache">× écriture</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {prices.map((p, i) => (
            <tr key={i} className="border-t border-ink-800">
              <td className="p-1.5"><input className={cell} value={p.prefix} onChange={(e) => set(i, "prefix", e.target.value)} /></td>
              <td className="p-1.5"><input className={cell} type="number" step="0.01" value={p.input} onChange={(e) => set(i, "input", e.target.value)} /></td>
              <td className="p-1.5"><input className={cell} type="number" step="0.01" value={p.output} onChange={(e) => set(i, "output", e.target.value)} /></td>
              <td className="p-1.5"><input className={cell} type="number" step="0.005" value={p.cache_read_factor} onChange={(e) => set(i, "cache_read_factor", e.target.value)} /></td>
              <td className="p-1.5"><input className={cell} type="number" step="0.05" value={p.cache_write_factor} onChange={(e) => set(i, "cache_write_factor", e.target.value)} /></td>
              <td className="p-1.5">
                <button onClick={() => onChange(prices.filter((_, j) => j !== i))} className="rounded p-1 text-ink-500 hover:text-red-300">
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        onClick={() => onChange([...prices, { prefix: "", input: 1, output: 5, cache_read_factor: 0.1, cache_write_factor: 1 }])}
        className="flex w-full items-center justify-center gap-1.5 border-t border-ink-800 py-2 text-xs text-ink-400 hover:bg-ink-900 hover:text-ink-100"
      >
        <Plus size={13} /> Ajouter un tarif
      </button>
    </div>
  );
}

export function SettingsModal({ settings, keys, onClose, onSaved, onKeysChanged }: Props) {
  const [tab, setTab] = useState<Tab>(isRemote || keys.claude || keys.gemini ? "models" : "connexion");
  const [cli, setCli] = useState<CliStatus | null>(null);
  const refreshCli = () => api.cliStatus().then(setCli).catch(() => {});
  useEffect(() => {
    refreshCli();
  }, []);
  const [draft, setDraft] = useState<Settings>(settings);
  const [models, setModels] = useState<Record<Provider, string[]>>({ claude: [], gemini: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Charge silencieusement la liste des modèles pour les clés déjà enregistrées.
  useEffect(() => {
    if (isRemote) return;
    (["claude", "gemini"] as Provider[]).forEach((p) => {
      if (keys[p]) api.testApiKey(p).then((r) => r.ok && setModels((m) => ({ ...m, [p]: r.models }))).catch(() => {});
    });
  }, [keys]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await api.saveSettings(draft));
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const allModels = [...models.claude, ...models.gemini];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ type: "spring", stiffness: 340, damping: 30 }}
        className="safe-area flex h-full w-full max-w-3xl flex-col overflow-hidden border-ink-700 bg-ink-850 shadow-2xl sm:h-[min(88vh,720px)] sm:rounded-2xl sm:border"
      >
        <div className="flex items-center border-b border-ink-700 px-4 py-2 sm:px-6 sm:py-4">
          <h2 className="text-base font-semibold">Paramètres</h2>
          <button onClick={onClose} aria-label="Fermer" className="touch-target ml-auto rounded-md p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100">
            <X size={17} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-ink-700 p-2 sm:block sm:w-40 sm:border-b-0 sm:border-r">
            {VISIBLE_TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`relative block shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm transition-colors sm:w-full ${tab === t.id ? "text-ink-100" : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"}`}
              >
                {tab === t.id && <SlidingPill id="settings-tab" className="absolute inset-0 rounded-lg bg-ink-700" />}
                <span className="relative">{t.label}</span>
              </button>
            ))}
          </nav>

          <div key={tab} className="min-h-0 min-w-0 flex-1 animate-rise-in space-y-5 overflow-y-auto p-4 sm:p-6">
            {tab === "phone" && <PhonePanel />}
            {tab === "planning" && (
              <>
                <Switch
                  on={draft.notifications_enabled}
                  onChange={(v) => set("notifications_enabled", v)}
                  label="Notifications"
                  hint="Fin de Pomodoro, séance du planning qui commence, examen à J-7, J-3 et J-1 (Windows : même Claudio réduit dans la barre des tâches)."
                />
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {(
                    [
                      ["pomodoro_work", "Travail (min)", 5, 120],
                      ["pomodoro_short_break", "Pause courte", 1, 60],
                      ["pomodoro_long_break", "Pause longue", 1, 90],
                      ["pomodoro_cycles", "Pomodoros / cycle", 1, 12],
                    ] as const
                  ).map(([k, label, min, max]) => (
                    <Field key={k} label={label}>
                      <input
                        type="number"
                        min={min}
                        max={max}
                        value={draft[k]}
                        onChange={(e) => set(k, Math.max(min, Math.min(max, Number(e.target.value) || min)))}
                        className={input}
                      />
                    </Field>
                  ))}
                </div>
                {!isRemote && (
                  <button onClick={checkForUpdatesNow} className="inline-flex items-center gap-2 rounded-lg border border-ink-700 px-3 py-2 text-sm text-ink-300 hover:bg-ink-800">
                    Rechercher une mise à jour de Claudio
                  </button>
                )}
              </>
            )}
            {tab === "connexion" && (
              <>
                <p className="text-xs leading-relaxed text-ink-400">
                  Choisis pour chaque IA : ton <b className="text-ink-200">abonnement</b> (via la CLI officielle installée sur ton PC, sans clé) ou une <b className="text-ink-200">clé API</b> (facturée à l'usage).
                </p>
                <ConnectionCard provider="claude" draft={draft} set={set} status={cli} onRefresh={refreshCli} />
                <ConnectionCard provider="gemini" draft={draft} set={set} status={cli} onRefresh={refreshCli} />
              </>
            )}

            {tab === "keys" && (
              <>
                <p className="text-xs leading-relaxed text-ink-400">
                  Les clés sont stockées dans le Gestionnaire d'identifiants Windows (service « Claudio ») et ne sont jamais renvoyées à l'interface.
                </p>
                <KeyCard provider="claude" label="Anthropic (Claude)" stored={keys.claude} color="var(--color-claude)" onModels={(m) => setModels((x) => ({ ...x, claude: m }))} onChanged={onKeysChanged} />
                <KeyCard provider="gemini" label="Google (Gemini)" stored={keys.gemini} color="var(--color-gemini)" onModels={(m) => setModels((x) => ({ ...x, gemini: m }))} onChanged={onKeysChanged} />
              </>
            )}

            {tab === "models" && (
              <>
                <datalist id="claude-models">{models.claude.map((m) => <option key={m} value={m} />)}</datalist>
                <datalist id="gemini-models">{models.gemini.map((m) => <option key={m} value={m} />)}</datalist>
                <datalist id="all-models">{allModels.map((m) => <option key={m} value={m} />)}</datalist>
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Modèle Claude" hint="ex. claude-sonnet-5-5, claude-opus-5-5 — aussi modifiable en un clic dans l'en-tête">
                    <input className={input} list="claude-models" value={draft.claude_model} onChange={(e) => set("claude_model", e.target.value)} />
                  </Field>
                  <Field label="Modèle Gemini" hint="ex. gemini-4-hydrogen, gemini-4-neon, gemini-4-carbon">
                    <input className={input} list="gemini-models" value={draft.gemini_model} onChange={(e) => set("gemini_model", e.target.value)} />
                  </Field>
                </div>
                <Field
                  label="Moteur de dictée (enregistreur de cours)"
                  hint="Tourne sur ce PC, sans IA en ligne. « Rapide » suit mieux le direct sur un PC modeste ; Claudio y bascule seul si besoin."
                >
                  <Segmented<"small" | "base">
                    value={draft.transcribe_model}
                    options={[{ id: "small", label: "Précis" }, { id: "base", label: "Rapide" }]}
                    onChange={(v) => set("transcribe_model", v)}
                  />
                </Field>
                <Field label="Modèle du « Raisonnement lourd »" hint="Activé en un clic dans la barre de saisie pour les cas complexes, la LCA, la physiopathologie poussée.">
                  <input className={input} list="claude-models" value={draft.heavy_model} onChange={(e) => set("heavy_model", e.target.value)} />
                </Field>
                <Field label="Longueur max. des réponses de Claude (max_tokens)">
                  <input className={input} type="number" min={256} step={256} value={draft.max_tokens} onChange={(e) => set("max_tokens", Number(e.target.value))} />
                </Field>
                <Field label="Prompt système commun" hint="Envoyé à Claude et à Gemini. Par défaut : tuteur de médecine rigoureux qui cite les pages du polycopié.">
                  <textarea className={input + " min-h-[90px] font-mono text-xs"} value={draft.system_prompt} onChange={(e) => set("system_prompt", e.target.value)} />
                </Field>
                <div className="rounded-xl border border-ink-700 p-4">
                  <div className="mb-3 text-sm font-medium">Modèle léger (titres, compaction, fusion simple)</div>
                  <div className="grid grid-cols-[auto_1fr] items-end gap-4">
                    <Segmented<Provider>
                      value={draft.utility_provider}
                      options={[{ id: "claude", label: "Claude" }, { id: "gemini", label: "Gemini" }]}
                      onChange={(v) => {
                        set("utility_provider", v);
                        set("utility_model", v === "claude" ? "claude-haiku-5-5" : "gemini-3.1-flash-lite");
                      }}
                    />
                    <input className={input} list={draft.utility_provider === "claude" ? "claude-models" : "gemini-models"} value={draft.utility_model} onChange={(e) => set("utility_model", e.target.value)} />
                  </div>
                  <div className="mt-3">
                    <Switch on={draft.auto_title} onChange={(v) => set("auto_title", v)} label="Titre automatique" hint="Génère un titre court après le premier échange." />
                  </div>
                </div>
              </>
            )}

            {tab === "fusion" && (
              <>
                <Field label="Juge / Synthétiseur principal">
                  <Segmented<Provider>
                    value={draft.synthesizer}
                    options={[{ id: "claude", label: "Claude" }, { id: "gemini", label: "Gemini" }]}
                    onChange={(v) => set("synthesizer", v)}
                  />
                </Field>
                <Field
                  label="Routage de la fusion"
                  hint="Auto : modèle léger quand les deux réponses sont courtes et sans code, synthétiseur principal sinon."
                >
                  <Segmented<Settings["fusion_routing"]>
                    value={draft.fusion_routing}
                    options={[
                      { id: "auto", label: "Auto" },
                      { id: "main", label: "Toujours principal" },
                      { id: "light", label: "Toujours léger" },
                    ]}
                    onChange={(v) => set("fusion_routing", v)}
                  />
                </Field>
                <div className="space-y-1">
                  <div className="text-xs font-medium text-ink-300">Valeurs par défaut des nouvelles conversations</div>
                  <Switch on={draft.default_auto_fuse} onChange={(v) => set("default_auto_fuse", v)} label="Auto-fusion activée" />
                  <Switch on={draft.default_caveman} onChange={(v) => set("default_caveman", v)} label="Mode Concis (Caveman) activé" />
                  <Switch on={draft.default_ponytail} onChange={(v) => set("default_ponytail", v)} label="Mode Code minimal (Ponytail) activé" />
                </div>
                <Field
                  label="Prompt système de fusion"
                  hint={
                    <>
                      Garde le titre « ## Réponse fusionnée » : c'est cette section seule qui est rejouée dans l'historique (Fusion Only).{" "}
                      <button type="button" className="inline-flex items-center gap-1 text-claude hover:underline" onClick={async () => set("fusion_prompt", await api.defaultFusionPrompt())}>
                        <RotateCcw size={11} /> Réinitialiser
                      </button>
                    </>
                  }
                >
                  <textarea className={input + " min-h-[260px] font-mono text-xs leading-relaxed"} value={draft.fusion_prompt} onChange={(e) => set("fusion_prompt", e.target.value)} />
                </Field>
              </>
            )}

            {tab === "saver" && (
              <>
                <Switch
                  on={draft.compress_inputs}
                  onChange={(v) => set("compress_inputs", v)}
                  label="Compresseur d'entrées (logs, tests, stack traces, git diff)"
                  hint="Au-delà de 1 500 caractères : suppression des codes ANSI et des lignes de succès, déduplication [×N], contexte de diff réduit. Les erreurs sont toujours conservées."
                />
                <Switch
                  on={draft.offcontext_enabled}
                  onChange={(v) => set("offcontext_enabled", v)}
                  label="Stockage hors-contexte (SQLite FTS5)"
                  hint="Les fichiers de plus de 8 000 caractères sont indexés ; seuls les extraits pertinents pour chaque question sont envoyés."
                />
                <Switch
                  on={draft.prompt_cache}
                  onChange={(v) => set("prompt_cache", v)}
                  label="Prompt caching Anthropic"
                  hint="Points de cache sur le système et l'historique stable : relu à −90/95 % au tour suivant."
                />
                <Switch
                  on={draft.gemini_explicit_cache}
                  onChange={(v) => set("gemini_explicit_cache", v)}
                  label="Context caching Gemini explicite"
                  hint="Met en cache le système + le résumé de session quand ils dépassent le seuil (offre payante uniquement). Le cache implicite automatique de Gemini reste actif dans tous les cas."
                />
                <Field label="Seuil du cache Gemini explicite (tokens estimés)">
                  <input className={input} type="number" min={1024} step={512} value={draft.gemini_cache_min_tokens} onChange={(e) => set("gemini_cache_min_tokens", Number(e.target.value))} />
                </Field>
                <Switch
                  on={draft.auto_compact}
                  onChange={(v) => set("auto_compact", v)}
                  label="Compaction automatique"
                  hint="Quand l'historique dépasse le seuil, les anciens échanges sont résumés par le modèle léger (les 2 derniers restent intacts)."
                />
                <Field label="Seuil de compaction automatique (tokens estimés)">
                  <input className={input} type="number" min={2000} step={1000} value={draft.auto_compact_tokens} onChange={(e) => set("auto_compact_tokens", Number(e.target.value))} />
                </Field>
              </>
            )}

            {tab === "costs" && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Devise d'affichage">
                    <Segmented<Settings["currency"]>
                      value={draft.currency}
                      options={[{ id: "EUR", label: "€ Euro" }, { id: "USD", label: "$ Dollar" }]}
                      onChange={(v) => set("currency", v)}
                    />
                  </Field>
                  <Field label="Taux USD → EUR">
                    <input className={input} type="number" step="0.01" value={draft.usd_to_eur} onChange={(e) => set("usd_to_eur", Number(e.target.value))} />
                  </Field>
                </div>
                <Field label="Tarifs (USD par million de tokens)" hint="Le préfixe le plus long qui correspond à l'id du modèle est utilisé. Vérifie les tarifs actuels sur les pages officielles d'Anthropic et de Google.">
                  <PriceTable prices={draft.prices} onChange={(p) => set("prices", p)} />
                </Field>
              </>
            )}
            <p className="border-t border-ink-700 pt-4 text-[12.5px] leading-relaxed text-ink-500 md:hidden">{DISCLAIMER}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-ink-700 px-4 py-3 sm:px-6 sm:py-4">
          {error ? <span className="text-xs text-red-300">{error}</span> : <span className="hidden max-w-md text-[10.5px] leading-snug text-ink-500 md:block">{DISCLAIMER}</span>}
          <button onClick={onClose} className="ml-auto rounded-lg px-4 py-2 text-sm text-ink-300 hover:bg-ink-700 max-md:min-h-11">
            Annuler
          </button>
          <button onClick={save} disabled={saving} className="rounded-lg bg-claude px-4 py-2 text-sm font-medium text-ink-950 hover:brightness-110 disabled:opacity-50 max-md:min-h-11 max-md:px-6">
            {saving ? <Loader2 size={15} className="animate-spin" /> : "Enregistrer"}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
