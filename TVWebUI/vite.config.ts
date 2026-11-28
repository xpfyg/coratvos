import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  base: "/tv/",
  envDir: "..",
  plugins: [react()],
  resolve: {
    alias: {
      "@cora/sdk": fileURLToPath(new URL("./src/sdk/index.ts", import.meta.url)),
      "@mactv/sdk": fileURLToPath(new URL("./src/sdk/index.ts", import.meta.url))
    }
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8765",
      "/games": "http://127.0.0.1:8765",
      "/apps": "http://127.0.0.1:8765"
    }
  }
});
