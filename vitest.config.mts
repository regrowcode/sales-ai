import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  esbuild: {
    // Los tests de componentes (.test.tsx) compilan JSX con el runtime
    // automático de React 19, igual que la app.
    jsx: "automatic",
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
    // Los tests de integración requieren el stack local de Amplify y se
    // ejecutan aparte (vitest.integration.config.mts / pnpm test:integration:db).
    exclude: ["**/*.integration.test.ts"],
  },
});
