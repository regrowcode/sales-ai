/**
 * Tests de los PUNTOS DE ENTRADA efectivos del harness (runSetup/runRotation/
 * runTeardown) con `deps` inyectado: ante identidad ausente o ajena se
 * ejecutan CERO mutaciones. Sin Docker/BD real.
 *
 * Uso: node --test scripts/lib/harness-entry.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stackContainerPrefix, stackProjectPrefix, toHostBindings } from "./harness-core.mjs";
import {
  readSecurePrivateJson,
  runRotation,
  runSetup,
  runTeardown,
  spawnStackDetached,
  writeRecoveryReal,
} from "../db-harness.mjs";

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

test("cableado de producción spawnStackDetached (db-harness): ÉXITO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-harness.mjs");
  await assertSpawnConsoleClean(launcher, 0);
});

test("cableado de producción spawnStackDetached (db-harness): FALLO → sin marcadores en consola ni artefactos", async () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "db-harness.mjs");
  await assertSpawnConsoleClean(launcher, 7);
});

const nonce = "abcd1234abcd1234abcd1234";
const project = `${stackProjectPrefix(nonce)}-97a259`;
const container = `amplify_${project}`;
const runDir = `/repo/.test-stack/run-${nonce}`;

const silentLog = () => ({ info: () => {}, fail: () => {} });

function setupDeps(overrides = {}) {
  const calls = [];
  const deps = {
    stackRoot: "/repo/.test-stack",
    secretsDir: "/repo/.secrets",
    generateNonce: () => nonce,
    mkdir: () => {},
    exists: () => false,
    prepareRunDir: () => {},
    spawnStack: () => {},
    waitHealthy: () => ({
      data: {
        endpoint: "http://localhost:3002",
        project,
        publishable_key: "hpk_v1.local",
      },
    }),
    canonicalPath: (p) => p,
    isSymlink: () => false,
    readNonce: () => nonce,
    readLocalProject: () => project,
    inspectContainer: () => container,
    inspectPorts: () => [{ ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }],
    inspectVolumes: () => `amplify_${project}_data`,
    // Descriptor de recuperación (sin credenciales) antes de mutar.
    writeRecovery: () => calls.push("write_recovery"),
    // Rotación en tres pasos testeables: staging → verificación → publicación.
    rotateUsersToStaging: () => calls.push("rotate_staging"),
    verifyLogins: () => calls.push("verify_logins"),
    publishUsersFile: () => calls.push("publish_users"),
    removeFile: () => calls.push("remove_file"),
    removeArtifact: () => calls.push("remove_artifact"),
    migrate: () => calls.push("migrate"),
    seed: () => calls.push("seed"),
    writeState: () => calls.push("write"),
    ...overrides,
  };
  return { deps, calls };
}

function teardownDeps(overrides = {}) {
  const calls = [];
  const state = {
    nonce,
    project,
    endpoint: "http://localhost:3002",
    publishableKey: "hpk_v1.local",
    container,
    runDir,
  };
  const deps = {
    stackRoot: "/repo/.test-stack",
    secretsDir: "/repo/.secrets",
    // Lectura fail-closed inyectada: por defecto SOLO existe el estado
    // listo (el descriptor de recuperación está ausente).
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.json`
        ? { status: "ok", value: state }
        : { status: "absent" },
    canonicalPath: (p) => p,
    isSymlink: () => false,
    readNonce: () => nonce,
    readLocalProject: () => project,
    inspectContainer: () => container,
    inspectPorts: () => [{ ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }],
    inspectStoppedPorts: () => [],
    inspectVolumes: () => `amplify_${project}_data`,
    destroy: () => calls.push("destroy"),
    removeRunDir: () => calls.push("removeRunDir"),
    // Limpieza por RUTA exacta: acredita qué artefactos del nonce se borran.
    removeArtifact: (p) => calls.push(`remove:${p}`),
    ...overrides,
  };
  return { deps, calls };
}

const expected = {
  runDir,
  stackRoot: "/repo/.test-stack",
  nonce,
  projectPrefix: stackProjectPrefix(nonce),
  containerPrefix: stackContainerPrefix(nonce),
  volumeAnchor: nonce,
  endpoint: "http://localhost:3002",
  project,
};

test("runSetup: identidad correcta → aplica las 4 mutaciones", () => {
  const { deps, calls } = setupDeps();
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, true);
  assert.equal(res.mutated, true);
  assert.deepEqual(calls, [
    "write_recovery", // descriptor sin credenciales antes de mutar
    "migrate",
    "rotate_staging",
    "verify_logins",
    "publish_users",
    "seed",
    "write",
    "remove_artifact", // el estado listo sustituye al descriptor
  ]);
});

test("runSetup: identidad AUSENTE → cero mutaciones", () => {
  const { deps, calls } = setupDeps({
    readNonce: () => "",
    readLocalProject: () => "",
    inspectContainer: () => "",
    inspectPorts: () => [],
    inspectVolumes: () => "",
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runSetup: identidad AJENA → cero mutaciones", () => {
  const { deps, calls } = setupDeps({
    readNonce: () => "eeeeeeeeeeeeeeeeeeeeeeee",
    readLocalProject: () => "regrowcode-sales-ai-test-otro-97a259",
    inspectContainer: () => "amplify_regrowcode-sales-ai-test-otro-97a259",
    inspectVolumes: () => "amplify_otro_data",
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
});

test("runSetup: endpoint no loopback → cero mutaciones", () => {
  const { deps, calls } = setupDeps({
    waitHealthy: () => ({
      data: {
        endpoint: "https://remote.example.com:3002",
        project,
        publishable_key: "hpk_v1.local",
      },
    }),
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.deepEqual(calls, []);
});

test("runSetup: endpoint indeterminado 0.0.0.0 → cero mutaciones", () => {
  const { deps, calls } = setupDeps({
    waitHealthy: () => ({
      data: {
        endpoint: "http://0.0.0.0:3002",
        project,
        publishable_key: "hpk_v1.local",
      },
    }),
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(res.problems.includes("endpoint_not_loopback"));
});

test("runSetup: publicación wildcard del puerto objetivo → cero mutaciones", () => {
  const { deps, calls } = setupDeps({
    inspectPorts: () => [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" },
    ],
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.deepEqual(calls, [], "ninguna mutación debe ejecutarse");
  assert.ok(res.problems.includes("port_binding_insecure"));
});

test("runRotation: identidad AJENA → no rota credenciales", () => {
  let staged = 0;
  const { deps, calls } = setupDeps({
    readNonce: () => "eeeeeeeeeeeeeeeeeeeeeeee",
    rotateUsersToStaging: () => {
      staged += 1;
    },
  });
  const res = runRotation(deps, expected, "/repo/.secrets/test-users-x.json", silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.equal(staged, 0, "no debe rotar credenciales");
  assert.ok(!calls.includes("publish_users"), "nada publicado");
});

test("runRotation: fallo INTERMEDIO de rotación → sin publicar y staging secreto eliminado", () => {
  const removed = [];
  let verified = 0;
  let published = 0;
  const { deps } = setupDeps({
    rotateUsersToStaging: () => {
      throw new Error("boom (simulado en la 3ª cuenta)");
    },
    verifyLogins: () => {
      verified += 1;
    },
    publishUsersFile: () => {
      published += 1;
    },
    removeFile: (p) => removed.push(p),
  });
  const res = runRotation(deps, expected, "/repo/.secrets/test-users-x.json", silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.ok(res.problems.includes("rotacion_fallo"));
  assert.equal(verified, 0, "no se verifica tras un fallo de rotación");
  assert.equal(published, 0, "jamás se publica el fichero oficial");
  assert.deepEqual(
    removed,
    ["/repo/.secrets/test-users-x.json.staging"],
    "el staging secreto se elimina en fallo",
  );
});

test("runRotation: fallo DESPUÉS del último cambio, antes de publicar (login) → sin publicar", () => {
  const removed = [];
  let published = 0;
  const { deps } = setupDeps({
    verifyLogins: () => {
      // Las 5 cuentas ya están rotadas (rotateUsersToStaging completó);
      // el login del quinto falla justo antes de la publicación.
      throw new Error("boom (login simulado)");
    },
    publishUsersFile: () => {
      published += 1;
    },
    removeFile: (p) => removed.push(p),
  });
  const res = runRotation(deps, expected, "/repo/.secrets/test-users-x.json", silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.ok(res.problems.includes("verificacion_login_fallo"));
  assert.equal(published, 0, "sin fichero oficial tras rotación parcial");
  assert.deepEqual(
    removed,
    ["/repo/.secrets/test-users-x.json.staging"],
    "sin secretos como evidencia: staging eliminado",
  );
});

test("runRotation: fallo de publicación → staging eliminado, oficial intacto", () => {
  const removed = [];
  const { deps } = setupDeps({
    publishUsersFile: () => {
      throw new Error("boom (rename simulado)");
    },
    removeFile: (p) => removed.push(p),
  });
  const res = runRotation(deps, expected, "/repo/.secrets/test-users-x.json", silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.ok(res.problems.includes("publicacion_fallo"));
  assert.deepEqual(removed, ["/repo/.secrets/test-users-x.json.staging"]);
});

test("runRotation: éxito → rotate → verifica → publica UNA vez, sin limpiar staging", () => {
  const { deps, calls } = setupDeps();
  const res = runRotation(deps, expected, "/repo/.secrets/test-users-x.json", silentLog());
  assert.equal(res.ok, true);
  assert.equal(res.mutated, true);
  assert.deepEqual(calls, ["rotate_staging", "verify_logins", "publish_users"]);
  assert.ok(!calls.includes("remove_file"), "en éxito no se elimina nada");
});

test("runSetup: rotación fallida → aborta antes de seed/estado, sin publicar credenciales", () => {
  const { deps, calls } = setupDeps({
    rotateUsersToStaging: () => {
      calls.push("rotate_staging");
      throw new Error("boom (simulado)");
    },
  });
  const res = runSetup(deps, silentLog());
  assert.equal(res.ok, false);
  assert.equal(res.mutated, false);
  assert.ok(res.problems.includes("rotacion_fallo"));
  assert.ok(calls.includes("migrate"), "migrate ya había corrido");
  assert.ok(!calls.includes("seed"), "sin seed tras rotación fallida");
  assert.ok(!calls.includes("write"), "sin estado tras rotación fallida");
  assert.ok(!calls.includes("publish_users"), "sin credenciales publicadas");
});

test("runTeardown: identidad correcta → destruye y limpia (solo el nonce)", () => {
  const { deps, calls } = teardownDeps();
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, true);
  assert.equal(res.tornDown, 1);
  // Solo tras destroy verificado: checkout + artefactos privados INEQUÍVOCOS
  // de este nonce (estado, descriptor de recuperación, cuentas y stagings).
  assert.deepEqual(calls, [
    "destroy",
    "removeRunDir",
    `remove:/repo/.secrets/stack-${nonce}.json`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json.staging`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json.staging`,
  ]);
});

test("runTeardown: inspección AUSENTE → cero mutaciones (no destroy ni borrado)", () => {
  const { deps, calls } = teardownDeps({
    inspectContainer: () => "",
    inspectPorts: () => [],
    inspectVolumes: () => "",
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, [], "inspect ausente => no se destruye ni se borra");
});

test("runTeardown: identidad AJENA → no destruye ni borra", () => {
  const { deps, calls } = teardownDeps({
    readNonce: () => "eeeeeeeeeeeeeeeeeeeeeeee",
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, [], "no debe destruir ni borrar evidencia");
});

test("runTeardown: selector ausente/inválido → cero mutaciones", () => {
  for (const sel of [
    "",
    "not-a-nonce",
    "/etc/passwd",
    "http://evil.example",
    "../../.secrets/stack",
    "ABCDEFGHIJKLMNOPQRSTUVWX",
    "abcd1234abcd1234abcd1234g",
    "abcd1234abcd1234abcd123",
    "abcd1234abcd1234abcd12345",
  ]) {
    const { deps, calls } = teardownDeps();
    const res = runTeardown(deps, silentLog(), sel);
    assert.equal(res.ok, false, `selector debe rechazarse: ${JSON.stringify(sel)}`);
    assert.deepEqual(calls, [], "cero mutaciones con selector inválido");
  }
});

test("runTeardown: destroy fallido NO borra la evidencia", () => {
  const { deps, calls } = teardownDeps({
    destroy: () => {
      calls.push("destroy");
      throw new Error("boom (simulado)");
    },
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, ["destroy"], "ni removeRunDir ni removeArtifact deben ejecutarse");
});

test("runTeardown: stack propio DETENIDO (runtime vacío, bindings configurados 8443/tcp loopback) → destruye y limpia", () => {
  // Conversión REAL con datos docker ficticios (`.HostConfig.PortBindings`
  // de un contenedor `exited`): el endpoint 3002 lo publica 8443/tcp.
  const { deps, calls } = teardownDeps({
    inspectPorts: () => [], // contenedor `exited`: NetworkSettings.Ports vacío
    inspectStoppedPorts: () =>
      toHostBindings(
        JSON.parse(`{
          "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "5433" }],
          "8443/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "3002" }]
        }`),
      ),
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, true);
  assert.equal(res.tornDown, 1);
  // Limpieza exacta tras destroy verificado (rutas reales del nonce).
  assert.deepEqual(calls, [
    "destroy",
    "removeRunDir",
    `remove:/repo/.secrets/stack-${nonce}.json`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json.staging`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json.staging`,
  ]);
});

test("runTeardown: bindings configurados wildcard → no destruye ni borra", () => {
  const { deps, calls } = teardownDeps({
    inspectPorts: () => [],
    inspectStoppedPorts: () => [{ ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" }],
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, [], "fallo cerrado: ni destroy ni borrado");
  assert.ok(res.problems.includes("port_binding_insecure"));
});

test("runTeardown: bindings configurados con puerto interno ERRÓNEO (5432/tcp→3002) → no destruye ni borra", () => {
  // Defecto señalado por devops: sin conservar el puerto interno, un binding
  // de 5432/tcp hacia el hostPort del endpoint pasaría como 8443/tcp y el
  // teardown destruiría. La conversión REAL rechaza el servicio equivocado.
  const { deps, calls } = teardownDeps({
    inspectPorts: () => [],
    inspectStoppedPorts: () =>
      toHostBindings(
        JSON.parse(`{ "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "3002" }] }`),
      ),
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, [], "ni destroy ni borrado: el hostPort no lo publica 8443/tcp");
  assert.ok(res.problems.includes("endpoint_service_mismatch"));
});

test("runTeardown: contenedor NO acreditado exited → no destruye ni borra", () => {
  const { deps, calls } = teardownDeps({
    inspectPorts: () => [],
    // Solo el estado `exited` exacto devuelve bindings configurados;
    // running/otro estado/ausente/docker caído devuelven [].
    inspectStoppedPorts: () => [],
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, [], "sin acreditación exited no hay teardown");
  assert.ok(res.problems.includes("endpoint_port_mismatch"));
});

test("runSetup/runRotation: fallback de bindings configurados PROHIBIDO (jamás consultado)", () => {
  let stoppedCalls = 0;
  const inspectStoppedPorts = () => {
    stoppedCalls += 1;
    return [{ ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }];
  };
  const setup = setupDeps({ inspectPorts: () => [], inspectStoppedPorts });
  const setupRes = runSetup(setup.deps, silentLog());
  assert.equal(setupRes.ok, false, "setup exige publicación runtime del stack vivo");
  assert.ok(setupRes.problems.includes("endpoint_port_mismatch"));
  assert.deepEqual(setup.calls, []);

  const rotation = setupDeps({ inspectPorts: () => [], inspectStoppedPorts });
  const rotationRes = runRotation(
    rotation.deps,
    expected,
    "/repo/.secrets/test-users-x.json",
    silentLog(),
  );
  assert.equal(rotationRes.ok, false, "rotación exige publicación runtime del stack vivo");
  assert.ok(rotationRes.problems.includes("endpoint_port_mismatch"));
  assert.equal(stoppedCalls, 0, "setup/rotación nunca consultan bindings configurados");
});

test("sanitización (éxito): runSetup no imprime la clave publicable ni contenido de hijos", () => {
  const KEY = "SYNTH_PUBLISHABLE_KEY";
  const out = { info: [], fail: [] };
  const log = { info: (m) => out.info.push(m), fail: (m) => out.fail.push(m) };
  const { deps } = setupDeps({
    waitHealthy: () => ({
      data: { endpoint: "http://localhost:3002", project, publishable_key: KEY },
    }),
  });
  const res = runSetup(deps, log);
  assert.equal(res.ok, true);
  assert.equal(res.mutated, true);
  const printed = [...out.info, ...out.fail].join("|");
  assert.ok(!printed.includes(KEY), "nunca imprimir claves del estado, ni en éxito");
  assert.ok(printed.includes(`nonce: ${nonce}`), "el nonce propio sí se imprime (por diseño)");
  assert.ok(
    printed.includes("mutaciones aplicadas: migrate,rotate,seed,write"),
    `stdout controlado: ${printed}`,
  );
});

test("sanitización (fallo): destroy fallido con hijo local inocuo → diagnóstico saneado, sin salida cruda", () => {
  const M = "SYNTH_RAW_STDERR";
  const out = { info: [], fail: [] };
  const log = { info: (m) => out.info.push(m), fail: (m) => out.fail.push(m) };
  const { deps, calls } = teardownDeps({
    destroy: () => {
      calls.push("destroy");
      // Hijo REAL e inocuo: stderr con marcador sintético + salida 7.
      execFileSync("sh", ["-c", `echo ${M} >&2; exit 7`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    },
  });
  const res = runTeardown(deps, log, nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.deepEqual(calls, ["destroy"]);
  const printed = out.fail.join("|");
  assert.ok(printed.includes("operación=destroy"), `nombra la operación: ${printed}`);
  assert.ok(printed.includes("código=7"), `código de salida numérico: ${printed}`);
  assert.ok(printed.includes("categoría="), `categoría cerrada: ${printed}`);
  assert.ok(!printed.includes(M), "nunca el stderr del hijo");
  assert.ok(!printed.includes("sh -c"), "nunca los argumentos del hijo");
  assert.ok(printed.includes("se preserva la evidencia"));
});

test("runTeardown: dos ejecuciones coexistentes → solo destruye el nonce objetivo", () => {
  const otherNonce = "eeeeeeeeeeeeeeeeeeeeeeee";
  const otherRunDir = `/repo/.test-stack/run-${otherNonce}`;
  const readCalls = [];
  const destroyCalls = [];
  const { deps } = teardownDeps({
    readPrivateJson: (p) => {
      readCalls.push(p);
      return {
        status: "ok",
        value: {
          nonce,
          project,
          endpoint: "http://localhost:3002",
          publishableKey: "hpk_v1.local",
          runDir,
        },
      };
    },
    destroy: (d) => destroyCalls.push(d),
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, true);
  assert.equal(res.tornDown, 1);
  // Sin enumeración: solo se lee el fichero del nonce explícito.
  assert.deepEqual(readCalls, [`/repo/.secrets/stack-${nonce}.json`]);
  assert.deepEqual(destroyCalls, [runDir]);
  assert.ok(!destroyCalls.includes(otherRunDir), "jamás se toca la otra ejecución");
});

// ---------------------------------------------------------------------------
// Descarte oficial reproducible de una ejecución INCOMPLETA (sin estado listo)
// ---------------------------------------------------------------------------

test("descarte reproducible: setup interrumpido (rotación fallida) → teardown por nonce SIN estado listo", () => {
  // Ruta REAL de entrada: runSetup interrumpido persistió el descriptor de
  // recuperación (atómico/exclusivo/0600, SIN credenciales) antes de rotar;
  // runTeardown lo usa cuando NO existe estado listo, con identidad viva.
  let capturedPath = "";
  let capturedDescriptor = null;
  const { deps: setupDepsInterrupted } = setupDeps({
    rotateUsersToStaging: () => {
      throw new Error("boom (simulado)");
    },
    writeRecovery: (p, d) => {
      capturedPath = p;
      capturedDescriptor = d;
    },
  });
  const setupRes = runSetup(setupDepsInterrupted, silentLog());
  assert.equal(setupRes.ok, false);
  assert.ok(setupRes.problems.includes("rotacion_fallo"));
  assert.equal(capturedPath, `/repo/.secrets/stack-${nonce}.recovery.json`);
  assert.ok(capturedDescriptor && capturedDescriptor.kind === "recovery");
  assert.equal(capturedDescriptor.nonce, nonce);
  assert.equal(capturedDescriptor.runDir, runDir);
  assert.ok(
    !("publishableKey" in capturedDescriptor) && !("passwords" in capturedDescriptor),
    "el descriptor de recuperación NO lleva credenciales",
  );

  // Teardown oficial sin estado listo: en disco SOLO existe el descriptor
  // (lectura fail-closed inyectada: estado ausente, descriptor presente).
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === capturedPath ? { status: "ok", value: capturedDescriptor } : { status: "absent" },
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, true);
  assert.equal(res.tornDown, 1);
  assert.deepEqual(calls, [
    "destroy",
    "removeRunDir",
    `remove:/repo/.secrets/stack-${nonce}.json`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json`,
    `remove:/repo/.secrets/test-users-${nonce}.json.staging`,
    `remove:/repo/.secrets/stack-${nonce}.recovery.json.staging`,
  ]);
});

test("teardown SIN estado listo: identidad AJENA (discordancia de nonce) → ni destroy ni borrado", () => {
  const descriptor = {
    kind: "recovery",
    nonce,
    project,
    endpoint: "http://localhost:3002",
    runDir,
    stackRoot: "/repo/.test-stack",
  };
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.recovery.json`
        ? { status: "ok", value: descriptor }
        : { status: "absent" },
    readNonce: () => "ffffffffffffffffffffffff", // checkout ajeno al selector
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("nonce_mismatch"));
  assert.deepEqual(calls, [], "sin identidad acreditada no se toca nada");
});

test("teardown SIN estado listo: inspección AUSENTE → ni destroy ni borrado", () => {
  const descriptor = {
    kind: "recovery",
    nonce,
    project,
    endpoint: "http://localhost:3002",
    runDir,
    stackRoot: "/repo/.test-stack",
  };
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.recovery.json`
        ? { status: "ok", value: descriptor }
        : { status: "absent" },
    inspectContainer: () => "",
    inspectPorts: () => [],
    inspectVolumes: () => "",
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("container_absent"));
  assert.deepEqual(calls, [], "sin identidad viva no se destruye ni se borra");
});

test("teardown SIN estado listo: destroy fallido → evidencia y artefactos intactos", () => {
  const descriptor = {
    kind: "recovery",
    nonce,
    project,
    endpoint: "http://localhost:3002",
    runDir,
    stackRoot: "/repo/.test-stack",
  };
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.recovery.json`
        ? { status: "ok", value: descriptor }
        : { status: "absent" },
    destroy: () => {
      calls.push("destroy");
      throw new Error("boom (simulado)");
    },
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("destroy_fallo"));
  assert.deepEqual(
    calls,
    ["destroy"],
    "ni checkout, ni descriptor, ni staging, ni cuentas se borran",
  );
});

test("teardown SIN estado listo: NI estado NI descriptor → nada que destruir", () => {
  const { deps, calls } = teardownDeps({ readPrivateJson: () => ({ status: "absent" }) });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("estado_ausente"));
  assert.deepEqual(calls, []);
});

test("teardown SIN estado listo: descriptor ILEGIBLE/inseguro → fallo cerrado, sin mutaciones", () => {
  // Lectura real fail-closed: un descriptor ilegible o inseguro (symlink,
  // no-regular, permisos, JSON roto) es INVÁLIDO, nunca "ausente".
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.recovery.json` ? { status: "invalid" } : { status: "absent" },
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("descriptor_invalido"));
  assert.deepEqual(calls, []);
});

test("teardown SIN estado listo: cuentas y staging de OTROS nonces coexistentes quedan INTACTOS", () => {
  const descriptor = {
    kind: "recovery",
    nonce,
    project,
    endpoint: "http://localhost:3002",
    runDir,
    stackRoot: "/repo/.test-stack",
  };
  // El "disco" contiene además artefactos de otra ejecución coexistente:
  // el teardown SOLO toca rutas inequívocas del nonce del selector.
  const foreign = "eeeeeeeeeeeeeeeeeeeeeeee";
  const { deps, calls } = teardownDeps({
    readPrivateJson: () => ({ status: "ok", value: descriptor }),
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, true);
  const removed = calls.filter((c) => c.startsWith("remove:"));
  assert.ok(removed.length > 0, "hubo limpieza propia");
  assert.ok(
    removed.every((c) => c.includes(nonce)),
    "solo artefactos inequívocos del propio nonce",
  );
  assert.ok(
    removed.every((c) => !c.includes(foreign)),
    "cuentas/staging/estados de otros nonces jamás se tocan (sin barridos)",
  );
});

// ---------------------------------------------------------------------------
// Descriptor de recuperación: funciones REALES sobre FS temporal (sin dobles
// para la semántica de publicación/lectura) + forma exigida en la entrada
// ---------------------------------------------------------------------------

test("writeRecoveryReal + readSecurePrivateJson: publicación atómica sin reemplazo; lectura propia OK", () => {
  const dir = mkdtempSync(join("/tmp/opencode", "recovery-real-"));
  try {
    const dest = join(dir, "stack-test.recovery.json");
    const descriptor = {
      kind: "recovery",
      nonce: "a".repeat(24),
      project: "p",
      endpoint: "http://localhost:3002",
      runDir: "/x",
      stackRoot: "/y",
    };
    writeRecoveryReal(dest, descriptor);
    // El staging de esta invocación se retira tras publicar.
    assert.ok(!existsSync(`${dest}.staging`), "staging retirado tras publicar");
    const st = statSync(dest);
    assert.ok(st.isFile(), "destino regular");
    assert.equal(st.mode & 0o777, 0o600, "modo privado exacto");
    const read = readSecurePrivateJson(dest);
    assert.equal(read.status, "ok");
    assert.deepEqual(read.value, descriptor);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeRecoveryReal: colisión con destino REGULAR preexistente → EEXIST y ambos conservados", () => {
  const dir = mkdtempSync(join("/tmp/opencode", "recovery-real-"));
  try {
    const dest = join(dir, "stack-test.recovery.json");
    writeFileSync(dest, "ORIGINAL", { mode: 0o600 });
    assert.throws(
      () => writeRecoveryReal(dest, { kind: "recovery" }),
      (e) => e?.code === "EEXIST",
      "link sin reemplazo debe fallar ante destino existente",
    );
    assert.equal(readFileSync(dest, "utf8"), "ORIGINAL", "destino regular INTACTO");
    assert.ok(!existsSync(`${dest}.staging`), "staging de esta invocación limpiado");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeRecoveryReal: colisión con destino SYMLINK preexistente → EEXIST, symlink y objetivo intactos", () => {
  const dir = mkdtempSync(join("/tmp/opencode", "recovery-real-"));
  try {
    const target = join(dir, "objetivo.txt");
    writeFileSync(target, "OBJETIVO", { mode: 0o600 });
    const dest = join(dir, "stack-test.recovery.json");
    symlinkSync(target, dest);
    assert.throws(
      () => writeRecoveryReal(dest, { kind: "recovery" }),
      (e) => e?.code === "EEXIST",
      "link sin reemplazo debe fallar ante symlink existente",
    );
    assert.ok(lstatSync(dest).isSymbolicLink(), "el symlink preexistente queda INTACTO");
    assert.equal(readFileSync(target, "utf8"), "OBJETIVO", "el objetivo del symlink intacto");
    assert.ok(!existsSync(`${dest}.staging`), "staging de esta invocación limpiado");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readSecurePrivateJson: symlink → invalid (sin seguir); directorio → invalid; ausente → absent", () => {
  const dir = mkdtempSync(join("/tmp/opencode", "recovery-real-"));
  try {
    const target = join(dir, "real.json");
    writeFileSync(target, "{}", { mode: 0o600 });
    const link = join(dir, "alias.json");
    symlinkSync(target, link);
    assert.equal(readSecurePrivateJson(link).status, "invalid", "symlink rechazado sin seguir");
    // No-regular: un directorio (O_NONBLOCK abre sin bloquear; fstat rechaza).
    assert.equal(readSecurePrivateJson(dir).status, "invalid", "directorio rechazado");
    assert.equal(
      readSecurePrivateJson(join(dir, "no-existe.json")).status,
      "absent",
      "solo ENOENT real es ausencia",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readSecurePrivateJson: modo distinto de 0600 → invalid; JSON ilegible → invalid (no ausente)", () => {
  const dir = mkdtempSync(join("/tmp/opencode", "recovery-real-"));
  try {
    const wide = join(dir, "modo-0644.json");
    writeFileSync(wide, "{}", { mode: 0o644 });
    assert.equal(readSecurePrivateJson(wide).status, "invalid", "0644 rechazado");
    const broken = join(dir, "ilegible.json");
    writeFileSync(broken, "{no-json", { mode: 0o600 });
    assert.equal(readSecurePrivateJson(broken).status, "invalid", "JSON ilegible → invalid");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runTeardown SIN estado listo: descriptor con kind/nonce/identidad INVÁLIDOS → fallo cerrado, cero mutaciones", () => {
  const recoveryPath = `/repo/.secrets/stack-${nonce}.recovery.json`;
  const badShapes = [
    { kind: "otro", nonce, project, endpoint: "http://localhost:3002", runDir },
    { kind: "recovery", nonce: "ffffffffffffffffffffffff", project, endpoint: "http://localhost:3002", runDir },
    { kind: "recovery", nonce, project, endpoint: "http://localhost:3002" },
    { kind: "recovery", nonce, project, runDir },
  ];
  for (const bad of badShapes) {
    const { deps, calls } = teardownDeps({
      readPrivateJson: (p) => (p === recoveryPath ? { status: "ok", value: bad } : { status: "absent" }),
    });
    const res = runTeardown(deps, silentLog(), nonce);
    assert.equal(res.ok, false, `debe rechazar la forma: ${JSON.stringify(bad)}`);
    assert.equal(res.tornDown, 0);
    assert.ok(res.problems.includes("descriptor_invalido"));
    assert.deepEqual(calls, [], "cero destroy/rm ante descriptor inválido");
  }
});

test("runTeardown: estado INSEGURO (lectura inválida) → fallo cerrado, sin saltar la guarda", () => {
  // Un estado listo ilegible o inseguro (symlink/no-regular/permisos) NO se
  // acepta ni permite saltar al descriptor: cero mutaciones.
  const { deps, calls } = teardownDeps({
    readPrivateJson: (p) =>
      p === `/repo/.secrets/stack-${nonce}.json` ? { status: "invalid" } : { status: "absent" },
  });
  const res = runTeardown(deps, silentLog(), nonce);
  assert.equal(res.ok, false);
  assert.equal(res.tornDown, 0);
  assert.ok(res.problems.includes("estado_invalido"));
  assert.deepEqual(calls, [], "ni destroy ni borrado con estado inseguro");
});
