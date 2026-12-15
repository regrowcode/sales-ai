/**
 * Núcleo del ensayo de copia auténtica + restore (REG-48, criterio 2b).
 * Sin efectos secundarios: toda la I/O se inyecta en `deps`.
 *
 * Transporte REAL: exportación en UNA sesión psql con transacción
 * `REPEATABLE READ` (snapshot común validado) y `COPY (SELECT columnas
 * explícitas …) TO <fichero por tabla> WITH (FORMAT csv)` — backup lógico
 * filtrado, sin auth ni seed — y `COPY … FROM stdin WITH (FORMAT csv)` en
 * restauración transaccional atómica (BEGIN/COMMIT) ordenada por FK. Falla
 * cerrado antes de mutar; re-valida identidad estricta antes de restore y
 * teardown; ante `destroy` fallido no borra checkout ni reporta éxito; el
 * dump sensible se borra siempre, incluso en fallo.
 */

import { performStackCheck, stackContainerPrefix, stackProjectPrefix } from "./harness-core.mjs";

/**
 * Allowlist de tablas de APLICACIÓN con columnas EXPLÍCITAS y filtro al
 * marcador (no-seed), en ORDEN de FK (organización → campaña → prospecto →
 * evidencia → borrador → vínculos). Sin auth; `draft` no incluye la columna
 * legacy `evidence_ids` (ya retirada por la migración 3).
 */
export const RESTORE_TABLES = [
  { table: "organization", columns: ["id", "name", "created_at", "updated_at"], filter: (m) => `id = '${m.org}'` },
  { table: "campaign", columns: ["id", "organization_id", "name", "sector", "market", "query", "max_results", "enabled", "created_at", "updated_at"], filter: (m) => `organization_id = '${m.org}'` },
  { table: "prospect", columns: ["id", "organization_id", "campaign_id", "normalized_domain", "name", "website", "score", "score_reasons", "status", "created_at", "updated_at"], filter: (m) => `organization_id = '${m.org}'` },
  { table: "evidence", columns: ["id", "organization_id", "prospect_id", "source_url", "observed_at", "excerpt", "signal_kind", "confidence", "created_at"], filter: (m) => `organization_id = '${m.org}'` },
  { table: "draft", columns: ["id", "organization_id", "prospect_id", "body", "status", "created_at", "updated_at"], filter: (m) => `organization_id = '${m.org}'` },
  { table: "draft_evidence", columns: ["organization_id", "draft_id", "evidence_id", "prospect_id", "created_at"], filter: (m) => `organization_id = '${m.org}'` },
];

/** `expected` para `performStackCheck` a partir de la identidad de una instancia. */
export function buildRestoreExpected(instance) {
  return {
    runDir: instance.runDir,
    stackRoot: instance.stackRoot,
    nonce: instance.nonce,
    projectPrefix: stackProjectPrefix(instance.nonce),
    containerPrefix: stackContainerPrefix(instance.nonce),
    volumeAnchor: instance.nonce,
    endpoint: instance.endpoint,
    project: instance.project,
  };
}

/** El origen y el destino deben ser instancias DISTINTAS. */
export function assertDistinctIdentities(source, dest) {
  const problems = [];
  if (!source?.nonce || source.nonce === dest?.nonce) problems.push("same_nonce");
  if (!source?.project || source.project === dest?.project) problems.push("same_project");
  if (!source?.endpoint || source.endpoint === dest?.endpoint) problems.push("same_endpoint");
  return { ok: problems.length === 0, problems };
}

/**
 * El nonce del ESTADO debe coincidir EXACTAMENTE con el del SELECTOR
 * (`REG48_STACK_NONCE`). Ante discordancia (o ausencia) se devuelve fallo
 * cerrado: NUNCA se adopta el nonce del estado y el llamante debe abortar
 * con CERO mutaciones (nada se provisiona, exporta, restaura ni destruye).
 */
export function assertSelectorNonce(selectorNonce, state) {
  if (
    typeof selectorNonce !== "string" ||
    typeof state?.nonce !== "string" ||
    selectorNonce !== state.nonce
  ) {
    return { ok: false, problems: ["nonce_selector_mismatch"] };
  }
  return { ok: true, problems: [] };
}

/**
 * Exportación filtrada (psql `\copy`): `\copy (SELECT cols …) TO STDOUT WITH
 * (FORMAT csv)`. Sin `pg_dump --where` (opción inexistente). `target` permite
 * escribir cada tabla a un FICHERO distinto del contenedor (una salida por
 * tabla, sin stdout mezclado) dentro de UNA sesión con snapshot común.
 */
export function buildCopyExport(table, columns, where, target = "STDOUT") {
  return `\\copy (SELECT ${columns.join(", ")} FROM public.${table} WHERE ${where}) TO ${target} WITH (FORMAT csv)`;
}

/**
 * Script de UNA sesión psql con SNAPSHOT COMÚN: todas las tablas se exportan
 * dentro de la MISMA transacción `REPEATABLE READ` (el snapshot se fija en la
 * primera lectura; estrategia validada con PASS causal en el stack propio) y
 * cada `\copy` escribe a un FICHERO distinto del contenedor. Sin sesiones por
 * tabla: sin lecturas aisladas ni salidas mezcladas; fallo cerrado con
 * `ON_ERROR_STOP` (rollback de la sesión, sin dump parcial).
 */
