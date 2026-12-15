#!/usr/bin/env node
/**
 * Harness propietario del stack de pruebas (REG-48).
 *
 * Inicia un stack LOCAL y DESECHABLE PROPIO en un directorio aislado
 * (`.test-stack/run-<nonce>`) con identidad verificable: proyecto (nombre +
 * hash del checkout), contenedor/volumen, endpoint loopback real y nonce de
 * ejecución. FALLA CERRADO ANTES de migrar, rotar credenciales, escribir
 * estado o limpiar si la identidad detectada no coincide con la esperada.
 *
 * Estado y secretos EXCLUSIVOS por ejecución: `.secrets/stack-<nonce>.json` y
 * `.secrets/test-users-<nonce>.json`. Nunca se sobrescriben punteros ni
 * credenciales de un stack previo (cada run usa su propio nonce). La rotación
 * escribe un STAGING privado 0600, verifica el login de las 5 cuentas y solo
 * entonces publica ATÓMICAMENTE (rename); en fallo se elimina el staging sin
 * publicar credenciales mixtas. El estado también se publica atómicamente.
 *
 * Diagnósticos saneados (criterio 3): nunca se imprimen argumentos,
 * e.message, stdout/stderr ni logs crudos de hijos, tampoco en éxito; solo
 * operación fija, código de salida numérico y categoría cerrada. Los
 * secretos jamás se escriben en logs (no hay filtrado posterior).
 *
 * No opera sobre un stack preexistente/compartido ni permite override por env
 * (AMPLIFY_BACKEND_URL/AMPLIFY_BACKEND_PUBLISHABLE_KEY se ignoran).
 *
 * Uso:
 *   node scripts/db-harness.mjs setup       # crea/arranca stack + prepara datos
 *   node scripts/db-harness.mjs teardown    # destruye los stacks propios
 *
 * Los puntos de entrada (`runSetup`/`runRotation`/`runTeardown`) aceptan un
 * `deps` inyectado para poder probarlos sin Docker/BD real (cero mutaciones
 * ante identidad ausente/ajena).
 */

import { spawn, spawnSync, execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import {
  applyMutations,
  generateNonce,
  performStackCheck,
  stackContainerPrefix,
  stackProjectPrefix,
  validateNonce,
} from "./lib/harness-core.mjs";
import { buildInspectDeps } from "./lib/stack-inspect.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const STACK_ROOT = join(ROOT, ".test-stack");
const SECRETS_DIR = join(ROOT, ".secrets");

const TEST_USERS = [
  "owner-a@example.test",
  "member-a@example.test",
  "owner-b@example.test",
  "member-b@example.test",
  "nomem@example.test",
];

const LOG = {
  info(msg) {
    console.log(`[harness] ${msg}`);
  },
  fail(msg) {
    console.error(`[harness] ERROR: ${msg}`);
  },
};

// ---------------------------------------------------------------------------
// Diagnósticos saneados (criterio 3)
// ---------------------------------------------------------------------------

/** Error controlado propio: literal/códigos del harness, sin contenido externo. */
function controlledError(literal, problems) {
  const e = new Error(literal);
  e.controlled = problems?.length ? `${literal} (${problems.join(",")})` : literal;
  return e;
}

/**
 * Diagnóstico de error SANEADO: allowlist de operación (literal del punto de
 * llamada) + código de salida numérico + categoría cerrada. Nunca expone
 * argumentos, e.message, stdout/stderr ni logs crudos de hijos.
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

// ---------------------------------------------------------------------------
// Helpers CLI (reales)
// ---------------------------------------------------------------------------

function awsJson(args, cwd) {
  // stdout es DATO (JSON de estado, procesado privadamente); stderr no se
  // usa en absoluto → se descarta en origen.
  const out = execFileSync("aws", ["amplifygen3", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(out);
}

function awsRun(args, cwd) {
  // stdout/stderr se DESCARTAN en origen: migraciones, seed, destroy y el
  // sondeo de usuarios solo usan el código de salida. Nunca llegan a logs.
  const out = execFileSync("aws", ["amplifygen3", ...args], {
    cwd,
    stdio: ["ignore", "ignore", "ignore"],
  });
  return out;
}

function waitForHealthy(cwd, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const s = awsJson(["local", "status"], cwd);
      if (s?.data?.local === "running" && s?.data?.services?.gateway === "healthy") {
        return s;
      }
    } catch {
      /* still booting */
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
  }
  return null;
}

