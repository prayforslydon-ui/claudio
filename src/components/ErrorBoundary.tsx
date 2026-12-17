import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Copy, RotateCcw } from "lucide-react";
import { copyText } from "../lib/bridge";

interface Props {
  /** Nom de la zone, affiché dans le message (« Atelier », « Révision »…). */
  label: string;
  children: ReactNode;
  /** Change de valeur → l'erreur est oubliée (ex. changement de vue ou de document). */
  resetKey?: unknown;
  compact?: boolean;
}

interface State {
  error: Error | null;
  stack: string;
}

/**
 * Filet de sécurité par zone : une erreur de rendu n'efface plus toute l'interface
 * (l'ancien « écran vide avec seulement la barre latérale »). Seule la zone fautive
 * affiche ce panneau, avec un bouton pour la relancer.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, stack: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[Claudio] erreur dans « ${this.props.label} »`, error, info.componentStack);
    this.setState({ stack: info.componentStack ?? "" });
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, stack: "" });
  }

  render() {
    const { error, stack } = this.state;
    if (!error) return this.props.children;
    const details = `${error.name}: ${error.message}\n${(error.stack ?? "").split("\n").slice(1, 6).join("\n")}\n${stack.split("\n").slice(0, 8).join("\n")}`;
    return (
      <div className={`flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-auto ${this.props.compact ? "p-4" : "p-8"}`}>
        <div className="glass w-full max-w-lg animate-rise-in rounded-2xl p-5">
          <div className="flex items-center gap-2.5 text-sm font-medium text-ink-100">
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-red-500/15 text-red-300">
              <AlertTriangle size={16} />
            </span>
            Un souci est survenu dans « {this.props.label} »
          </div>
          <p className="mt-3 text-sm text-ink-400">
            Le reste de Claudio fonctionne normalement. Tes données ne sont pas touchées : relance simplement cette zone.
          </p>
          <pre className="mt-3 max-h-32 overflow-auto rounded-lg bg-black/30 p-2.5 font-mono text-[11px] text-ink-400 select-text">{error.message}</pre>
          <div className="mt-4 flex gap-2">
            <button
              onClick={() => this.setState({ error: null, stack: "" })}
              className="inline-flex items-center gap-1.5 rounded-lg bg-claude px-3 py-1.5 text-sm font-medium text-ink-950 hover:brightness-110"
            >
              <RotateCcw size={14} /> Relancer
            </button>
            <button
              onClick={() => copyText(details).catch(() => {})}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-ink-300 hover:bg-white/5"
            >
              <Copy size={14} /> Copier le détail
            </button>
          </div>
        </div>
      </div>
    );
  }
}
