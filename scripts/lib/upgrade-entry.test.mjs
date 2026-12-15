/**
 * Tests de los PUNTOS DE ENTRADA del test de upgrade (runUpgradeTest/
 * runUpgradeCleanup) con `deps` inyectado: ante identidad ausente/ajena se
 * ejecutan CERO mutaciones (sin SQL/destroy/rm) y, si `destroy` falla, se
 * retiene la evidencia. Sin Docker/BD real.
 *
 * Uso: node --test scripts/lib/upgrade-entry.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expectAbort, runUpgradeCleanup, runUpgradeTest } from "../db-migration-upgrade-test.mjs";
import { stackContainerPrefix, stackProjectPrefix } from "./harness-core.mjs";

/**
 * Demuestra con el CABLEADO DE PRODUCCIÓN del lanzador — ejecutado en un
 * proceso real aparte (spawnSync con tuberías), sin AWS/Docker/BD — que los
 * marcadores sintéticos por AMBOS canales no llegan a la consola del proceso
 * lanzador ni a artefacto alguno, en éxito y en fallo. `proof.txt` (fuera del
 * runDir, creado por el hijo inocuo) acredita que el hijo realmente se ejecutó.
 */
async function assertSpawnConsoleClean(launcherPath, exitCode) {
  const sandbox = mkdtempSync(join("/tmp/opencode", "spawn-prod-"));
  const runDir = join(sandbox, "run");
  mkdirSync(runDir);
  const proof = join(sandbox, "proof.txt");
  const M_OUT = `SYNTH_SPAWN_OUT_${exitCode}`;
  const M_ERR = `SYNTH_SPAWN_ERR_${exitCode}`;
  const childCmd = `echo ${M_OUT}; echo ${M_ERR} >&2; touch ${JSON.stringify(proof)}; exit ${exitCode}`;
  const script = [
    `const { spawnStackDetached } = await import(${JSON.stringify(pathToFileURL(launcherPath).href)});`,
    `spawnStackDetached(${JSON.stringify(runDir)}, "sh", ["-c", ${JSON.stringify(childCmd)}]);`,
    `await new Promise((r) => setTimeout(r, 500));`,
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
    assert.deepEqual(readdirSync(runDir), [], "el lanzador no crea artefacto alguno");
    assert.deepEqual(
      readdirSync(sandbox).sort(),
      ["proof.txt", "run"],
      "el sandbox solo contiene lo creado por la prueba, no por el lanzador",
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

test("cableado de producción spawnStackDetached (upgrade): ÉXITO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-migration-upgrade-test.mjs");
  await assertSpawnConsoleClean(launcher, 0);
});

test("cableado de producción spawnStackDetached (upgrade): FALLO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-migration-upgrade-test.mjs");
  await assertSpawnConsoleClean(launcher, 7);
});

const nonce = "abcd1234abcd1234abcd1234";
const project = `${stackProjectPrefix(nonce)}-97a259`;
const container = `amplify_${project}`;
const workDir = `/tmp/opencode/migration-upgrade-${nonce}`;
const stackDir = `${workDir}/stack`;

const silentLog = () => ({ info: () => {}, fail: () => {} });

const goodInspect = {
  canonicalPath: (p) => p,
  isSymlink: () => false,
  readNonce: () => nonce,
  readLocalProject: () => project,
  inspectContainer: () => container,
  inspectPorts: () => [{ ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }],
  inspectVolumes: () => `amplify_${project}_data`,
};

/** `expected` para la re-verificación de identidad del cleanup (como runUpgradeTest). */
const expectedIdentity = {
  runDir: stackDir,
  stackRoot: workDir,
  nonce,
  projectPrefix: stackProjectPrefix(nonce),
  containerPrefix: stackContainerPrefix(nonce),
  volumeAnchor: nonce,
  endpoint: "http://localhost:3002",
  project,
};

function buildDeps(overrides = {}) {
  const calls = [];
  const deps = {
    tempRoot: "/tmp/opencode",
    migrationsDir: "/repo/migrations",
    generateNonce: () => nonce,
    exists: () => false,
    mkdir: () => {},
    writeFile: () => {},
    copyFile: () => {},
    backendConfigJson: () => "{}",
    spawnStack: () => {},
    waitHealthy: () => ({ endpoint: "http://localhost:3002", project }),
    inspect: { ...goodInspect },
    migrationApply: () => calls.push("migrationApply"),
    dbQuery: () => {
      calls.push("dbQuery");
      return "";
    },
    destroy: () => calls.push("destroy"),
    removeDir: () => calls.push("removeDir"),
    ...overrides,
  };
  return { deps, calls };
}