function backendConfigJson(nonce) {
  return JSON.stringify(
    {
      // El nonce va incrustado en el nombre para que el proyecto (y el
      // contenedor/volumen derivados) queden anclados a ESTA ejecución.
      name: stackProjectPrefix(nonce),
      backend: {
        auth: {
          appName: "Regrowcode Sales AI (test)",
          emailAndPassword: { enabled: true, requireEmailVerification: false, disableSignUp: true },
        },
      },
    },
    null,
    2,
  );
}

// ---------------------------------------------------------------------------
// Archivos de estado/secreto por ejecución (nunca se sobrescriben)
// ---------------------------------------------------------------------------

function stateFilePath(secretsDir, nonce) {
  return join(secretsDir, `stack-${nonce}.json`);
}

function usersFilePath(secretsDir, nonce) {
  return join(secretsDir, `test-users-${nonce}.json`);
}

/**
 * Descriptor de RECUPERACIÓN de una ejecución incompleta: ruta propia
 * (`stack-<nonce>.recovery.json`) que NUNCA se confunde con el estado listo
 * (`stack-<nonce>.json`); `kind:"recovery"` y SIN credenciales.
 */
function recoveryFilePath(secretsDir, nonce) {
  return join(secretsDir, `stack-${nonce}.recovery.json`);
}

/**
 * Persiste el descriptor de recuperación: SIN credenciales, 0600 y con
 * publicación atómica SIN REEMPLAZO. El staging se crea EXCLUSIVO ("wx":
 * ni sobrescribe ni sigue symlinks) y se publica con un hard link al destino
 * (Linux): si el destino ya existe (regular O symlink), `link` falla con
 * EEXIST conservando AMBOS intactos; solo entonces se retira el staging
 * creado por ESTA invocación. Habilita el descarte oficial reproducible del
 * stack propio cuando la ejecución muere antes de publicar el estado listo
 * (rotación fallida o terminación abrupta con staging residual). NO es un
 * estado listo y no reanuda nada: el teardown exige identidad viva igual.
 */
export function writeRecoveryReal(recoveryFile, descriptor) {
  mkdirSync(dirname(recoveryFile), { recursive: true });
  const staging = `${recoveryFile}.staging`;
  const fd = openSync(staging, "wx", 0o600);
  try {
    writeSync(fd, JSON.stringify(descriptor, null, 2) + "\n");
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(staging, recoveryFile);
  } finally {
    // Limpiar SOLO el staging creado por esta invocación (éxito o EEXIST).
    rmSync(staging, { force: true });
  }
}

/**
 * Lectura fail-closed de un artefacto privado del harness (estado listo o
 * descriptor de recuperación): abre con O_NOFOLLOW (rechaza symlinks sin
 * seguirlos) y O_NONBLOCK (un FIFO/directorio no bloquea; fstat lo rechaza)
 * y valida sobre el MISMO fd (sin TOCTOU): solo fichero REGULAR, del
 * propietario efectivo (euid) y con modo exacto 0600, antes de leer. Solo un
 * ENOENT real cuenta como "absent"; symlink/no-regular/permisos erróneos/
 * JSON ilegible ⇒ "invalid" (el llamante falla cerrado, nunca "ausente").
 * Nunca lanza ni muta nada.
 */
