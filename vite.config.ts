import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// process.env est fourni par Node au moment du build (pas besoin de @types/node)
const env = (globalThis as any).process.env as Record<string, string | undefined>;
const host = env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: {
    // pdf.js 4 utilise des fonctionnalités ES2022 (await de premier niveau, champs privés).
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    minify: env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: !!env.TAURI_ENV_DEBUG,
  },
});
