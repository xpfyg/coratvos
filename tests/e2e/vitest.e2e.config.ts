import { defineConfig } from "../../TVWebUI/node_modules/vitest/dist/config.js";
import react from "../../TVWebUI/node_modules/@vitejs/plugin-react/dist/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const TVWEBUI_ROOT = path.join(REPO_ROOT, "TVWebUI");
const TVWEBUI_NM = path.join(TVWEBUI_ROOT, "node_modules");

export default defineConfig({
  root: REPO_ROOT,
  plugins: [react()],
  resolve: {
    alias: {
      "@cora/sdk": path.join(TVWEBUI_ROOT, "src/sdk/index.ts"),
      "@mactv/sdk": path.join(TVWEBUI_ROOT, "src/sdk/index.ts"),
      react: path.join(TVWEBUI_NM, "react"),
      "react-dom": path.join(TVWEBUI_NM, "react-dom"),
      "lucide-react": path.join(TVWEBUI_NM, "lucide-react"),
      "motion/react": path.join(TVWEBUI_NM, "motion/dist/es/motion/lib/react.mjs"),
      motion: path.join(TVWEBUI_NM, "motion"),
      vitest: path.join(TVWEBUI_NM, "vitest")
    }
  },
  test: {
    environment: "node",
    css: false,
    include: [
      "tests/e2e/tier1/**/*.test.ts",
      "tests/e2e/tier2/**/*.test.ts",
      "tests/e2e/tier3/**/*.test.ts",
      "tests/e2e/tier5/**/*.test.ts"
    ],
    exclude: ["**/node_modules/**", "**/dist/**"]
  }
});