export function readSecurePrivateJson(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (e?.code === "ENOENT") return { status: "absent" };
    return { status: "invalid" }; // p. ej. ELOOP (symlink) o EACCES: fail-closed
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { status: "invalid" };
    if (st.uid !== process.geteuid()) return { status: "invalid" };
    if ((st.mode & 0o777) !== 0o600) return { status: "invalid" };
    const chunks = [];
    const buf = Buffer.alloc(4096);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break; // EOF
      if (n < 0) return { status: "invalid" }; // defensivo en regular
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null) return { status: "invalid" };
    return { status: "ok", value };
  } catch {
    return { status: "invalid" }; // JSON ilegible u otro fallo de lectura
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// deps reales (mutaciones)
// ---------------------------------------------------------------------------

function migrateReal(runDir) {
  awsRun(["local", "migration", "apply"], runDir);
}

/**
 * Rotación al STAGING privado (0600): genera las 5 contraseñas, escribe el
 * staging COMPLETO (nunca parcial) y aplica los cambios cuenta a cuenta.
 * El fichero oficial NO se toca aquí: solo existe tras verificar los 5
 * logins y publicar atómicamente (rename) en `runRotation`.
 */
function rotateUsersToStagingReal(runDir, nonce, stagingFile) {
  const passwords = {};
  for (const email of TEST_USERS) passwords[email] = randomBytes(18).toString("base64url");
  mkdirSync(SECRETS_DIR, { recursive: true });
  writeFileSync(stagingFile, JSON.stringify(passwords, null, 2) + "\n", { mode: 0o600 });
  for (const email of TEST_USERS) {
    const name = email.split("@")[0];
    const password = passwords[email];
    const exists = (() => {
      try {
        awsRun(["local", "backend", "user", "get", "--email", email], runDir);
        return true;
      } catch {
        return false;
      }
    })();
    execFileSync(
      "aws",
      ["amplifygen3", "local", "backend", "user", exists ? "edit" : "create", "--email", email, "--name", name, "--email-verified", ...(exists ? ["--password"] : [])],
      { cwd: runDir, input: password + "\n", stdio: ["pipe", "ignore", "ignore"] },
    );
  }
  return passwords;
}

/**
 * Verifica el login de las 5 cuentas con las credenciales NUEVAS del staging,
 * con el SDK EXISTENTE (`@aws-amplifygen3/backend-client-js`) contra el
 * endpoint PROPIO acreditado (identidad ya re-verificada por `runRotation`).
 * Hijo node síncrono: contraseñas SOLO dentro del staging 0600 (nunca en
 * argv); stdout/stderr del hijo se descartan en origen y el diagnóstico
 * propio es cerrado (solo código de salida, sin salida cruda ni secretos).
 * La clave publicable es la fija local (`hpk_v1.local`, ver client.ts/README).
 */
function verifyLoginsReal(stagingFile, endpoint) {
  const script = [
    "import { readFileSync } from 'node:fs';",
    "import { createClient } from '@aws-amplifygen3/backend-client-js';",
    "const cfg = JSON.parse(readFileSync(0, 'utf8'));",
    `const users = ${JSON.stringify(TEST_USERS)};`,
    "const client = createClient(cfg.endpoint, 'hpk_v1.local', { local: true });",
    "const passwords = JSON.parse(readFileSync(cfg.staging, 'utf8'));",
    "for (const email of users) {",
    "  const { error } = await client.auth.signIn.email({ email, password: passwords[email] });",
    "  if (error) process.exit(3);",
    "}",
    "process.exit(0);",
  ].join("\n");
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    input: JSON.stringify({ staging: stagingFile, endpoint }),
    encoding: "utf8",
    stdio: ["pipe", "ignore", "ignore"],
  });
  if (res.error || res.status !== 0) {
    // Código controlado, sin mensaje/argv/stdout del hijo.
    throw controlledError(`verificación de login fallida (código=${res.status ?? "n/d"})`);
  }
}

function seedReal(runDir) {
  awsRun(["local", "backend", "seed"], runDir);
}

function writeStateReal(stateFile, state) {
  // Estado atómico: staging 0600 + rename (nunca un fichero parcial visible).
  mkdirSync(SECRETS_DIR, { recursive: true });
  const staging = `${stateFile}.staging`;
  writeFileSync(staging, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(staging, stateFile);
}

function prepareRunDirReal(runDir, nonce) {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, ".nonce"), nonce + "\n", { mode: 0o600 });
  writeFileSync(join(runDir, "amplify.jsonc"), backendConfigJson(nonce));
  mkdirSync(join(runDir, "migrations"), { recursive: true });
  for (const f of readdirSync(join(ROOT, "migrations")).sort()) {
    if (f.endsWith(".sql")) copyFileSync(join(ROOT, "migrations", f), join(runDir, "migrations", f));
  }
  copyFileSync(join(ROOT, "seed.sql"), join(runDir, "seed.sql"));
}

