/**
 * Tests del SMOKE de integración (scripts/integration.mjs): el cableado de
 * PRODUCCIÓN (`spawnDiscarded`) descarta AMBOS canales del hijo en origen —
 * los marcadores sintéticos por stdout y stderr NO llegan a la consola del
 * proceso lanzador ni a artefacto alguno, en éxito y en fallo. Sin build ni
 * servidor real (hijos inocuos); sin Docker/BD.
 *
 * Uso: node --test scripts/lib/smoke-entry.test.mjs (también `pnpm
 * test:harness`, que descubre todos los *.test.mjs de scripts/lib/).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "integration.mjs");

/**
 * Demuestra con el CABLEADO DE PRODUCCIÓN del smoke — ejecutado en un
 * proceso real aparte (spawnSync con tuberías), sin build/servidor — que los
 * marcadores sintéticos por AMBOS canales no llegan a la consola del proceso
 * lanzador ni a artefacto alguno, en éxito y en fallo. `proof.txt` (creado
 * por el hijo inocuo) acredita que el hijo realmente se ejecutó.
 */
async function assertSpawnConsoleClean(exitCode, detached) {
  const sandbox = mkdtempSync(join("/tmp/opencode", "smoke-prod-"));
  const proof = join(sandbox, "proof.txt");
  const M_OUT = `SYNTH_SMOKE_OUT_${exitCode}`;
  const M_ERR = `SYNTH_SMOKE_ERR_${exitCode}`;
  const childCmd = `echo ${M_OUT}; echo ${M_ERR} >&2; touch ${JSON.stringify(proof)}; exit ${exitCode}`;
  const script = [
    `const { spawnDiscarded } = await import(${JSON.stringify(pathToFileURL(LAUNCHER).href)});`,
    `spawnDiscarded("sh", ["-c", ${JSON.stringify(childCmd)}], { detached: ${detached} });`,
    `await new Promise((r) => setTimeout(r, ${detached ? 500 : 0}));`,
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 15_000,
  });
  try {
    let ran = false;
    for (let i = 0; i < 20 && !ran; i++) {
      try {
        ran = statSync(proof).isFile();
      } catch {
        /* aún no */
      }
      if (!ran) await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(ran, "prueba de vida: el hijo inocuo se ejecutó");
    assert.equal(
      r.status,
      0,
      `el proceso lanzador debe salir 0 (stdout=${JSON.stringify(r.stdout)} stderr=${JSON.stringify(r.stderr)})`,
    );
    assert.equal(r.stdout, "", `stdout del lanzador sin marcadores: ${JSON.stringify(r.stdout)}`);
    assert.equal(r.stderr, "", `stderr del lanzador sin marcadores: ${JSON.stringify(r.stderr)}`);
    assert.deepEqual(
      readdirSync(sandbox).sort(),
      ["proof.txt"],
      "el sandbox solo contiene lo creado por el hijo, no por el lanzador",
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

test("cableado de producción spawnDiscarded (smoke): ÉXITO → sin marcadores en consola ni artefactos", async () => {
  await assertSpawnConsoleClean(0, true);
});

test("cableado de producción spawnDiscarded (smoke): FALLO → sin marcadores en consola ni artefactos", async () => {
  await assertSpawnConsoleClean(7, true);
});

test("cableado de producción spawnDiscarded (smoke), hijo en primer plano: FALLO → sin marcadores", async () => {
  await assertSpawnConsoleClean(3, false);
});