test("runUpgradeTest: identidad AJENA → cero mutaciones (sin SQL/destroy/rm)", () => {
  const { deps, calls } = buildDeps({
    inspect: { ...goodInspect, readNonce: () => "eeeeeeeeeeeeeeeeeeeeeeee" },
  });
  const res = runUpgradeTest(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.verified, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runUpgradeTest: identidad AUSENTE (inspect vacío) → cero mutaciones", () => {
  const { deps, calls } = buildDeps({
    inspect: {
      canonicalPath: (p) => p,
      isSymlink: () => false,
      readNonce: () => "",
      readLocalProject: () => "",
      inspectContainer: () => "",
      inspectPorts: () => [],
      inspectVolumes: () => "",
    },
  });
  const res = runUpgradeTest(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.verified, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runUpgradeCleanup: destroy fallido NO borra la evidencia", () => {
  const { deps, calls } = buildDeps({
    destroy: () => {
      calls.push("destroy");
      throw new Error("boom (simulado)");
    },
  });
  const res = runUpgradeCleanup(deps, { stackDir, workDir, expected: expectedIdentity }, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.removed, false);
  assert.deepEqual(calls, ["destroy"], "removeDir no debe ejecutarse tras destroy fallido");
});

test("runUpgradeCleanup: destroy ok → destroy + removeDir", () => {
  const { deps, calls } = buildDeps();
  const res = runUpgradeCleanup(deps, { stackDir, workDir, expected: expectedIdentity }, silentLog());
  assert.equal(res.ok, true);
  assert.equal(res.removed, true);
  assert.deepEqual(calls, ["destroy", "removeDir"]);
});

test("runUpgradeCleanup: identidad NO probada en vivo → NUNCA destruye ni borra", () => {
  // Defensa ante un stack sustituido durante los escenarios: la re-verificación
  // previa al destroy falla cerrado y se conserva la evidencia de recuperación.
  const { deps, calls } = buildDeps({
    inspect: { ...goodInspect, readNonce: () => "ffffffffffffffffffffffff" },
  });
  const out = { fail: [] };
  const log = { info: () => {}, fail: (m) => out.fail.push(m) };
  const res = runUpgradeCleanup(deps, { stackDir, workDir, expected: expectedIdentity }, log);
  assert.equal(res.ok, false);
  assert.equal(res.removed, false);
  assert.deepEqual(calls, [], "ni destroy ni removeDir sin identidad probada");
  assert.ok(res.problems.includes("pre_cleanup_identity"));
  assert.ok(res.problems.includes("nonce_mismatch"));
  const printed = out.fail.join("|");
  assert.ok(printed.includes("no se destruye"), `nombra la negación: ${printed}`);
  assert.ok(printed.includes("Evidencia de recuperación"), `conserva evidencia saneada: ${printed}`);
});

test("runUpgradeTest: SIN ancla .nonce → identidad falla cerrado y conserva evidencia de recuperación", () => {
  // Defecto real detectado por devops: sin .nonce escrito antes del arranque,
  // readNonce devuelve "" y el stack queda arrancado sin acreditación posible.
  const { deps, calls } = buildDeps({
    inspect: { ...goodInspect, readNonce: () => "" }, // como readNonceFile sin ancla
  });
  const out = { fail: [] };
  const log = { info: () => {}, fail: (m) => out.fail.push(m) };
  const res = runUpgradeTest(deps, log);
  assert.equal(res.ok, false);
  assert.equal(res.verified, false);
  assert.ok(res.problems.includes("nonce_mismatch"));
  assert.deepEqual(calls, [], "sin identidad: ni SQL, ni destroy, ni rm");
  const printed = out.fail.join("|");
  assert.ok(printed.includes("Evidencia de recuperación"), `evidencia saneada de recuperación: ${printed}`);
  assert.ok(printed.includes(nonce), "apunta al nonce propio (sintético, no secreto)");
});

test("runUpgradeTest: .nonce EXCLUSIVO (0600) ANTES del arranque → identidad acreditable", () => {
  // Doble que emula readNonceFile real: solo devuelve el nonce si la entrada
  // escribió el ancla (orden verificado respecto al arranque del stack).
  let nonceOnDisk = "";
  let nonceMode = null;
  const order = [];
  const { deps } = buildDeps({
    writeFile: (p, c, o) => {
      if (p === join(stackDir, ".nonce")) {
        nonceOnDisk = String(c).trim();
        nonceMode = o?.mode ?? null;
        order.push("nonce");
      }
    },
    spawnStack: () => order.push("spawn"),
    inspect: { ...goodInspect, readNonce: () => nonceOnDisk },
  });
  const res = runUpgradeTest(deps, silentLog());
  assert.equal(res.verified, true, "con el ancla escrita, la identidad se acredita");
  assert.equal(nonceOnDisk, nonce, "contenido exacto del ancla");
  assert.equal(nonceMode, 0o600, "modo exclusivo 0600");
  assert.deepEqual(order, ["nonce", "spawn"], ".nonce se escribe ANTES del arranque");
});

test("sanitización (éxito): runUpgradeTest no imprime contenido de hijos ni claves", () => {
  const KEY = "SYNTH_UPGRADE_KEY";
  const out = { info: [], fail: [] };
  const log = { info: (m) => out.info.push(m), fail: (m) => out.fail.push(m) };
  const { deps } = buildDeps({
    waitHealthy: () => ({ endpoint: "http://localhost:3002", project, KEY }),
  });
  const res = runUpgradeTest(deps, log);
  assert.equal(res.verified, true);
  const printed = [...out.info, ...out.fail].join("|");
  assert.ok(!printed.includes(KEY), "nunca imprimir claves ni en éxito");
  assert.ok(printed.includes("identidad verificada"), `stdout controlado: ${printed}`);
});

test("sanitización (fallo): fallo de escenario con hijo inocuo → stderr saneado, sin salida cruda", () => {
  const M = "SYNTH_SCENARIO_RAW";
  const out = { info: [], fail: [] };
  const log = { info: (m) => out.info.push(m), fail: (m) => out.fail.push(m) };
  const calls = [];
  const { deps } = buildDeps({
    migrationApply: () => {
      calls.push("migrationApply");
      // Hijo REAL e inocuo: stderr con marcador sintético + salida 3.
      execFileSync("sh", ["-c", `echo ${M} >&2; exit 3`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    },
    destroy: () => calls.push("destroy"),
    removeDir: () => calls.push("removeDir"),
  });
  const res = runUpgradeTest(deps, log);
  assert.equal(res.verified, true);
  assert.equal(res.ok, false, "el escenario falló aunque el cleanup propio corrió");
  assert.ok(calls.includes("destroy") && calls.includes("removeDir"));
  const printed = out.fail.join("|");
  assert.ok(printed.includes("operación=escenario"), `nombra la operación: ${printed}`);
  assert.ok(printed.includes("código=3"), `código numérico: ${printed}`);
  assert.ok(!printed.includes(M), "nunca el stderr del hijo");
  assert.ok(!printed.includes("sh -c"), "nunca los argumentos del hijo");
});

test("sanitización (fallo): destroy de cleanup con hijo inocuo → saneado y evidencia retenida", () => {
  const M = "SYNTH_CLEANUP_RAW";
  const out = { info: [], fail: [] };
  const log = { info: (m) => out.info.push(m), fail: (m) => out.fail.push(m) };
  const calls = [];
  const { deps } = buildDeps({
    destroy: () => {
      calls.push("destroy");
      execFileSync("sh", ["-c", `echo ${M} >&2; exit 9`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    },
    removeDir: () => calls.push("removeDir"),
  });
  const res = runUpgradeCleanup(deps, { stackDir, workDir, expected: expectedIdentity }, log);
  assert.equal(res.ok, false);
  assert.equal(res.removed, false);
  assert.deepEqual(calls, ["destroy"], "removeDir no debe ejecutarse");
  const printed = out.fail.join("|");
  assert.ok(printed.includes("operación=destroy"), `nombra la operación: ${printed}`);
  assert.ok(printed.includes("código=9"), `código numérico: ${printed}`);
  assert.ok(!printed.includes(M), "nunca el stderr del hijo");
  assert.ok(!printed.includes("sh -c"), "nunca los argumentos del hijo");
  assert.ok(printed.includes("se retiene la evidencia"));
});

test("expectAbort: aborto esperado (do not reconcile) → sin throw", () => {
  const deps = {
    migrationApply: () => {
      const err = new Error("Command failed (simulado)");
      err.status = 1;
      err.stderr = "ERROR: 2 rows do not reconcile: orphan links present";
      throw err;
    },
  };
  expectAbort(deps, "/tmp/opencode/x"); // no debe lanzar
});

test("expectAbort: causa no esperada → diagnóstico controlado, sin stderr crudo del hijo", () => {
  const M = "SYNTH_ABORT_RAW";
  const deps = {
    migrationApply: () =>
      execFileSync("sh", ["-c", `echo ${M} >&2; exit 4`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
  };
  assert.throws(
    () => expectAbort(deps, "/tmp/opencode/x"),
    (e) => {
      const s = `${e?.controlled ?? ""}|${e?.message ?? ""}`;
      return s.includes("código=4") && !s.includes(M) && !s.includes("sh -c");
    },
    "debe lanzar diagnóstico controlado sin contenido del hijo",
  );
});