/**
 * Cableado de PRODUCCIÓN del hijo detached: descarta AMBOS canales en origen
 * (stdout y stderr solo servirían de log crudo) y no crea fichero alguno —
 * ni con permisos restrictivos, que no son solución. El diagnóstico del
 * harness es cerrado (`sanitizedDiagnostic`): operación + código + categoría.
 * Exportado para su prueba con hijos inocuos usando ESTE cableado exacto.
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

function spawnStackReal(runDir) {
  return spawnStackDetached(runDir, "aws", [
    "amplifygen3",
    "local",
    "run",
    "--skip-migrations",
  ]);
}

function destroyReal(runDir) {
  awsRun(["local", "destroy", "--yes"], runDir);
}

// ---------------------------------------------------------------------------
// Puntos de entrada testeables (deps inyectado)
// ---------------------------------------------------------------------------

/**
 * setup: arranca el stack propio, verifica identidad ANTES de cualquier
 * mutación y aplica migrate → rotate → seed → writeState.
 *
 * @param {object} deps ver buildDeps() para la lista completa de funciones.
 * @param {{info(msg:string):void, fail(msg:string):void}} log
 * @returns {{ ok: boolean, mutated: boolean, steps: string[], problems: string[], nonce?: string, runDir?: string }}
 */
export function runSetup(deps, log) {
  const nonce = deps.generateNonce();
  const runDir = join(deps.stackRoot, `run-${nonce}`);
  deps.mkdir(deps.stackRoot);

  if (deps.exists(runDir)) {
    log.fail("directorio de stack colisionado");
    return { ok: false, mutated: false, steps: [], problems: ["run_dir_collision"], nonce, runDir };
  }

  deps.prepareRunDir(runDir, nonce);
  log.info(`iniciando stack local desechable (nonce: ${nonce})…`);
  deps.spawnStack(runDir);

  const status = deps.waitHealthy(runDir, 120_000);
  if (!status) {
    log.fail("el stack no alcanzó estado healthy a tiempo");
    return { ok: false, mutated: false, steps: [], problems: ["not_healthy"], nonce, runDir };
  }

  const endpoint = status?.data?.endpoint ?? "";
  const project = status?.data?.project ?? "";
  const key = status?.data?.publishable_key ?? "";

  // Identidad unificada: checkout canónico, nonce, proyecto (exacto), contenedor,
  // volumen y endpoint (loopback + puerto publicado por el contenedor propio).
  const expected = {
    runDir,
    stackRoot: deps.stackRoot,
    nonce,
    projectPrefix: stackProjectPrefix(nonce),
    containerPrefix: stackContainerPrefix(nonce),
    volumeAnchor: nonce,
    endpoint,
    project,
  };
  const { decision } = performStackCheck(deps, expected);
  if (!decision.proceed) {
    // Falla cerrado ANTES de cualquier mutación.
    log.fail(`identidad del stack no verificada (${decision.problems.join(",")}); no se muta nada`);
    return { ok: false, mutated: false, steps: [], problems: decision.problems, nonce, runDir };
  }

  const stateFile = stateFilePath(deps.secretsDir, nonce);
  const usersFile = usersFilePath(deps.secretsDir, nonce);
  const state = {
    nonce,
    project,
    endpoint,
    publishableKey: key,
    container: `amplify_${project}`,
    runDir,
    createdAt: new Date().toISOString(),
  };

  // Descriptor de RECUPERACIÓN (independiente del estado listo): atómico,
  // exclusivo y 0600, SIN credenciales, persistido tras acreditar identidad
  // y ANTES de cualquier mutación. Si la ejecución muere antes de publicar
  // `stack-<nonce>.json` (rotación fallida o terminación abrupta con staging
  // residual), el teardown explícito por nonce puede descartar el stack
  // propio de forma reproducible exigiendo identidad viva igual que hoy.
  const recoveryFile = recoveryFilePath(deps.secretsDir, nonce);
  deps.writeRecovery(recoveryFile, {
    kind: "recovery",
    nonce,
    project,
    endpoint,
    container: `amplify_${project}`,
    volume: `amplify_${project}_data`,
    runDir,
    stackRoot: deps.stackRoot,
    createdAt: new Date().toISOString(),
  });

  const runner = {
    migrate: () => deps.migrate(runDir),
    rotateUsers: () => {
      // Re-verifica identidad justo antes de rotar credenciales (defensa en
      // profundidad ante un stack sustituido tras el migrate).
      const rotation = runRotation(deps, expected, usersFile, log);
      if (!rotation.ok) {
        // Códigos controlados del harness; nada del hijo llega al mensaje.
        throw controlledError("rotación abortada", rotation.problems);
      }
    },
    seed: () => deps.seed(runDir),
    writeState: () => deps.writeState(stateFile, state),
  };

  // Fallo controlado de la rotación: runSetup DEVUELVE fallo (no propaga).
  // El throw del runner aborta applyMutaciones ANTES de seed/write y sin
  // publicar credenciales ni estado; el staging secreto ya lo limpió
  // runRotation. HONESTIDAD: las cuentas que alcanzaron a rotarse NO se
  // revierten (mutaciones parciales posibles) — la ausencia de publicación
  // no equivale a ausencia de mutaciones; la recuperación segura del stack
  // propio la indica el caller CLI con el nonce de ESTA ejecución.
  let result;
  try {
    result = applyMutations(decision, runner);
  } catch (e) {
    if (typeof e?.controlled === "string" && e.controlled.startsWith("rotación abortada")) {
      log.fail(
        "rotación fallida: sin credenciales ni estado publicados; las cuentas ya rotadas NO se revierten (mutaciones parciales posibles).",
      );
      return {
        ok: false,
        mutated: false,
        steps: [],
        problems: ["rotacion_fallo", "cuentas_parciales_posibles"],
        nonce,
        runDir,
      };
    }
    throw e; // errores no controlados siguen al catch del CLI (sanitizados).
  }
  log.info(`mutaciones aplicadas: ${result.steps.join(",")}`);
  log.info(`stack listo (estado en ${stateFile}).`);
  log.info(`export REG48_STACK_NONCE=${nonce}`);
  // Éxito: el estado listo sustituye al descriptor de recuperación.
  deps.removeArtifact(recoveryFile);
  return { ok: true, mutated: true, steps: result.steps, problems: [], nonce, runDir };
}

