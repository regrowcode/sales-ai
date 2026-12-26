#!/usr/bin/env node
/**
 * Runner de la suite de integración de BD con stacks AISLADOS por suite
 * (REG-51, hallazgo QA: cuotas compartidas).
 *
 * POR QUÉ: las cuotas diarias son por BASE y forman parte del contrato
 * aprobado (Hunter: 10 consultas/día; análisis: 20/día — REG-49/REG-50).
 * Dos suites en el MISMO stack se roban la cuota: la segunda falla en
 * cascada (RateLimited real, no simulado). Elevar las cuotas exigiría una
 * migración y omitir tests debilitaría la cobertura; el harness ya provee
 * el mecanismo correcto: un stack local desechable POR ejecución.
 *
 * CÓMO: para cada fichero `*.integration.test.ts`:
 *   1. `db-harness setup` → stack propio + nonce de ESA suite.
 *   2. `vitest run --config vitest.integration.config.mts <fichero>` con
 *      REG48_STACK_NONCE=<nonce de esa suite> (la suite valida la identidad
 *      del stack en vivo, como siempre).
 *   3. `db-harness teardown <nonce>` — destruye ÚNICAMENTE ese stack
 *      (verificación de identidad incluida), también tras un fallo, salvo
 *      `--keep-on-failure` (retiene el stack de la suite fallida para
 *      depuración focal; el nonce se imprime y NO es un secreto).
 *
 * Uso:
 *   pnpm test:integration:db                 # todas las suites, aisladas
 *   pnpm test:integration:db -- dashboard    # filtra suites por subcadena
 *   pnpm test:integration:db -- --keep-on-failure
 *
 * Escape hatch (depuración focal contra un stack vivo): exportar
 * REG48_STACK_NONCE y llamar a vitest directamente (ver .env.example).
 *
 * Diagnósticos saneados: solo operación, código de salida y nonce impreso
 * por el propio harness (no es secreto). Nunca se reenvían credenciales ni
 * salida cruda de los hijos de setup/teardown; la salida de vitest SÍ se
 * reenvía tal cual (ya está saneada por diseño de las suites).
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const HARNESS = join(__dirname, "db-harness.mjs");
const VITEST = join(ROOT, "node_modules", ".bin", "vitest");
const INTEGRATION_CONFIG = join(ROOT, "vitest.integration.config.mts");

/** Plazo global del runner completo (varias suites + setups + teardowns). */
const GLOBAL_DEADLINE_MS = 30 * 60_000;

const LOG = {
  info(msg) {
    console.log(`[integration-db] ${msg}`);
  },
  fail(msg) {
    console.error(`[integration-db] ERROR: ${msg}`);
  },
};

// ---------------------------------------------------------------------------
// Núcleo puro (testeable con dependencias inyectadas; sin Docker/BD)
// ---------------------------------------------------------------------------

/** Descubre las suites de integración bajo `src` (orden determinista). */
export function discoverSuites(listDir, srcRoot) {
  const out = [];
  const walk = (dir) => {
    for (const entry of listDir(dir)) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".integration.test.ts")) {
        out.push(join(srcRoot, full.slice(srcRoot.length + 1)));
      }
    }
  };
  walk(srcRoot);
  return out.sort();
}

/** Filtra suites por subcadena de ruta (como `pnpm … -- dashboard`). */
export function filterSuites(suites, filters) {
  if (!filters || filters.length === 0) return suites;
  return suites.filter((suite) => filters.some((f) => suite.includes(f)));
}

/** Extrae el nonce del stdout del harness (línea `export REG48_STACK_NONCE=`). */
export function nonceFromSetupOutput(output) {
  const match = /REG48_STACK_NONCE=([0-9a-f]{24})/u.exec(output ?? "");
  return match ? match[1] : null;
}

/**
 * Orquesta el aislamiento: un stack propio por suite, teardown SIEMPRE
 * (salvo keepOnFailure con suite fallida), resumen final y código de salida.
 *
 * deps (inyectadas para tests):
 *  - setupSuite(): { nonce } | null     (crea el stack; null = fallo)
 *  - runSuite(file, nonce): 0 | number  (vitest contra ese stack)
 *  - teardownSuite(nonce): boolean      (destruye SOLO ese stack)
 */
