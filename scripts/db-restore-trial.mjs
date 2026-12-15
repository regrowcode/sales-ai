#!/usr/bin/env node
/**
 * REG-48 · Ensayo de copia auténtica + restore en OTRA instancia desechable.
 *
 * Vuelca SOLO los datos sintéticos de aplicación (allowlist, data-only, sin
 * auth ni seed) y los restaura en un destino con esquema compatible. La
 * EXPORTACIÓN usa UNA sesión psql con transacción REPEATABLE READ (snapshot
 * común, validado con PASS causal) y un `\copy` por tabla a ficheros
 * temporales EXCLUSIVOS del contenedor propio, leídos tras COMMIT y borrados
 * SIEMPRE (éxito o fallo). El destino escribe su ancla `.nonce` (0600) ANTES
 * del arranque: sin ella su identidad jamás se acredita (defecto real). Falla
 * cerrado antes de mutar; el destino se crea con nonce propio (nunca
 * sobrescribe stacks ni credenciales) y su endpoint sale de su propio
 * `local status` (sin URL arbitraria por entorno). El dump es privado y
 * EXCLUSIVO (0600, no sigue symlink) y se borra siempre, incluso en fallo;
 * la salida es sintética (sin datos/secretos ni errores crudos).
 * Diagnósticos saneados: nunca argumentos, e.message, stdout/stderr ni logs
 * crudos de hijos; solo operación fija, código numérico y categoría cerrada.
 *
 * Uso:
 *   export REG48_STACK_NONCE=<nonce de db:setup>
 *   node scripts/db-restore-trial.mjs
 */

import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateNonce, stackProjectPrefix, validateNonce } from "./lib/harness-core.mjs";
import { buildInspectDeps } from "./lib/stack-inspect.mjs";
import { RESTORE_TABLES, assembleDumpScript, buildSnapshotExportScript, runRestoreTrial, assertSelectorNonce } from "./lib/restore-trial.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const SECRETS_DIR = join(ROOT, ".secrets");
const DEST_ROOT = "/tmp/opencode";

const LOG = {
  info: (m) => console.log(`[restore] ${m}`),
  fail: (m) => console.error(`[restore] ERROR: ${m}`),
};

// ---------------------------------------------------------------------------
// Diagnósticos saneados (criterio 3)
// ---------------------------------------------------------------------------

/** Error controlado propio: literal del harness, sin contenido externo. */
function controlledError(literal) {
  const e = new Error(literal);
  e.controlled = literal;
  return e;
}

/**
 * Diagnóstico de error SANEADO: allowlist de operación + código de salida
 * numérico + categoría cerrada. Nunca expone argumentos, e.message,
 * stdout/stderr ni logs crudos de hijos. (Exportado para su prueba.)
 */