/**
 * Rotación de credenciales con re-verificación de identidad previa y
 * publicación ATÓMICA: rota contra un staging privado (0600), verifica el
 * login de las 5 cuentas con las credenciales nuevas y solo entonces
 * publica (rename atómico) el fichero oficial. Ante cualquier fallo
 * (rotación intermedia, verificación o publicación) se ELIMINA el staging:
 * nunca quedan credenciales mixtas publicadas ni un fichero oficial que
 * pueda tomarse por válido tras una rotación parcial. Sin reanudación.
 *
 * @param {object} deps
 * @param {object} expected  igual que para performStackCheck
 * @param {string} usersFile
 * @param {{info(msg:string):void, fail(msg:string):void}} log
 * @returns {{ ok: boolean, mutated: boolean, problems: string[] }}
 */
export function runRotation(deps, expected, usersFile, log) {
  const { decision } = performStackCheck(deps, expected);
  if (!decision.proceed) {
    log.fail(`rotación abortada: identidad no verificada (${decision.problems.join(",")})`);
    return { ok: false, mutated: false, problems: decision.problems };
  }
  const stagingFile = `${usersFile}.staging`;
  const abort = (op, e, problem) => {
    // El staging secreto se elimina SIEMPRE en fallo: sin secretos como
    // evidencia y sin publicar contenido mixto alguno.
    try {
      deps.removeFile(stagingFile);
    } catch {
      /* no-op */
    }
    log.fail(`${sanitizedDiagnostic(op, e)}; sin publicar credenciales`);
    return { ok: false, mutated: false, problems: [problem] };
  };
  try {
    deps.rotateUsersToStaging(expected.runDir, expected.nonce, stagingFile);
  } catch (e) {
    return abort("rotación", e, "rotacion_fallo");
  }
  try {
    // Fallo tras el ÚLTIMO cambio y antes de publicar: sin fichero oficial.
    deps.verifyLogins(stagingFile, expected.endpoint);
  } catch (e) {
    return abort("verificación_login", e, "verificacion_login_fallo");
  }
  try {
    deps.publishUsersFile(stagingFile, usersFile);
  } catch (e) {
    return abort("publicación", e, "publicacion_fallo");
  }
  return { ok: true, mutated: true, problems: [] };
}

