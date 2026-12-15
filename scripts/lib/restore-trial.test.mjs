/**
 * Tests del ensayo de copia auténtica + restore con `deps` inyectado:
 * allowlist/columnas explícitas, comandos COPY reales (sin `pg_dump --where`),
 * fidelidad de transporte CSV con texto especial, rechazo de destino
 * coincidente/ajeno, fallo de restore sin falso positivo y cleanup negativo.
 * Sin Docker/BD real.
 *
 * Uso: node --test scripts/lib/restore-trial.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  RESTORE_TABLES,
  assertDistinctIdentities,
  assertSelectorNonce,
  assembleDumpScript,
  buildCopyExport,
  buildCopyImport,
  buildSnapshotExportScript,
  decodeCsvField,
  encodeCsvField,
  encodeCsvRow,
  runRestoreTrial,
} from "./restore-trial.mjs";
import { sanitizedDiagnostic } from "../db-restore-trial.mjs";
import { stackProjectPrefix } from "./harness-core.mjs";

const srcNonce = "abcd1234abcd1234abcd1234";
const srcProject = `${stackProjectPrefix(srcNonce)}-97a259`;
const srcContainer = `amplify_${srcProject}`;
const srcVolume = `amplify_${srcProject}_data`;
const source = {
  nonce: srcNonce,
  project: srcProject,
  endpoint: "http://localhost:3002",
  runDir: "/repo/.test-stack/run-" + srcNonce,
  stackRoot: "/repo/.test-stack",
};

const destNonce = "eeeeeeeeeeeeeeeeeeeeeeee";
const destProject = `${stackProjectPrefix(destNonce)}-111111`;
const destContainer = `amplify_${destProject}`;
const destVolume = `amplify_${destProject}_data`;
const dest = {
  nonce: destNonce,
  project: destProject,
  endpoint: "http://localhost:3003",
  runDir: "/tmp/opencode/pg-restore-" + destNonce,
  stackRoot: "/tmp/opencode",
};

const marker = { org: "f0f0f0f0-0000-4000-8000-000000000001", draft: "d", evidence: "e" };

const silentLog = () => ({ info: () => {}, fail: () => {} });

function makeInspect(entries) {
  const byRunDir = entries;
  const byContainer = {};
  for (const v of Object.values(entries)) byContainer[v.container] = v;
  return {
    canonicalPath: (p) => p,
    isSymlink: () => false,
    readNonce: (runDir) => byRunDir[runDir]?.nonce ?? "",
    readLocalProject: (runDir) => byRunDir[runDir]?.project ?? "",
    inspectContainer: (ref) => (byContainer[ref] ? ref : ""),
    inspectPorts: () => [
      // Endpoints 3002 (origen) y 3003 (destino): solo los acredita el
      // servicio API interno 8443/tcp según contrato.
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "127.0.0.1", port: 3003, containerPort: 8443, containerProto: "tcp" },
    ],
    inspectVolumes: (ref) => byContainer[ref]?.volume ?? "",
  };
}

const srcEntry = { nonce: srcNonce, project: srcProject, container: srcContainer, volume: srcVolume };
const destEntry = { nonce: destNonce, project: destProject, container: destContainer, volume: destVolume };

function buildDeps(overrides = {}) {
  const calls = [];
  const deps = {
    inspect: makeInspect({ [source.runDir]: srcEntry, [dest.runDir]: destEntry }),
    source,
    provisionDest: () => dest,
    prepareDestSchema: () => calls.push("prepareDestSchema"),
    insertNonSeedFixture: () => {
      calls.push("fixture");
      return marker;
    },
    dumpSource: () => {
      calls.push("dump");
      return "/tmp/opencode/dump.sql";
    },
    restoreDest: () => calls.push("restore"),
    verifyRestored: () => {
      calls.push("verify");
      return { ok: true, problems: [] };
    },
    destroyDest: () => calls.push("destroyDest"),
    removeDestDir: () => calls.push("removeDestDir"),
    removeDump: () => calls.push("removeDump"),
    ...overrides,
  };
  return { deps, calls };
}

// --- Allowlist, comandos COPY y fidelidad CSV ---

test("RESTORE_TABLES: allowlist con columnas explícitas, sin auth ni evidence_ids", () => {
  assert.deepEqual(
    RESTORE_TABLES.map((t) => t.table),
    ["organization", "campaign", "prospect", "evidence", "draft", "draft_evidence"],
  );
  for (const t of RESTORE_TABLES) {
    assert.ok(t.columns.length > 0, `${t.table} debe tener columnas explícitas`);
    assert.ok(!t.table.includes("auth"), "no debe incluir auth");
  }
  const draft = RESTORE_TABLES.find((t) => t.table === "draft");
  assert.ok(!draft.columns.includes("evidence_ids"), "draft no debe incluir la columna legacy evidence_ids");
  const link = RESTORE_TABLES.find((t) => t.table === "draft_evidence");
  assert.ok(link.columns.includes("draft_id") && link.columns.includes("evidence_id"), "vínculo con identidades exactas");
});

test("buildCopyExport: COPY SELECT con WHERE y FORMAT csv, sin pg_dump --where", () => {
  const sql = buildCopyExport("organization", ["id", "name"], "id = 'x'");
  assert.ok(sql.includes("\\copy (SELECT id, name FROM public.organization WHERE id = 'x') TO STDOUT WITH (FORMAT csv)"), sql);
  assert.ok(!sql.includes("--where"), "pg_dump --where no existe; debe usar COPY (SELECT …)");
});

test("buildCopyExport: destino de FICHERO por tabla (una salida por tabla, sin stdout mezclado)", () => {
  const sql = buildCopyExport(
    "evidence",
    ["id"],
    "organization_id = 'x'",
    "'/tmp/reg48-restore-n-evidence.csv'",
  );
  assert.ok(
    sql.includes(
      "\\copy (SELECT id FROM public.evidence WHERE organization_id = 'x') TO '/tmp/reg48-restore-n-evidence.csv' WITH (FORMAT csv)",
    ),
    sql,
  );
});

test("buildSnapshotExportScript: UNA sesión REPEATABLE READ, un \\copy por tabla a fichero distinto", () => {
  const script = buildSnapshotExportScript([
    { table: "organization", columns: ["id", "name"], where: "id = 'o'", target: "'/tmp/a.csv'" },
    { table: "campaign", columns: ["id"], where: "organization_id = 'o'", target: "'/tmp/b.csv'" },
  ]);
  const lines = script.split("\n");
  assert.equal(lines[0], "\\set ON_ERROR_STOP on", "fallo cerrado de sesión");
  assert.equal(lines[1], "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ;");
  assert.equal(
    lines.filter((l) => l.startsWith("BEGIN")).length,
    1,
    "una sola transacción/sesión: nada de psql por tabla",
  );
  assert.ok(lines[2].includes("TO '/tmp/a.csv'"), "salida por tabla a fichero propio");
  assert.ok(lines[3].includes("TO '/tmp/b.csv'"), "segunda tabla a fichero distinto");
  assert.equal(lines[lines.length - 2], "COMMIT;", "COMMIT único al final (snapshot común)");
  assert.ok(script.endsWith("COMMIT;\n"));
  // Caso límite: sin entradas sigue siendo una sesión bien formada.
  const empty = buildSnapshotExportScript([]);
  assert.ok(
    empty.startsWith("\\set ON_ERROR_STOP on\nBEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ;\n"),
    empty,
  );
  assert.ok(empty.endsWith("COMMIT;\n"));
});

test("buildCopyImport + assembleDumpScript: FROM stdin, BEGIN/COMMIT y orden FK", () => {
  const imp = buildCopyImport("draft_evidence", ["organization_id", "draft_id", "evidence_id"]);
  assert.equal(imp, "COPY public.draft_evidence (organization_id, draft_id, evidence_id) FROM stdin WITH (FORMAT csv);");

  const script = assembleDumpScript([
    { table: "organization", columns: ["id"], csv: "org1\n" },
    { table: "draft_evidence", columns: ["organization_id", "draft_id"], csv: "org1,draft1\n" },
  ]);
  assert.ok(script.startsWith("BEGIN;"), script);
  assert.ok(script.endsWith("COMMIT;\n"), script);
  assert.ok(script.includes("COPY public.organization (id) FROM stdin WITH (FORMAT csv);\norg1\n\\.\n"));
  assert.ok(script.includes("COPY public.draft_evidence (organization_id, draft_id) FROM stdin WITH (FORMAT csv);\norg1,draft1\n\\.\n"));
  // Orden FK: organization antes que draft_evidence.
  assert.ok(script.indexOf("organization (id)") < script.indexOf("draft_evidence (organization_id"));
});

test("transporte CSV: fidelidad con texto especial (round-trip sin BD)", () => {
  for (const v of ["simple", "a,b", 'say "hi"', "line1\nline2", "ünïcödé ✓", " leading", "trailing ", ""]) {
    assert.equal(decodeCsvField(encodeCsvField(v)), v, `round-trip ${JSON.stringify(v)}`);
  }
  assert.equal(decodeCsvField(encodeCsvField(null)), null);
  assert.equal(encodeCsvRow(["a,b", 'x"y', null, "z"]), '"a,b","x""y",,z');
});

// --- Guardas y flujo ---

test("assertDistinctIdentities: rechaza destino coincidente", () => {
  const res = assertDistinctIdentities(source, { ...source });
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes("same_nonce"));
  assert.ok(res.problems.includes("same_project"));
  assert.ok(res.problems.includes("same_endpoint"));
});

test("assertSelectorNonce: exige coincidencia EXACTA selector/estado; discordancia → fallo cerrado", () => {
  // Concordancia exacta: única forma de continuar.
  assert.deepEqual(
    assertSelectorNonce("abcd1234abcd1234abcd1234", { nonce: "abcd1234abcd1234abcd1234" }),
    { ok: true, problems: [] },
  );
  // Discordancias y ausencias (nunca se adopta el nonce del estado):
  const cases = [
    ["abcd1234abcd1234abcd1234", { nonce: "eeeeeeeeeeeeeeeeeeeeeeee" }],
    ["abcd1234abcd1234abcd1234", {}],
    ["abcd1234abcd1234abcd1234", null],
    ["abcd1234abcd1234abcd1234", { nonce: "abcd1234abcd1234abcd1234 " }],
    ["", { nonce: "abcd1234abcd1234abcd1234" }],
    [null, { nonce: "abcd1234abcd1234abcd1234" }],
  ];
  for (const [sel, st] of cases) {
    const res = assertSelectorNonce(sel, st);
    assert.equal(res.ok, false, `debe rechazar: ${JSON.stringify(sel)}/${JSON.stringify(st)}`);
    assert.ok(res.problems.includes("nonce_selector_mismatch"));
  }
});

test("runRestoreTrial: destino COINCIDENTE → rechaza, cero mutaciones", () => {
  const { deps, calls } = buildDeps({ provisionDest: () => ({ ...source }) });
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runRestoreTrial: destino AJENO (no verificado) → rechaza, cero mutaciones", () => {
  const foreign = {
    ...dest,
    runDir: "/tmp/opencode/foreign-xyz",
    nonce: destNonce,
    project: destProject,
    endpoint: "http://localhost:3003",
  };
  const { deps, calls } = buildDeps({ provisionDest: () => foreign });
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes("dest_identity"));
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runRestoreTrial: ancla .nonce del destino no coincide → fallo cerrado, cero mutaciones", () => {
  // Defecto .nonce (el real de provisionDest): si el destino no escribe su
  // ancla antes del arranque, readNonce(destino) vuelve "" (u otro valor) y
  // su identidad JAMÁS se acredita, aunque el stack arranque sano.
  const tampered = makeInspect({
    [source.runDir]: srcEntry,
    [dest.runDir]: { ...destEntry, nonce: "ffffffffffffffffffffffff" },
  });
  const { deps, calls } = buildDeps({
    inspect: tampered,
    provisionDest: () => ({ ...dest }),
  });
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes("dest_identity"));
  assert.ok(res.problems.includes("nonce_mismatch"));
  assert.deepEqual(calls, [], "prepare/esquema/fixture/dump jamás se ejecutan");
});

test("runRestoreTrial: restore fallido → sin falso positivo y dump borrado", () => {
  const { deps, calls } = buildDeps({
    restoreDest: () => {
      calls.push("restore");
      throw new Error("boom (simulado)");
    },
  });
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes("restore_fallo"));
  assert.ok(!calls.includes("verify"), "verify no debe ejecutarse (sin falso positivo)");
  assert.ok(calls.includes("removeDump"), "el dump sensible debe borrarse incluso en fallo");
});

test("runRestoreTrial: destroy fallido → no borra checkout ni reporta éxito", () => {
  const { deps, calls } = buildDeps({
    destroyDest: () => {
      calls.push("destroyDest");
      throw new Error("destroy falló (simulado)");
    },
  });
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes("destroy_fallo"));
  assert.ok(!calls.includes("removeDestDir"), "no debe borrar el checkout ante destroy fallido");
  assert.ok(calls.includes("removeDump"), "el dump sensible debe borrarse incluso en fallo");
});

test("runRestoreTrial: flujo correcto → verifica y limpia", () => {
  const { deps, calls } = buildDeps();
  const res = runRestoreTrial(deps, silentLog());
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [
    "prepareDestSchema",
    "fixture",
    "dump",
    "restore",
    "verify",
    "destroyDest",
    "removeDestDir",
    "removeDump",
  ]);
});

test("sanitización (fallo): sanitizedDiagnostic del CLI con hijo inocuo → op+código+categoría, sin crudo", () => {
  const M = "SYNTH_RESTORE_RAW";
  let caught;
  try {
    // Hijo REAL e inocuo: stderr con marcador sintético + salida 6.
    execFileSync("sh", ["-c", `echo ${M} >&2; exit 6`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    caught = e;
  }
  const s = sanitizedDiagnostic("restore_trial", caught);
  assert.ok(s.includes("operación=restore_trial"), `nombra la operación: ${s}`);
  assert.ok(s.includes("código=6"), `código numérico: ${s}`);
  assert.ok(s.includes("categoría="), `categoría cerrada: ${s}`);
  assert.ok(!s.includes(M), "nunca el stderr del hijo");
  assert.ok(!s.includes("sh -c"), "nunca los argumentos del hijo");
});

test("sanitización (CLI real inocuo): nonce inválido → stderr controlado, stdout limpio, exit 1", () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), "..", "db-restore-trial.mjs");
  const r = spawnSync(process.execPath, [script], {
    // Entorno mínimo: sin PATH ni variables AWS; el CLI aborta en la
    // validación del nonce antes de leer estado o invocar docker/aws.
    env: { REG48_STACK_NONCE: "not-a-nonce" },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "", "stdout vacío en fallo controlado");
  assert.match(r.stderr ?? "", /\[restore\] ERROR: REG48_STACK_NONCE ausente o inválido/);
  assert.ok(!(r.stderr ?? "").includes("SYNTH"), "sin contenido crudo");
});

/**
 * Demuestra con el CABLEADO DE PRODUCCIÓN del lanzador restore — ejecutado en
 * un proceso real aparte (spawnSync con tuberías), sin AWS/Docker/BD — que
 * los marcadores sintéticos por AMBOS canales no llegan a la consola del
 * proceso lanzador ni a artefacto alguno, en éxito y en fallo. `proof.txt`
 * (fuera del runDir, creado por el hijo inocuo) acredita que se ejecutó.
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

test("cableado de producción spawnStackDetached (restore): ÉXITO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-restore-trial.mjs");
  await assertSpawnConsoleClean(launcher, 0);
});

test("cableado de producción spawnStackDetached (restore): FALLO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-restore-trial.mjs");
  await assertSpawnConsoleClean(launcher, 7);
});
