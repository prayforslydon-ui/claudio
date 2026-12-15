import type { ExchangeRecord, Exchange, InputInfo, Settings, SourceState } from "./types";

export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return (n / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " k";
  return (n / 1_000_000).toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " M";
}

export function formatMoney(usd: number, settings: Settings | null): string {
  const eur = settings?.currency !== "USD";
  const value = eur ? usd * (settings?.usd_to_eur ?? 0.86) : usd;
  const digits = value < 0.01 ? 4 : value < 1 ? 3 : 2;
  return value.toLocaleString("fr-FR", {
    style: "currency",
    currency: eur ? "EUR" : "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatChars(n: number): string {
  if (n < 1000) return `${n} car.`;
  return `${(n / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k car.`;
}

/** « claude-haiku-5-5 » → « Claude Haiku 5.5 », « gemini-3.5-flash » → « Gemini 3.5 Flash » */
export function prettyModel(id: string): string {
  if (!id) return "";
  const parts = id.replace(/^models\//, "").split("-");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    // regroupe « 5-5 » → « 5.5 »
    if (/^\d+$/.test(p) && /^\d+$/.test(parts[i + 1] ?? "") && parts[i + 1].length <= 2) {
      out.push(`${p}.${parts[i + 1]}`);
      i++;
      continue;
    }
    if (/^\d{8}$/.test(p)) continue; // date de snapshot
    out.push(/^\d/.test(p) ? p : p.charAt(0).toUpperCase() + p.slice(1));
  }
  return out.join(" ");
}

const emptyInput: InputInfo = { attachments: [], text_compression: null, has_raw: false };

function sourceFrom(text: string, error: string | null): SourceState {
  if (error) return { text, status: "error", error };
  if (text) return { text, status: "done", error: null };
  return { text: "", status: "idle", error: null };
}

export function fromRecord(r: ExchangeRecord): Exchange {
  return {
    id: r.id,
    chatId: r.chat_id,
    prompt: r.prompt,
    input: r.input ?? emptyInput,
    claudeModel: r.claude_model,
    geminiModel: r.gemini_model,
    synthesizer: r.synthesizer,
    claude: sourceFrom(r.claude_text, r.claude_error),
    gemini: sourceFrom(r.gemini_text, r.gemini_error),
    fusion: sourceFrom(r.fusion_text, r.fusion_error),
    createdAt: r.created_at,
    live: false,
    statusMessage: null,
  };
}

export function newExchange(
  id: string,
  chatId: string,
  prompt: string,
  settings: Settings,
  autoFuse: boolean,
): Exchange {
  return {
    id,
    chatId,
    prompt,
    input: emptyInput,
    claudeModel: settings.claude_model,
    geminiModel: settings.gemini_model,
    synthesizer: "",
    claude: { text: "", status: "waiting", error: null },
    gemini: { text: "", status: "waiting", error: null },
    fusion: { text: "", status: autoFuse ? "waiting" : "idle", error: null },
    createdAt: Date.now(),
    live: true,
    statusMessage: null,
  };
}

/** Les modèles écrivent souvent \( … \) et \[ … \] : on convertit pour remark-math, hors blocs de code. */
export function normalizeMath(md: string): string {
  return md
    .split(/(```[\s\S]*?```|~~~~[\s\S]*?~~~~|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => `$${m}$`),
    )
    .join("");
}

export function isTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return [
    "md", "txt", "log", "json", "jsonl", "csv", "tsv", "xml", "yml", "yaml", "toml", "ini", "cfg", "conf", "env",
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "java", "kt", "kts", "swift", "c", "h", "cpp",
    "hpp", "cc", "cs", "php", "lua", "luau", "sh", "bash", "zsh", "ps1", "bat", "sql", "html", "htm", "css", "scss",
    "vue", "svelte", "diff", "patch", "gradle", "dockerfile", "makefile", "cmake", "tex", "r", "dart", "zig",
  ].includes(ext) || /^(dockerfile|makefile|readme|license)$/i.test(file.name);
}