/**
 * teardown: destruye ÚNICAMENTE el stack del nonce indicado. Verifica la
 * identidad viva ESTRICTA (checkout, nonce, proyecto, contenedor, volumen y
 * endpoint) antes de destruir; si falta inspección o la identidad no coincide,
 * sale sin destruir ni borrar. Si `destroy` falla, tampoco borra la evidencia.
 * El stack puede estar DETENIDO: en un contenedor `exited` Docker vacía
 * `.NetworkSettings.Ports`, así que se aceptan los bindings CONFIGURADOS
 * (`.HostConfig.PortBindings`) tras acreditar primero el estado `exited`.
 * Sin relajar nada: el hostPort del endpoint debe estar publicado por el
 * puerto interno 8443/tcp del servicio API (contrato) y TODOS sus bindings
 * deben ser loopback. Ese fallback es EXCLUSIVO de este punto de entrada;
 * jamás se aplica en setup, pruebas vivas ni rotación.
 *
 * @param {object} deps ver buildDeps()
 * @param {{info(msg:string):void, fail(msg:string):void}} log
 * @param {string} nonceInput selector explícito del nonce (estrictamente validado)
 * @returns {{ ok: boolean, tornDown: number, problems: string[] }}
 */
export function runTeardown(deps, log, nonceInput) {
  const nonce = validateNonce(nonceInput);
  if (!nonce) {
    log.fail(
      "nonce ausente o inválido (se espera el nonce de 24 hex de esta ejecución). Uso: node scripts/db-harness.mjs teardown <nonce>",
    );
    return { ok: false, tornDown: 0, problems: ["nonce_invalido"] };
  }

  const stateFile = stateFilePath(deps.secretsDir, nonce);
  const recoveryFile = recoveryFilePath(deps.secretsDir, nonce);
  // Lectura REAL fail-closed (O_NOFOLLOW/O_NONBLOCK + fstat del mismo fd:
  // regular, euid y 0600): un artefacto INVÁLIDO no se salta ni se trata
  // como ausente, y un estado inseguro NO se acepta para saltar la guarda.
  // Solo un ENOENT real es ausencia. Cero mutaciones en todo rechazo.
  let state;
  const fromState = deps.readPrivateJson(stateFile);
  if (fromState.status === "invalid") {
    log.fail(`estado ilegible o inseguro para el nonce ${nonce}; nada se destruye ni se borra.`);
    return { ok: false, tornDown: 0, problems: ["estado_invalido"] };
  }
  if (fromState.status === "ok") {
    state = fromState.value;
  } else {
    const fromRecovery = deps.readPrivateJson(recoveryFile);
    if (fromRecovery.status === "absent") {
      log.fail(
        `no hay estado ni descriptor de recuperación para el nonce ${nonce}; nada que destruir.`,
      );
      return { ok: false, tornDown: 0, problems: ["estado_ausente"] };
    }
    if (fromRecovery.status === "invalid") {
      log.fail(
        `descriptor de recuperación ilegible o inseguro para el nonce ${nonce}; nada se destruye ni se borra.`,
      );
      return { ok: false, tornDown: 0, problems: ["descriptor_invalido"] };
    }
    // Ejecución INCOMPLETA (rotación fallida o terminación abrupta antes de
    // publicar el estado listo): el descriptor habilita el descarte oficial,
    // pero NO es un estado listo. Se exige su FORMA completa (kind propio,
    // nonce del selector e identidad); la identidad viva (checkout canónico
    // sin symlinks, contenedor, volumen, endpoint/loopback) se verifica
    // EXACTAMENTE igual antes de destruir o borrar nada.
    const descriptor = fromRecovery.value;
    if (
      descriptor?.kind !== "recovery" ||
      descriptor?.nonce !== nonce ||
      !descriptor?.runDir ||
      !descriptor?.project ||
      !descriptor?.endpoint
    ) {
      log.fail(`descriptor de recuperación inválido para el nonce ${nonce}; nada se destruye ni se borra.`);
      return { ok: false, tornDown: 0, problems: ["descriptor_invalido"] };
    }
    state = descriptor;
  }
  const runDir = state.runDir ?? "";
  if (!runDir) {
    return { ok: false, tornDown: 0, problems: ["estado_incompleto"] };
  }

  const expected = {
    runDir,
    stackRoot: deps.stackRoot,
    nonce,
    projectPrefix: stackProjectPrefix(nonce),
    containerPrefix: stackContainerPrefix(nonce),
    volumeAnchor: nonce,
    endpoint: state.endpoint ?? "",
    project: state.project ?? undefined,
    // ÚNICO habilitador del fallback a bindings CONFIGURADOS: el stack propio
    // puede estar detenido (`exited`) y `.NetworkSettings.Ports` aparecer
    // vacío. La acreditación de `exited` y las reglas estrictas (hostPort del
    // endpoint publicado por 8443/tcp según contrato, loopback exclusivo)
    // siguen aplicando; el resto de puntos de entrada NO fija este flag.
    allowStoppedPortBindings: true,
  };

  // ESTRICTO: sin omitir contenedor/volumen/endpoint. Si la inspección viva
  // falta o falla, no se destruye ni se borra.
  const { decision } = performStackCheck(deps, expected);
  if (!decision.proceed) {
    log.fail(
      `identidad no verificada (${decision.problems.join(",")}); no se destruye ni se borra.`,
    );
    return { ok: false, tornDown: 0, problems: decision.problems };
  }

  try {
    deps.destroy(runDir);
  } catch (e) {
    log.fail(`${sanitizedDiagnostic("destroy", e)}; se preserva la evidencia.`);
    return { ok: false, tornDown: 0, problems: ["destroy_fallo"] };
  }
  // Solo tras destroy VERIFICADO: borrar el checkout y los artefactos
  // privados INEQUÍVOCOS de ESTE nonce (estado listo, descriptor de
  // recuperación y sus stagings residuales, cuentas). Sin barridos ni
  // rutas por nombre sin identidad acreditada: artefactos de otros
  // nonces coexistentes quedan intactos.
  deps.removeRunDir(runDir);
  const usersFile = usersFilePath(deps.secretsDir, nonce);
  for (const artifact of [
    stateFile,
    recoveryFile,
    usersFile,
    `${usersFile}.staging`,
    `${recoveryFile}.staging`,
  ]) {
    deps.removeArtifact(artifact);
  }
  log.info("stack destruido; checkout y artefactos privados del nonce limpiados.");
  return { ok: true, tornDown: 1, problems: [] };
}

