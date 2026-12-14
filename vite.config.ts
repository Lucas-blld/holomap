import { defineConfig, loadEnv } from "vite";

const env = loadEnv("development", process.cwd(), "");
const API_PORT = Number(env.API_PORT || 8787);

export default defineConfig({
  // Site statique (GitHub Pages) : servi sous /<dépôt>/, donc chemins relatifs.
  base: process.env.VITE_STATIC_DATA === "1" ? "./" : "/",
  root: "client",
  publicDir: "public",
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: `http://localhost:${API_PORT}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
});
