#!/usr/bin/env node
/**
 * REG-48 · Test de upgrade de la migración 3 (draft_evidence) — anomalías y válido.
 *
 * AISLADO y reproducible: crea su propio stack desechable con NOMBRE ÚNICO
 * (nonce) y directorio temporal único. Escribe el ancla de identidad
 * `.nonce` (EXCLUSIVO, 0600) ANTES del arranque: sin él, `performStackCheck`
 * falla cerrado por nonce_mismatch y deja un stack arrancado sin acreditación
 * posible. Verifica la identidad COMPLETA del stack (checkout canónico, nonce,
 * proyecto, contenedor, volumen y endpoint) mediante `performStackCheck` con
 * el MISMO adaptador read-only que `db-harness`, ANTES de cualquier mutación.
 * Ante identidad ausente/ajena NO se ejecuta SQL, destroy ni rm: se conserva
 * la EVIDENCIA DE RECUPERACIÓN saneada (ruta y nonce propios, sin secretos).
 * El cleanup re-verifica la identidad EN VIVO justo antes de destruir; si
 * `destroy` falla, también se retiene la evidencia.
 *
 * Comprueba que la migración 3:
 *   - ABORTA transaccionalmente ante vínculos huérfanos/cruzados/duplicados,
 *     CONSERVANDO la columna y los datos (rollback sin pérdida);
 *   - COMPLETA y rellena la tabla cuando todo concilia.
 *
 * Diagnósticos saneados (criterio 3): el stderr de hijos se usa SOLO para
 * comprobar patrones esperados; nunca se imprime. Sin argumentos ni
 * e.message: operación fija, código numérico y categoría cerrada.
 *
 * Uso: node scripts/db-migration-upgrade-test.mjs
 */

import { spawn, execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  generateNonce,
  performStackCheck,
  stackContainerPrefix,
  stackProjectPrefix,
} from "./lib/harness-core.mjs";
import { buildInspectDeps } from "./lib/stack-inspect.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const TEMP_ROOT = "/tmp/opencode";

// Fixtures desechables (IDs propios; sin colisión con seed.sql).
const F = {
  org: "dddddddd-0000-4000-8000-000000000001",
  camp: "dddddddd-0000-4000-8000-000000000002",
  pros1: "dddddddd-0000-4000-8000-000000000003",
  pros2: "dddddddd-0000-4000-8000-000000000004",
  evid1: "dddddddd-0000-4000-8000-000000000005",
  evid2: "dddddddd-0000-4000-8000-000000000006",
  orphan: "dddddddd-0000-4000-8000-0000000000ff",
  draftBad: "dddddddd-0000-4000-8000-0000000000aa",
  draftGood: "dddddddd-0000-4000-8000-0000000000bb",
};

const LOG = {
  info: (m) => console.log(`[upgrade] ${m}`),
  fail: (m) => console.error(`[upgrade] ERROR: ${m}`),
};

// ---------------------------------------------------------------------------
// Diagnósticos saneados (criterio 3)
// ---------------------------------------------------------------------------

/** Error controlado propio: literal/códigos del harness, sin contenido externo. */
function controlledError(literal) {
  const e = new Error(literal);
  e.controlled = literal;
  return e;
}

/**
 * Diagnóstico de error SANEADO: allowlist de operación + código de salida
 * numérico + categoría cerrada. Nunca expone argumentos, e.message,
 * stdout/stderr ni logs crudos de hijos.
 */
function sanitizedDiagnostic(op, e) {
  if (typeof e?.controlled === "string") {
    return `operación=${op} detalle_controlado=${e.controlled}`;
  }
  const status = typeof e?.status === "number" ? e.status : null;
  const category =
    status !== null ? "hijo_salida" : e?.code === "ENOENT" ? "ejecutable_ausente" : "desconocido";
  return `operación=${op} código=${status ?? "n/d"} categoría=${category}`;
}

function backendConfigJson(nonce) {
  return JSON.stringify(
    {
      name: stackProjectPrefix(nonce),
      backend: {
        auth: {
          appName: "Upgrade Test",
          emailAndPassword: { enabled: true, requireEmailVerification: false, disableSignUp: true },
        },
      },
    },
    null,
    2,
  );
}

/**
 * Cableado de PRODUCCIÓN del hijo detached: descarta AMBOS canales en origen
 * y no crea fichero alguno de log (ni 0600, que no es solución). Exportado
 * para su prueba con hijos inocuos usando ESTE cableado exacto.
 */
export function spawnStackDetached(cwd, command, args) {
  const child = spawn(command, args, {
    cwd,
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
  });
  child.unref();
  return child;
}

// ---------------------------------------------------------------------------
// Helpers (reales)
// ---------------------------------------------------------------------------