export function buildSnapshotExportScript(entries) {
  const lines = [
    "\\set ON_ERROR_STOP on",
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ;",
  ];
  for (const e of entries ?? []) {
    lines.push(buildCopyExport(e.table, e.columns, e.where, e.target));
  }
  lines.push("COMMIT;");
  return lines.join("\n") + "\n";
}

/** Línea de importación del dump: `COPY public.t (cols) FROM stdin WITH (FORMAT csv);`. */
export function buildCopyImport(table, columns) {
  return `COPY public.${table} (${columns.join(", ")}) FROM stdin WITH (FORMAT csv);`;
}

/**
 * Ensambla el script de dump (restauración transaccional, orden FK):
 *   BEGIN; COPY … FROM stdin; <csv> \. … COMMIT;
 */
export function assembleDumpScript(entries) {
  const lines = ["BEGIN;"];
  for (const e of entries) {
    lines.push(buildCopyImport(e.table, e.columns));
    lines.push(e.csv.replace(/\n$/, "")); // datos CSV (una fila por línea)
    lines.push("\\.");
  }
  lines.push("COMMIT;");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// CSV (formato COPY csv de PostgreSQL) — fidelidad de transporte
// ---------------------------------------------------------------------------

/** Codifica un campo CSV (NULL → campo vacío sin comillas; "" → `""`). */
export function encodeCsvField(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (s === "" || /[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Decodifica un campo CSV (inverso de encodeCsvField). */
export function decodeCsvField(raw) {
  if (raw === "") return null;
  if (!raw.startsWith('"')) return raw;
  let out = "";
  for (let i = 1; i < raw.length - 1; i++) {
    if (raw[i] === '"' && raw[i + 1] === '"') {
      out += '"';
      i++;
    } else {
      out += raw[i];
    }
  }
  return out;
}

/** Codifica una fila CSV (unión de campos por coma). */
export function encodeCsvRow(values) {
  return values.map(encodeCsvField).join(",");
}

/**
 * Flujo completo del ensayo. Fallo cerrado antes de mutar.
 *
 * @param {object} deps
 *   - inspect, source,
 *   - provisionDest(), prepareDestSchema(dest),
 *   - insertNonSeedFixture(source) -> marker,
 *   - dumpSource(source, marker) -> dumpFile (privado, exclusivo),
 *   - restoreDest(dest, dumpFile) (lanza),
 *   - verifyRestored(dest, marker) -> { ok, problems },
 *   - destroyDest(dest) (lanza), removeDestDir(dir), removeDump(dumpFile)
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function runRestoreTrial(deps, log) {
  const fail = (problems) => {
    const list = Array.isArray(problems) ? problems : [problems];
    log.fail(list.join(","));
    return { ok: false, problems: list };
  };

  // 1. Origen verificado.
  const srcCheck = performStackCheck(deps.inspect, buildRestoreExpected(deps.source));
  if (!srcCheck.decision.proceed) {
    return fail(["source_identity", ...srcCheck.decision.problems]);
  }

  // 2. Destino desechable.
  const dest = deps.provisionDest();

  // 3. Destino verificado Y distinto del origen.
  const dstCheck = performStackCheck(deps.inspect, buildRestoreExpected(dest));
  if (!dstCheck.decision.proceed) {
    return fail(["dest_identity", ...dstCheck.decision.problems]);
  }
  const distinct = assertDistinctIdentities(deps.source, dest);
  if (!distinct.ok) {
    return fail(distinct.problems);
  }

  // 4. Esquema compatible en destino (migraciones, sin seed).
  try {
    deps.prepareDestSchema(dest);
  } catch {
    return fail(["dest_schema_fallo"]);
  }

  // 5. Marcador no-seed en el origen (sintético).
  const marker = deps.insertNonSeedFixture(deps.source);

  // 6. Dump privado y exclusivo (solo datos sintéticos de aplicación).
  let dumpFile;
  try {
    dumpFile = deps.dumpSource(deps.source, marker);
  } catch {
    return fail(["dump_fallo"]);
  }

  try {
    // 7. Re-validar identidad ESTRICTA justo antes del restore.
    const preRestore = performStackCheck(deps.inspect, buildRestoreExpected(dest));
    if (!preRestore.decision.proceed) {
      return fail(["pre_restore_identity", ...preRestore.decision.problems]);
    }

    // 8. Restore (sin falso positivo).
    try {
      deps.restoreDest(dest, dumpFile);
    } catch {
      return fail(["restore_fallo"]);
    }

    // 9. Verificación post-restore (sintética; sin datos/secretos).
    const verified = deps.verifyRestored(dest, marker);
    if (!verified.ok) {
      return fail(verified.problems);
    }

    // 10. Re-validar identidad ESTRICTA justo antes del teardown.
    const preTeardown = performStackCheck(deps.inspect, buildRestoreExpected(dest));
    if (!preTeardown.decision.proceed) {
      return fail(["pre_teardown_identity", ...preTeardown.decision.problems]);
    }

    // 11. destroy (lanza si falla) y SOLO entonces borrar checkout.
    try {
      deps.destroyDest(dest);
    } catch {
      return fail(["destroy_fallo"]); // no se borra checkout ni se reporta éxito
    }
    deps.removeDestDir(dest.runDir);

    log.info("restore verificado: datos no-seed y vínculos exactos preservados.");
    return { ok: true, problems: [] };
  } finally {
    // Borrar el dump sensible SIEMPRE, incluso en fallo.
    try {
      deps.removeDump(dumpFile);
    } catch {
      /* no-op */
    }
  }
}
