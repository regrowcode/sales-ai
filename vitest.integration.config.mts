import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Suite de integración contra el stack local real de Amplify Gen 3
 * (`aws amplifygen3 local run`). No usa mocks: valida RLS, aislamiento por
 * organización, idempotencia concurrente y transiciones de estado contra la
 * base de datos real.
 *
 * Prerrequisitos (ver scripts/db-integration-setup.sh):
 *  - stack local corriendo (http://localhost:3001)
 *  - usuarios de prueba creados y seed aplicado
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Los escenarios de integración son secuenciales y comparten el stack:
    // sin paralelismo de archivos para evitar interferencias en el estado.
    fileParallelism: false,
    maxWorkers: 1,
  },
});