function awsLocal(args, cwd) {
  // stdout es DATO (JSON de estado, filas de dbQuery, procesadas en privado).
  // stderr se MANTIENE capturado porque es DATO para expectAbort (patrón de
  // aborto de la migración); jamás se imprime: el diagnóstico es cerrado.
  return execFileSync("aws", ["amplifygen3", "local", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function realDeps() {
  return {
    tempRoot: TEMP_ROOT,
    migrationsDir: join(ROOT, "migrations"),
    generateNonce,
    exists: (p) => existsSync(p),
    mkdir: (p) => mkdirSync(p, { recursive: true }),
    writeFile: (p, c, o) => writeFileSync(p, c, o),
    copyFile: (s, d) => copyFileSync(s, d),
    backendConfigJson,
    spawnStack(stackDir) {
      return spawnStackDetached(stackDir, "aws", [
        "amplifygen3",
        "local",
        "run",
        "--skip-migrations",
      ]);
    },
    waitHealthy(stackDir, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const s = JSON.parse(awsLocal(["status"], stackDir));
          if (s?.data?.local === "running" && s?.data?.services?.gateway === "healthy") {
            return { endpoint: s?.data?.endpoint ?? "", project: s?.data?.project ?? "" };
          }
        } catch {
          /* still booting */
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
      }
      return null;
    },
    inspect: buildInspectDeps(),
    migrationApply: (stackDir) => awsLocal(["migration", "apply"], stackDir),
    dbQuery: (stackDir, sql) => awsLocal(["db", "query", sql], stackDir),
    destroy: (stackDir) => awsLocal(["destroy", "--yes"], stackDir),
    removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------
// Puntos de entrada testeables (deps inyectado)
// ---------------------------------------------------------------------------

/**
 * Cleanup: re-verifica la identidad EN VIVO (`dirs.expected`) y solo entonces
 * destruye el stack y borra el directorio. Sin identidad probada NO destruye
 * (conserva la evidencia de recuperación). Si `destroy` falla, NO borra.
 *
 * @param {{ stackDir: string, workDir: string, expected: object }} dirs
 * @returns {{ ok: boolean, removed: boolean, problems: string[] }}
 */
export function runUpgradeCleanup(deps, dirs, log) {
  // Limpiar SOLO con identidad probada EN VIVO justo antes de destruir
  // (defensa ante un stack sustituido durante los escenarios). Sin
  // identidad: NUNCA destruir; se conserva la evidencia de recuperación.
  const check = performStackCheck(deps.inspect, dirs.expected);
  if (!check.decision.proceed) {
    log.fail(
      `identidad no verificada antes de limpiar (${check.decision.problems.join(",")}); no se destruye. ` +
        `Evidencia de recuperación: ${dirs.workDir} (destruir solo tras verificar identidad).`,
    );
    return { ok: false, removed: false, problems: ["pre_cleanup_identity", ...check.decision.problems] };
  }
  try {
    deps.destroy(dirs.stackDir);
  } catch (e) {
    log.fail(`${sanitizedDiagnostic("destroy", e)}; se retiene la evidencia en ${dirs.workDir}`);
    return { ok: false, removed: false, problems: ["destroy_fallo"] };
  }
  deps.removeDir(dirs.workDir);
  log.info("identidad re-verificada; stack destruido y directorio limpiado.");
  return { ok: true, removed: true, problems: [] };
}

/**
 * Flujo de upgrade: prepara stack desechable, verifica identidad COMPLETA
 * (performStackCheck), y solo si procede aplica SQL/escenarios y limpia.
 * Ante identidad ausente/ajena devuelve sin mutar ni limpiar.
 */
export function runUpgradeTest(deps, log) {
  const nonce = deps.generateNonce();
  const workDir = join(deps.tempRoot, `migration-upgrade-${nonce}`);
  const stackDir = join(workDir, "stack");

  if (deps.exists(workDir)) {
    log.fail("directorio temporal colisionado");
    return { ok: false, verified: false, problems: ["dir_collision"], workDir, stackDir };
  }
  deps.mkdir(stackDir);
  deps.mkdir(join(stackDir, "migrations"));
  // Ancla de identidad EXCLUSIVO (0600) ANTES del arranque, idéntico a
  // `prepareRunDirReal` de db-harness: sin `.nonce`, `readNonce` devuelve ""
  // y `performStackCheck` falla cerrado por nonce_mismatch, dejando un stack
  // arrancado cuya identidad jamás puede acreditarse (defecto real detectado
  // por devops en la ejecución oficial).
  deps.writeFile(join(stackDir, ".nonce"), nonce + "\n", { mode: 0o600 });
  deps.writeFile(join(stackDir, "amplify.jsonc"), deps.backendConfigJson(nonce));
  deps.copyFile(join(deps.migrationsDir, "20261214140000_schema.sql"), join(stackDir, "migrations", "20261214140000_schema.sql"));
  deps.copyFile(join(deps.migrationsDir, "20261214140001_rls.sql"), join(stackDir, "migrations", "20261214140001_rls.sql"));
  deps.copyFile(join(deps.migrationsDir, "20261214140002_draft_evidence.sql"), join(workDir, "migration3.sql"));

  log.info("arrancando stack desechable (proyecto único)…");
  deps.spawnStack(stackDir);

  const status = deps.waitHealthy(stackDir, 120_000);
  if (!status) {
    log.fail(
      "el stack no alcanzó estado healthy a tiempo; sin identidad probada NO se destruye. " +
        `Evidencia de recuperación: ${workDir} (nonce ${nonce}); destruir solo tras verificar identidad.`,
    );
    return { ok: false, verified: false, problems: ["not_healthy"], workDir, stackDir };
  }
  const endpoint = status.endpoint ?? "";
  const project = status.project ?? "";

  // Identidad COMPLETA vía performStackCheck (compartido con db-harness).
  const expected = {
    runDir: stackDir,
    stackRoot: workDir,
    nonce,
    projectPrefix: stackProjectPrefix(nonce),
    containerPrefix: stackContainerPrefix(nonce),
    volumeAnchor: nonce,
    endpoint,
    project,
  };
  const { decision } = performStackCheck(deps.inspect, expected);
  if (!decision.proceed) {
    log.fail(
      `identidad no verificada (${decision.problems.join(",")}); no se muta ni se limpia. ` +
        `Evidencia de recuperación: ${workDir} (nonce ${nonce}); destruir solo tras verificar identidad.`,
    );
    return { ok: false, verified: false, problems: decision.problems, workDir, stackDir };
  }
  log.info("identidad verificada (checkout/nonce/proyecto/contenedor/volumen/endpoint).");

  // Mutaciones solo tras verificar.
  let scenarioOk = true;
  try {
    deps.migrationApply(stackDir); // migraciones 1-2
    insertBaseFixtures(deps, stackDir);
    deps.copyFile(join(workDir, "migration3.sql"), join(stackDir, "migrations", "20261214140002_draft_evidence.sql"));
    runScenarios(deps, stackDir, log);
  } catch (e) {
    scenarioOk = false;
    log.fail(sanitizedDiagnostic("escenario", e));
  }

  const cleanup = runUpgradeCleanup(deps, { stackDir, workDir, expected }, log);
  return {
    ok: scenarioOk && cleanup.ok,
    verified: true,
    problems: [...(scenarioOk ? [] : ["escenario_fallo"]), ...cleanup.problems],
    workDir,
    stackDir,
  };
}

// ---------------------------------------------------------------------------
// Fixtures y escenarios
// ---------------------------------------------------------------------------

function insertBaseFixtures(deps, stackDir) {
  const q = (sql) => deps.dbQuery(stackDir, sql);
  q(`INSERT INTO organization (id, name) VALUES ('${F.org}','Upgrade Org (desechable)')`);
  q(`INSERT INTO campaign (id, organization_id, name, sector, market, query, max_results) VALUES ('${F.camp}','${F.org}','c','s','m','q',10)`);
  q(`INSERT INTO prospect (id, organization_id, campaign_id, normalized_domain, name) VALUES ('${F.pros1}','${F.org}','${F.camp}','upgrade-a.example','A (desechable)')`);
  q(`INSERT INTO prospect (id, organization_id, campaign_id, normalized_domain, name) VALUES ('${F.pros2}','${F.org}','${F.camp}','upgrade-b.example','B (desechable)')`);
  q(`INSERT INTO evidence (id, organization_id, prospect_id, source_url, observed_at, signal_kind) VALUES ('${F.evid1}','${F.org}','${F.pros1}','https://example.test/a',now(),'fact')`);
  q(`INSERT INTO evidence (id, organization_id, prospect_id, source_url, observed_at, signal_kind) VALUES ('${F.evid2}','${F.org}','${F.pros2}','https://example.test/b',now(),'fact')`);
}

/** Extrae el primer valor escalar de la salida JSON de `local db query`. */
function dbScalar(deps, stackDir, sql) {
  const out = String(deps.dbQuery(stackDir, sql) ?? "").trim();
  try {
    const d = JSON.parse(out);
    if (Array.isArray(d) && d.length > 0) return String(Object.values(d[0])[0]);
    if (d && typeof d === "object") {
      const vals = Object.values(d);
      return vals.length ? String(vals[0]) : "";
    }
  } catch {
    /* no JSON */
  }
  return out;
}

/**
 * Comprueba que `migration apply` ABORTA con el mensaje de conciliación
 * esperado. El stderr del hijo se usa SOLO para verificar el patrón; nunca
 * se imprime: el diagnóstico es controlado (código numérico + literal).
 */
export function expectAbort(deps, stackDir) {
  let threw = false;
  let status = null;
  try {
    deps.migrationApply(stackDir);
  } catch (e) {
    threw = true;
    status = typeof e?.status === "number" ? e.status : null;
    const raw = String(e?.stderr ?? e?.message ?? e ?? "");
    if (!/do not reconcile/i.test(raw)) {
      throw controlledError(`aborto con causa no esperada (código=${status ?? "n/d"})`);
    }
  }
  if (!threw) throw controlledError("la migración 3 no abortó (se esperaba aborto)");
}

function assert(cond, msg) {
  if (!cond) throw controlledError(`FALLO: ${msg}`);
}

function runScenarios(deps, stackDir, log) {
  const q = (sql) => deps.dbQuery(stackDir, sql);
  const colCount = () =>
    dbScalar(deps, stackDir, "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='draft' AND column_name='evidence_ids'");

  // 1. HUÉRFANO
  log.info("escenario HUÉRFANO…");
  q(`INSERT INTO draft (id, organization_id, prospect_id, body, evidence_ids) VALUES ('${F.draftBad}','${F.org}','${F.pros1}','orphan', ARRAY['${F.evid1}','${F.orphan}']::uuid[])`);
  expectAbort(deps, stackDir);
  assert(colCount() === "1", "columna evidence_ids eliminada (pérdida)");
  assert(dbScalar(deps, stackDir, `SELECT count(*) FROM draft WHERE id='${F.draftBad}'`) === "1", "borrador huérfano desapareció");
  assert(dbScalar(deps, stackDir, `SELECT evidence_ids::text FROM draft WHERE id='${F.draftBad}'`).includes(F.evid1), "perdió el vínculo válido");
  assert(dbScalar(deps, stackDir, `SELECT evidence_ids::text FROM draft WHERE id='${F.draftBad}'`).includes(F.orphan), "perdió el huérfano");
  q(`DELETE FROM draft WHERE id='${F.draftBad}'`);
  log.info("huérfano: aborta y conserva.");

  // 2. DUPLICADO
  log.info("escenario DUPLICADO…");
  q(`INSERT INTO draft (id, organization_id, prospect_id, body, evidence_ids) VALUES ('${F.draftBad}','${F.org}','${F.pros1}','dup', ARRAY['${F.evid1}','${F.evid1}']::uuid[])`);
  expectAbort(deps, stackDir);
  assert(colCount() === "1", "columna evidence_ids eliminada (pérdida)");
  const dup = dbScalar(deps, stackDir, `SELECT evidence_ids::text FROM draft WHERE id='${F.draftBad}'`);
  assert((dup.match(new RegExp(F.evid1, "g")) ?? []).length === 2, "el duplicado no se conservó");
  q(`DELETE FROM draft WHERE id='${F.draftBad}'`);
  log.info("duplicado: aborta y conserva.");

  // 3. CRUZADO (evidencia de otro prospecto)
  log.info("escenario CRUZADO…");
  q(`INSERT INTO draft (id, organization_id, prospect_id, body, evidence_ids) VALUES ('${F.draftBad}','${F.org}','${F.pros1}','cross', ARRAY['${F.evid2}']::uuid[])`);
  expectAbort(deps, stackDir);
  assert(colCount() === "1", "columna evidence_ids eliminada (pérdida)");
  assert(dbScalar(deps, stackDir, `SELECT evidence_ids::text FROM draft WHERE id='${F.draftBad}'`).includes(F.evid2), "perdió el vínculo cruzado");
  q(`DELETE FROM draft WHERE id='${F.draftBad}'`);
  log.info("cruzado: aborta y conserva.");

  // 4. VÁLIDO
  log.info("escenario VÁLIDO…");
  q(`INSERT INTO draft (id, organization_id, prospect_id, body, evidence_ids) VALUES ('${F.draftGood}','${F.org}','${F.pros1}','good', ARRAY['${F.evid1}']::uuid[])`);
  deps.migrationApply(stackDir); // completa (no aborta)
  assert(colCount() === "0", "la columna legacy no se eliminó");
  assert(dbScalar(deps, stackDir, `SELECT count(*) FROM draft_evidence WHERE draft_id='${F.draftGood}' AND evidence_id='${F.evid1}'`) === "1", "no se rellenó el vínculo válido");
  log.info("válido: completa, rellena y retira la columna legacy.");
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  let res;
  try {
    res = runUpgradeTest(realDeps(), LOG);
  } catch (e) {
    LOG.fail(sanitizedDiagnostic("upgrade_test", e));
    process.exit(1);
  }
  if (res.ok) {
    LOG.info("PASS: upgrade con huérfano/duplicado/cruzado (aborta y conserva) y válido (completa) verificados.");
  } else {
    process.exit(1);
  }
}
