import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The page and the API share one address, so the login cookie just works.
    proxy: {
      // Chat is a live connection (ws). It checks which address the page came from,
      // so the proxy must not change it.
      "/api/chat": { target: "ws://127.0.0.1:8081", ws: true, changeOrigin: false },
      "/api": "http://127.0.0.1:8080",
    },
  },
  test: { environment: "jsdom" },
});