// ---------------------------------------------------------------------------
// deps reales (cableado para el CLI)
// ---------------------------------------------------------------------------

function buildDeps() {
  return {
    stackRoot: STACK_ROOT,
    secretsDir: SECRETS_DIR,
    generateNonce,
    mkdir: (p) => mkdirSync(p, { recursive: true }),
    exists: (p) => existsSync(p),
    writeFile: (p, c, o) => writeFileSync(p, c, o),
    // Lectura fail-closed real (O_NOFOLLOW/O_NONBLOCK + fstat del mismo fd).
    readPrivateJson: readSecurePrivateJson,
    ...buildInspectDeps(),
    prepareRunDir: prepareRunDirReal,
    spawnStack: spawnStackReal,
    waitHealthy: waitForHealthy,
    migrate: migrateReal,
    // Descriptor de recuperación (sin credenciales) antes de mutar.
    writeRecovery: writeRecoveryReal,
    // Rotación: staging privado → verificación de logins → publicación atómica.
    rotateUsersToStaging: rotateUsersToStagingReal,
    verifyLogins: verifyLoginsReal,
    publishUsersFile: (staging, target) => renameSync(staging, target),
    removeFile: (p) => rmSync(p, { force: true }),
    seed: seedReal,
    writeState: writeStateReal,
    destroy: destroyReal,
    removeRunDir: (runDir) => rmSync(runDir, { recursive: true, force: true }),
    removeArtifact: (p) => rmSync(p, { force: true }),
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function setup() {
  let res;
  try {
    res = runSetup(buildDeps(), LOG);
  } catch (e) {
    LOG.fail(sanitizedDiagnostic("setup", e));
    process.exit(1);
  }
  if (!res.ok) {
    // Exit no cero + recuperación segura del stack propio cuando pudo
    // arrancarse (excluida la colisión de directorio, donde no se arrancó
    // nada): verificar identidad y teardown del nonce de ESTA ejecución.
    // El teardown verifica identidad en vivo y falla cerrado si no procede.
    if (res.nonce && res.runDir && !res.problems.includes("run_dir_collision")) {
      LOG.fail(
        `stack propio posiblemente arrancado; recuperación segura: verificar identidad y ejecutar \`pnpm db:teardown ${res.nonce}\` (nunca forzar el borrado).`,
      );
    }
    process.exit(1);
  }
}

function teardown() {
  const nonceInput = process.argv[3] ?? process.env.REG48_STACK_NONCE ?? "";
  let res;
  try {
    res = runTeardown(buildDeps(), LOG, nonceInput);
  } catch (e) {
    LOG.fail(sanitizedDiagnostic("teardown", e));
    process.exit(1);
  }
  if (!res.ok) process.exit(1);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const cmd = process.argv[2] ?? "setup";
  if (cmd === "teardown") teardown();
  else setup();
}
