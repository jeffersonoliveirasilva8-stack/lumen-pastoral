import { defineConfig, type UserConfigFnPromise } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { sentryVitePlugin } from "@sentry/vite-plugin";

const isVercel = process.env.VERCEL === "1" || process.env.DEPLOY_TARGET === "vercel";

// Identificador desta versão do app. O build grava o mesmo valor em
// /version.json; o app compara os dois para avisar o membro que há versão nova.
const APP_VERSION =
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ||
  `build-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;

// Grava dist/version.json no build (lido por useAppVersion, sempre sem cache).
const versionJsonPlugin = {
  name: "lumen-version-json",
  apply: "build" as const,
  generateBundle(this: { emitFile: (f: { type: "asset"; fileName: string; source: string }) => void }) {
    this.emitFile({
      type: "asset",
      fileName: "version.json",
      source: JSON.stringify({ version: APP_VERSION, gerado_em: new Date().toISOString() }),
    });
  },
};

const config: UserConfigFnPromise = async ({ command }) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugins: any[] = [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
  ];

  if (isVercel) {
    // Modo SPA: TanStack Router puro (sem SSR) para Vercel
    const { tanstackRouter } = await import("@tanstack/router-plugin/vite");
    plugins.push(tanstackRouter({ target: "react" }));
  } else {
    // Modo SSR: TanStack Start (para Cloudflare Workers)
    plugins.push(tanstackStart({ server: { entry: "server" } }));
  }

  plugins.push(react());
  plugins.push(versionJsonPlugin);

  // Sentry source maps em produção (requer SENTRY_AUTH_TOKEN + VITE_SENTRY_DSN)
  if (command === "build" && process.env.SENTRY_AUTH_TOKEN && process.env.VITE_SENTRY_DSN) {
    plugins.push(
      sentryVitePlugin({
        org:     process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        sourcemaps: { filesToDeleteAfterUpload: ["dist/**/*.map"] },
      }),
    );
  }

  if (command === "build" && !isVercel) {
    try {
      const { cloudflare } = await import("@cloudflare/vite-plugin");
      plugins.push(cloudflare({ viteEnvironment: { name: "ssr" } }));
    } catch {
      // cloudflare plugin optional
    }
  }

  return {
    plugins,
    // Remove console.log e debugger do bundle de produção
    esbuild: command === "build" ? { drop: ["console", "debugger"] } : {},
    // Injeta constante de build: true = Vercel SPA, false = Cloudflare SSR
    define: {
      __IS_SPA__: JSON.stringify(isVercel),
      __APP_VERSION__: JSON.stringify(command === "build" ? APP_VERSION : "dev"),
    },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    optimizeDeps: {
      include: [
        "use-sync-external-store/shim/with-selector.js",
        "use-sync-external-store/shim/index.js",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    build: isVercel ? {
      outDir: "dist",
      chunkSizeWarningLimit: 800,
      rollupOptions: {
        input: "index.html",
        output: {
          manualChunks: {
            "vendor-react": ["react", "react-dom"],
            "vendor-router": ["@tanstack/react-router", "@tanstack/react-query"],
            "vendor-supabase": ["@supabase/supabase-js"],
            "vendor-ui": ["lucide-react", "sonner", "date-fns"],
            "vendor-charts": ["recharts"],
          },
        },
      },
    } : {},
    server: {
      host: "::",
      port: 8080,
    },
  };
};

export default defineConfig(config);
