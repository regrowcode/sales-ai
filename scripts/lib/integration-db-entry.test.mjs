/**
 * Tests del runner de integración aislada (scripts/integration-db.mjs):
 * un stack propio POR suite, teardown siempre (salvo retención explícita de
 * fallo) y resumen/código de salida correctos. Dependencias inyectadas: sin
 * Docker, sin BD, sin vitest real.
 *
 * Uso: node --test scripts/lib/integration-db-entry.test.mjs (también
 * `pnpm test:harness`, que descubre los *.test.mjs de scripts/lib/).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER = await import(
  pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "integration-db.mjs")).href
);

function fakeLog() {
  const lines = { info: [], fail: [] };
  return {
    lines,
    log: {
      info: (m) => lines.info.push(m),
      fail: (m) => lines.fail.push(m),
    },
  };
}

// --- descubrimiento --------------------------------------------------------

test("discoverSuites: encuentra .integration.test.ts anidados, ordenado y sin extraños", () => {
  const tree = {
    src: ["lib"],
    "src/lib": ["data", "dashboard"],
    "src/lib/data": ["repositories.integration.test.ts", "repositories.test.ts", "client.ts"],
    "src/lib/dashboard": ["dashboard.integration.test.ts", "core.test.ts"],
  };
  const listDir = (dir) =>
    (tree[dir] ?? []).map((name) => ({
      name,
      isDirectory: () => !name.endsWith(".ts"),
      isFile: () => name.endsWith(".ts"),
    }));
  assert.deepEqual(RUNNER.discoverSuites(listDir, "src"), [
    join("src", "lib", "dashboard", "dashboard.integration.test.ts"),
    join("src", "lib", "data", "repositories.integration.test.ts"),
  ]);
});

test("filterSuites: subcadena de ruta; sin filtros devuelve todo", () => {
  const suites = ["src/lib/dashboard/dashboard.integration.test.ts", "src/lib/data/repositories.integration.test.ts"];
  assert.deepEqual(RUNNER.filterSuites(suites, []), suites);
  assert.deepEqual(RUNNER.filterSuites(suites, ["dashboard"]), [suites[0]]);
  assert.deepEqual(RUNNER.filterSuites(suites, ["no-existe"]), []);
});

// --- parseo del nonce ------------------------------------------------------

test("nonceFromSetupOutput: extrae el nonce de 24 hex del stdout del harness; nada sin nonce", () => {
  const out = "[harness] mutaciones aplicadas: migrate,rotate,seed,write\n[harness] export REG48_STACK_NONCE=3ab0ca91dfff49dc9215df85\n";
  assert.equal(RUNNER.nonceFromSetupOutput(out), "3ab0ca91dfff49dc9215df85");
  assert.equal(RUNNER.nonceFromSetupOutput(""), null);
  assert.equal(RUNNER.nonceFromSetupOutput(null), null);
  assert.equal(RUNNER.nonceFromSetupOutput("REG48_STACK_NONCE=corto"), null);
});

// --- orquestación aislada --------------------------------------------------

function makeDeps({ suites, setupCodes = [], runCodes = [], teardownCodes = [] }) {
  const calls = { setup: 0, run: [], teardown: [] };
  let setupN = 0;
  return {
    calls,
    deps: {
      suites: () => suites,
      setupSuite: async () => {
        const code = setupCodes[setupN++] ?? 0;
        calls.setup += 1;
        return code === 0 ? { nonce: `nonce${setupN}${"0".repeat(18)}`.slice(0, 24) } : null;
      },
      runSuite: async (file, nonce) => {
        calls.run.push([file, nonce]);
        return runCodes[calls.run.length - 1] ?? 0;
      },
      teardownSuite: async (nonce) => {
        calls.teardown.push(nonce);
        return teardownCodes[calls.teardown.length - 1] ?? true;
      },
    },
  };
}

test("aislamiento: cada suite recibe su PROPIO nonce y teardown de ESE nonce", async () => {
  const { deps, calls } = makeDeps({
    suites: ["a.integration.test.ts", "b.integration.test.ts"],
  });
  const { lines, log } = fakeLog();
  const summary = await RUNNER.runIsolatedIntegration(deps, log);
  assert.equal(summary.ok, true);
  assert.equal(calls.setup, 2);
  assert.equal(calls.teardown.length, 2);
  assert.equal(calls.run.length, 2);
  // Cada ejecución usó el nonce creado para ESA suite (aislamiento real).
  assert.equal(calls.run[0][1], calls.teardown[0]);
  assert.equal(calls.run[1][1], calls.teardown[1]);
  assert.notEqual(calls.run[0][1], calls.run[1][1]);
  assert.match(lines.info.join("\n"), /todas las suites pasaron \(2\/2\)/u);
});

test("suite fallida: teardown SE ejecuta igual y el resumen marca el fallo", async () => {
  const { deps, calls } = makeDeps({
    suites: ["ok.integration.test.ts", "ko.integration.test.ts"],
    runCodes: [0, 1],
  });
  const { lines, log } = fakeLog();
  const summary = await RUNNER.runIsolatedIntegration(deps, log);
  assert.equal(summary.ok, false);
  assert.equal(summary.results[1].ok, false);
  assert.equal(calls.teardown.length, 2, "el stack de la suite fallida también se destruye");
  assert.match(lines.info.join("\n"), /suite\(s\) fallida\(s\): 1\/2/u);
});

test("keep-on-failure: la suite fallida RETIENE su stack (teardown solo de las que pasan)", async () => {
  const { deps, calls } = makeDeps({
    suites: ["ok.integration.test.ts", "ko.integration.test.ts"],
    runCodes: [0, 1],
  });
  const { lines, log } = fakeLog();
  const summary = await RUNNER.runIsolatedIntegration(deps, log, { keepOnFailure: true });
  assert.equal(summary.ok, false);
  assert.equal(summary.results[1].tornDown, false);
  assert.equal(calls.teardown.length, 1);
  assert.match(lines.info.join("\n"), /stack RETENIDO para depuración/u);
});

test("fallo de setup: se registra, no se ejecuta vitest y se continúa con la siguiente suite", async () => {
  const { deps, calls } = makeDeps({
    suites: ["a.integration.test.ts", "b.integration.test.ts"],
    setupCodes: [1, 0],
  });
  const { log } = fakeLog();
  const summary = await RUNNER.runIsolatedIntegration(deps, log);
  assert.equal(summary.ok, false);
  assert.equal(summary.results[0].nonce, null);
  assert.equal(calls.run.length, 1, "solo la suite con stack se ejecuta");
  assert.equal(summary.results[1].ok, true);
});

test("sin suites (filtro sin coincidencias): fallo explícito, sin stacks", async () => {
  const { deps, calls } = makeDeps({ suites: [] });
  const { lines, log } = fakeLog();
  const summary = await RUNNER.runIsolatedIntegration(deps, log);
  assert.equal(summary.ok, false);
  assert.equal(calls.setup, 0);
  assert.equal(lines.fail.length, 1);
});
