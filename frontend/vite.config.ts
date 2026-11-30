import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { defineConfig, loadEnv } from "vite";

// The API target defaults to the backend on :8010; override with ORG_API_TARGET=http://host:port npm run dev
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.ORG_API_TARGET || env.VITE_API_TARGET || "http://localhost:8010";
  return {
    plugins: [
      tailwindcss(),
      react(),
      babel({
        plugins: [["babel-plugin-react-compiler", {}]],
      }),
    ],
    resolve: {
      alias: [{ find: "@", replacement: path.resolve(import.meta.dirname, "./src") }],
    },
    server: {
      port: 5180,
      proxy: { "/api": { target, changeOrigin: true } },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          // Long-lived vendor code in its own chunks so app updates stay small.
          advancedChunks: {
            groups: [
              { name: "react", test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/ },
              { name: "ui", test: /node_modules[\\/](radix-ui|@radix-ui|lucide-react|sonner|@floating-ui)[\\/]/ },
              { name: "query", test: /node_modules[\\/]@tanstack[\\/]/ },
            ],
          },
        },
      },
    },
  };
});
