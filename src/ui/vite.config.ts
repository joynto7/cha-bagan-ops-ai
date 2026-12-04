import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The UI talks to the API through /api (proxied in dev, so no CORS and no hard-coded host in code).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  server: {
    port: 5173,
    // Bind IPv4 explicitly: "localhost" alone may resolve to [::1] only, which breaks 127.0.0.1.
    host: "127.0.0.1",
    // Types and contracts are shared with the backend (src/core, src/contracts).
    fs: { allow: [path.resolve(import.meta.dirname, "../..")] },
    proxy: {
      "/api": {
        target: process.env.API_URL ?? "http://127.0.0.1:3000",
        rewrite: (p) => p.replace(/^\/api/, ""),
      },
    },
  },
});