export async function runIsolatedIntegration(deps, log, options = {}) {
  const keepOnFailure = options.keepOnFailure === true;
  const suites = deps.suites();
  if (suites.length === 0) {
    log.fail("no hay suites de integración que ejecutar (patrón: src/**/*.integration.test.ts)");
    return { ok: false, results: [] };
  }

  const results = [];
  for (const suite of suites) {
    log.info(`suite ${suite}: creando stack propio…`);
    const setup = await deps.setupSuite();
    if (setup === null || !setup.nonce) {
      log.fail(`suite ${suite}: no se pudo crear el stack (setup)`);
      results.push({ suite, ok: false, nonce: null, tornDown: false });
      continue;
    }
    const { nonce } = setup;
    log.info(`suite ${suite}: stack listo (nonce ${nonce}); ejecutando vitest…`);
    const code = await deps.runSuite(suite, nonce);
    const ok = code === 0;
    let tornDown = false;
    if (ok || !keepOnFailure) {
      tornDown = await deps.teardownSuite(nonce);
      if (!tornDown) {
        log.fail(`suite ${suite}: teardown del stack ${nonce} falló; revísalo manualmente`);
      }
    } else {
      log.info(
        `suite ${suite}: FALLIDA; stack RETENIDO para depuración (nonce ${nonce}; teardown manual: pnpm db:teardown ${nonce})`,
      );
    }
    log.info(`suite ${suite}: ${ok ? "PASS" : "FAIL"}${tornDown ? " (stack destruido)" : ""}`);
    results.push({ suite, ok, nonce, tornDown });
  }

  const failed = results.filter((r) => !r.ok);
  log.info(
    failed.length === 0
      ? `todas las suites pasaron (${results.length}/${results.length})`
      : `suite(s) fallida(s): ${failed.length}/${results.length}`,
  );
  return { ok: failed.length === 0, results };
}

// ---------------------------------------------------------------------------
// Cableado real (Docker/vitest) — solo se usa al ejecutarse como programa
// ---------------------------------------------------------------------------

function realDeps() {
  return {
    suites: () =>
      discoverSuites(
        (dir) => readdirSync(dir, { withFileTypes: true }),
        join(ROOT, "src"),
      ),
    setupSuite: async () => {
      // stdout del harness es diagnóstico saneado (incluye el nonce, que NO
      // es secreto); stderr se descarta en origen.
      const r = spawnSync(process.execPath, [HARNESS, "setup"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (r.status !== 0) {
        LOG.fail(`db-harness setup terminó con código ${r.status ?? "n/d"}`);
        return null;
      }
      const nonce = nonceFromSetupOutput(r.stdout);
      if (nonce === null) {
        LOG.fail("no se pudo leer el nonce del setup (salida sin nonce)");
        return null;
      }
      return { nonce };
    },
    runSuite: async (suite, nonce) => {
      // La salida de vitest se reenvía tal cual (reporter estándar; las
      // suites no imprimen credenciales por diseño).
      const r = spawnSync(
        VITEST,
        ["run", "--config", INTEGRATION_CONFIG, suite],
        {
          cwd: ROOT,
          env: { ...process.env, REG48_STACK_NONCE: nonce },
          stdio: ["ignore", "inherit", "inherit"],
        },
      );
      return r.status ?? 1;
    },
    teardownSuite: async (nonce) => {
      const r = spawnSync(process.execPath, [HARNESS, "teardown", nonce], {
        encoding: "utf8",
        stdio: ["ignore", "ignore", "ignore"],
      });
      return r.status === 0;
    },
  };
}

function main() {
  const rawArgs = process.argv.slice(2);
  const keepOnFailure = rawArgs.includes("--keep-on-failure");
  const filters = rawArgs.filter((a) => !a.startsWith("--"));

  const deps = realDeps();
  // El filtro se compone sobre la función ORIGINAL (nunca sobre sí misma:
  // reasignar deps.suites llamando a deps.suites sería recursión infinita).
  const allSuites = deps.suites;
  deps.suites = () => filterSuites(allSuites(), filters);

  const watchdog = setTimeout(() => {
    LOG.fail(`plazo global de ${GLOBAL_DEADLINE_MS}ms superado`);
    process.exit(124);
  }, GLOBAL_DEADLINE_MS);
  watchdog.unref?.();

  return runIsolatedIntegration(deps, LOG, { keepOnFailure }).then((summary) => {
    clearTimeout(watchdog);
    process.exitCode = summary.ok ? 0 : 1;
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((e) => {
    // Diagnóstico saneado: categoría cerrada, sin mensaje crudo del error.
    const category =
      e?.code === "ENOENT" ? "ejecutable_ausente" : typeof e?.status === "number" ? "hijo_salida" : "desconocido";
    LOG.fail(`el runner terminó de forma inesperada (categoría=${category})`);
    process.exitCode = 1;
  });
}
