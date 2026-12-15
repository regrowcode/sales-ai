import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Los tests de integración requieren el stack local de Amplify y se
    // ejecutan aparte (vitest.integration.config.mts / pnpm test:integration:db).
    exclude: ["**/*.integration.test.ts"],
  },
});