export function sanitizedDiagnostic(op, e) {
  if (typeof e?.controlled === "string") {
    return `operación=${op} detalle_controlado=${e.controlled}`;
  }
  const status = typeof e?.status === "number" ? e.status : null;
  const category =
    status !== null ? "hijo_salida" : e?.code === "ENOENT" ? "ejecutable_ausente" : "desconocido";
  return `operación=${op} código=${status ?? "n/d"} categoría=${category}`;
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

// Marcador NO-seed (IDs propios; sin colisión con seed.sql ni con otros tests).
const MARKER = {
  org: "f0f0f0f0-0000-4000-8000-000000000001",
  campaign: "f0f0f0f0-0000-4000-8000-000000000003",
  prospect: "f0f0f0f0-0000-4000-8000-000000000002",
  evidence: "f0f0f0f0-0000-4000-8000-000000000004",
  draft: "f0f0f0f0-0000-4000-8000-000000000005",
};

function loadSource() {
  const nonce = validateNonce(process.env.REG48_STACK_NONCE);
  if (!nonce) {
    LOG.fail("REG48_STACK_NONCE ausente o inválido. Captura el nonce de `pnpm db:setup`.");
    process.exit(1);
  }
  const stateFile = join(SECRETS_DIR, `stack-${nonce}.json`);
  let state;
  try {
    state = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    LOG.fail(`no se encontró .secrets/stack-${nonce}.json. Ejecuta: pnpm db:setup`);
    process.exit(1);
  }
  // El nonce del estado debe ser EXACTAMENTE el del selector: nunca se adopta
  // el del estado. Discordancia → fallo cerrado con CERO mutaciones (nada se
  // provisiona, exporta, restaura ni destruye).
  const selectorGuard = assertSelectorNonce(nonce, state);
  if (!selectorGuard.ok) {
    LOG.fail("el nonce del estado no coincide con REG48_STACK_NONCE; nada se provisiona ni muta.");
    process.exit(1);
  }
  return {
    nonce, // exactamente el del selector, ya cotejado con el estado
    project: state.project ?? "",
    endpoint: state.endpoint ?? "",
    runDir: state.runDir ?? "",
    stackRoot: join(ROOT, ".test-stack"),
  };
}

// ---------------------------------------------------------------------------
// deps reales (no ejecutados en este bloque; validados en los gates)
// ---------------------------------------------------------------------------

function awsLocal(args, cwd) {
  // stdout es DATO (JSON de estado, filas de query, procesadas en privado);
  // stderr no se usa en absoluto → se descarta en origen.
  return execFileSync("aws", ["amplifygen3", "local", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function srcDbQuery(source, sql) {
  return awsLocal(["db", "query", sql], source.runDir);
}

function buildRestoreDeps(source) {
  return {
    inspect: buildInspectDeps(),
    source,
    provisionDest() {
      const nonce = generateNonce();
      const runDir = join(DEST_ROOT, `pg-restore-${nonce}`);
      mkdirSync(join(runDir, "migrations"), { recursive: true });
      // Ancla de identidad EXCLUSIVO (0600) ANTES del arranque, idéntico a
      // `prepareRunDirReal` de db-harness: sin `.nonce`, readNonce(destino)
      // devuelve "" y la identidad del destino falla cerrado por
      // nonce_mismatch aunque el stack arranque sano (defecto .nonce).
      writeFileSync(join(runDir, ".nonce"), nonce + "\n", { mode: 0o600 });
      writeFileSync(
        join(runDir, "amplify.jsonc"),
        JSON.stringify(
          {
            name: stackProjectPrefix(nonce),
            backend: {
              auth: { appName: "Restore Trial", emailAndPassword: { enabled: true, requireEmailVerification: false, disableSignUp: true } },
            },
          },
          null,
          2,
        ),
      );
      spawnStackDetached(runDir, "aws", [
        "amplifygen3",
        "local",
        "run",
        "--skip-migrations",
      ]);

      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        try {
          const s = JSON.parse(awsLocal(["status"], runDir));
          if (s?.data?.local === "running" && s?.data?.services?.gateway === "healthy") {
            return {
              nonce,
              project: s?.data?.project ?? "",
              endpoint: s?.data?.endpoint ?? "",
              runDir,
              stackRoot: DEST_ROOT,
            };
          }
        } catch {
          /* still booting */
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
      }
      throw controlledError("el destino no alcanzó estado healthy a tiempo");
    },
    prepareDestSchema(dest) {
      // Esquema compatible en destino: migraciones (sin seed, sin auth).
      const srcMigrations = join(ROOT, "migrations");
      for (const f of readdirSync(srcMigrations).sort()) {
        if (f.endsWith(".sql")) copyFileSync(join(srcMigrations, f), join(dest.runDir, "migrations", f));
      }
      awsLocal(["migration", "apply"], dest.runDir);
    },
    insertNonSeedFixture(src) {
      const q = (sql) => srcDbQuery(src, sql);
      q(`INSERT INTO organization (id, name) VALUES ('${MARKER.org}','Restore Trial Org (desechable)')`);
      q(`INSERT INTO campaign (id, organization_id, name, sector, market, query, max_results) VALUES ('${MARKER.campaign}','${MARKER.org}','c','s','m','q',10)`);
      q(`INSERT INTO prospect (id, organization_id, campaign_id, normalized_domain, name) VALUES ('${MARKER.prospect}','${MARKER.org}','${MARKER.campaign}','restore-trial.example','Restore (desechable)')`);
      q(`INSERT INTO evidence (id, organization_id, prospect_id, source_url, observed_at, signal_kind) VALUES ('${MARKER.evidence}','${MARKER.org}','${MARKER.prospect}','https://example.test/restore',now(),'fact')`);
      q(`INSERT INTO draft (id, organization_id, prospect_id, body, status) VALUES ('${MARKER.draft}','${MARKER.org}','${MARKER.prospect}','marcador sintético','pending_review')`);
      q(`INSERT INTO draft_evidence (organization_id, draft_id, evidence_id, prospect_id) VALUES ('${MARKER.org}','${MARKER.draft}','${MARKER.evidence}','${MARKER.prospect}')`);
      return MARKER;
    },
    dumpSource(src, marker) {
      const dumpFile = join(SECRETS_DIR, `restore-dump-${src.nonce}.sql`);
      // Exclusivo + privado: "wx" (O_EXCL) falla si existe (incluido symlink),
      // por lo que nunca se sobrescribe ni se sigue un symlink.
      const fd = openSync(dumpFile, "wx", 0o600);
      // Temporales EXCLUSIVOS de este origen dentro del contenedor propio:
      // una salida por tabla (nunca stdout mezclado). Se borran SIEMPRE.
      const container = `amplify_${src.project}`;
      const tmpPath = (table) => `/tmp/reg48-restore-${src.nonce}-${table}.csv`;
      const tmpPaths = RESTORE_TABLES.map((t) => tmpPath(t.table));
      try {
        // UNA sola sesión psql con SNAPSHOT COMÚN: todas las tablas se leen
        // dentro de la MISMA transacción REPEATABLE READ (PASS causal previo
        // de devops). stdin es DATO (el script); stdout/stderr del hijo no se
        // usan → se descartan en origen (sin salida cruda a consola ni logs).
        const script = buildSnapshotExportScript(
          RESTORE_TABLES.map(({ table, columns, filter }) => ({
            table,
            columns,
            where: filter(marker),
            target: `'${tmpPath(table)}'`,
          })),
        );
        execFileSync(
          "docker",
          ["exec", "-i", container, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify"],
          { input: script, stdio: ["pipe", "ignore", "ignore"] },
        );
        const entries = [];
        for (const { table, columns } of RESTORE_TABLES) {
          // stdout es DATO (CSV del dump, procesado en privado); stderr no
          // se usa → se descarta en origen.
          const csv = execFileSync("docker", ["exec", container, "cat", tmpPath(table)], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          });
          entries.push({ table, columns, csv });
        }
        writeSync(fd, assembleDumpScript(entries));
      } catch (e) {
        closeSync(fd);
        rmSync(dumpFile, { force: true }); // borrar dump parcial en fallo
        throw e;
      } finally {
        // Temporales del contenedor: borrado best-effort SIEMPRE (éxito o
        // fallo), sin enmascarar el error original. `rm -f` ignora ausentes.
        try {
          execFileSync("docker", ["exec", container, "rm", "-f", ...tmpPaths], {
            stdio: ["ignore", "ignore", "ignore"],
          });
        } catch {
          /* best-effort */
        }
      }
      closeSync(fd);
      return dumpFile;
    },
    restoreDest(dest, dumpFile) {
      const sql = readFileSync(dumpFile, "utf8");
      // stdin es DATO (el script de restauración); stdout/stderr no se usan
      // → se descartan en origen.
      execFileSync(
        "docker",
        ["exec", "-i", `amplify_${dest.project}`, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "amplify_admin", "-d", "amplify"],
        { input: sql, stdio: ["pipe", "ignore", "ignore"] },
      );
    },
    verifyRestored(dest) {
      const problems = [];
      const q = (sql) =>
        execFileSync(
          "docker",
          ["exec", `amplify_${dest.project}`, "psql", "-tAc", sql, "-U", "amplify_admin", "-d", "amplify"],
          // stdout es DATO (conteos, comparados en privado); stderr no se usa.
          { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        ).trim();
      const checks = [
        // Datos y vínculos NO seed demostrados por IDENTIDAD exacta del
        // marcador (las 6 tablas de la allowlist, en el destino restaurado).
        ["org", `SELECT count(*) FROM organization WHERE id='${MARKER.org}'`, "1"],
        ["campaign", `SELECT count(*) FROM campaign WHERE id='${MARKER.campaign}'`, "1"],
        ["prospect", `SELECT count(*) FROM prospect WHERE id='${MARKER.prospect}'`, "1"],
        ["draft", `SELECT count(*) FROM draft WHERE id='${MARKER.draft}'`, "1"],
        ["evidence", `SELECT count(*) FROM evidence WHERE id='${MARKER.evidence}'`, "1"],
        ["link", `SELECT count(*) FROM draft_evidence WHERE draft_id='${MARKER.draft}' AND evidence_id='${MARKER.evidence}'`, "1"],
      ];
      for (const [label, sql, want] of checks) {
        const got = String(q(sql) ?? "").trim();
        if (got !== want) problems.push(`${label}_missing (${got}≠${want})`);
      }
      return { ok: problems.length === 0, problems };
    },
    destroyDest(dest) {
      // destroy (lanza si falla); el checkout NO se borra aquí (removeDestDir).
      awsLocal(["destroy", "--yes"], dest.runDir);
    },
    removeDestDir(dir) {
      rmSync(dir, { recursive: true, force: true });
    },
    removeDump(dumpFile) {
      if (existsSync(dumpFile)) rmSync(dumpFile, { force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const source = loadSource();
  let res;
  try {
    res = runRestoreTrial(buildRestoreDeps(source), LOG);
  } catch (e) {
    LOG.fail(sanitizedDiagnostic("restore_trial", e));
    process.exit(1);
  }
  if (res.ok) {
    LOG.info("PASS: copia auténtica + restore verificada (datos no-seed y vínculos exactos).");
  } else {
    process.exit(1);
  }
}
