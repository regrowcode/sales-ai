/**
 * Tests del núcleo del harness (sin efectos secundarios). Verifica que el
 * harness FALLA CERRADO y no muta nada ante una identidad de stack ausente o
 * ajena (comandos simulados). Uso: node --test scripts/lib/harness-core.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyMutations,
  generateNonce,
  isLoopbackUrl,
  performStackCheck,
  stackContainerPrefix,
  stackProjectPrefix,
  toHostBindings,
  validateNonce,
  verifyStackIdentity,
} from "./harness-core.mjs";

const nonce = "abcd1234abcd1234abcd1234";
const expected = {
  projectPrefix: stackProjectPrefix(nonce),
  containerPrefix: stackContainerPrefix(nonce),
  containerPorts: [
    // El endpoint (3002) solo lo acredita el servicio API interno 8443/tcp.
    { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
    { ip: "127.0.0.1", port: 5433, containerPort: 5432, containerProto: "tcp" },
  ],
  volumeAnchor: nonce,
  nonce,
};

/** Identidad detectada correcta (con el hash de checkout que añade Amplify). */
function goodDetected(overrides = {}) {
  return {
    project: `${stackProjectPrefix(nonce)}-97a259`,
    endpoint: "http://localhost:3002",
    container: `${stackContainerPrefix(nonce)}-97a259`,
    volume: `amplify_${stackProjectPrefix(nonce)}-97a259_data`,
    nonce,
    ...overrides,
  };
}

function spyRunner() {
  const calls = [];
  return {
    calls,
    runner: {
      migrate: () => calls.push("migrate"),
      rotateUsers: () => calls.push("rotate"),
      seed: () => calls.push("seed"),
      writeState: () => calls.push("write"),
    },
  };
}

test("isLoopbackUrl acepta loopback y rechaza remotos", () => {
  assert.equal(isLoopbackUrl("http://localhost:3011"), true);
  assert.equal(isLoopbackUrl("http://127.0.0.1:3011"), true);
  assert.equal(isLoopbackUrl("http://127.8.9.10:3011"), true);
  assert.equal(isLoopbackUrl("http://[::1]:3011"), true);
  assert.equal(isLoopbackUrl("https://app.example.com"), false);
  assert.equal(isLoopbackUrl("not a url"), false);
  assert.equal(isLoopbackUrl("http://"), false); // IP ausente/vacía
  assert.equal(isLoopbackUrl("http://0.0.0.0:3011"), false); // indeterminada
  assert.equal(isLoopbackUrl("http://[::]:3011"), false); // indeterminada
});

test("generateNonce produce valores únicos", () => {
  assert.notEqual(generateNonce(), generateNonce());
  assert.match(generateNonce(), /^[a-f0-9]{24}$/);
});

test("los prefijos de proyecto/contenedor derivan del nonce", () => {
  // 33 chars es el límite del CLI para el nombre: rst- (4) + 24 hex = 28 ✔.
  assert.equal(stackProjectPrefix(nonce), `rst-${nonce}`);
  assert.ok(stackProjectPrefix(nonce).length <= 33, "el nombre debe caber sin recorte en el CLI");
  assert.equal(stackContainerPrefix(nonce), `amplify_rst-${nonce}`);
});

test("verifica identidad correcta → procede", () => {
  const decision = verifyStackIdentity(goodDetected(), expected);
  assert.equal(decision.proceed, true);
  assert.deepEqual(decision.problems, []);
});

test("identidad AUSENTE (campos vacíos) → falla cerrado (cero mutaciones)", () => {
  const absent = [
    { project: "" },
    { endpoint: "" },
    { container: "" },
    { volume: "" },
    { nonce: "" },
  ];
  for (const o of absent) {
    const { runner, calls } = spyRunner();
    const decision = verifyStackIdentity(goodDetected(o), expected);
    const result = applyMutations(decision, runner);
    assert.equal(result.mutated, false, `no debe mutar con ${JSON.stringify(o)}`);
    assert.deepEqual(calls, [], "cero pasos de mutación ejecutados");
    assert.ok(decision.problems.length > 0, "debe reportar un problema fijo");
  }
});

test("identidad AJENA (cada eje) → falla cerrado (cero mutaciones)", () => {
  const foreign = [
    { project: "regrowcode-sales-ai-test-otro-97a259" },
    { container: "amplify_regrowcode-sales-ai-test-otro-97a259" },
    { volume: "amplify_otro_data" },
    { nonce: "eeeeeeeeeeeeeeeeeeeeeeee" },
  ];
  for (const o of foreign) {
    const { runner, calls } = spyRunner();
    const decision = verifyStackIdentity(goodDetected(o), expected);
    const result = applyMutations(decision, runner);
    assert.equal(result.mutated, false, `no debe mutar con ${JSON.stringify(o)}`);
    assert.deepEqual(calls, [], "cero pasos de mutación ejecutados");
    assert.ok(decision.problems.length > 0, "debe reportar un problema fijo");
  }
});

test("endpoint no loopback → falla cerrado", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(
    goodDetected({ endpoint: "https://remote.example.com:3002" }),
    expected,
  );
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("endpoint_not_loopback"));
});

test("endpoint loopback con puerto ajeno al contenedor → falla cerrado", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(
    goodDetected({ endpoint: "http://localhost:9999" }),
    expected,
  );
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(
    decision.problems.includes("endpoint_port_mismatch"),
    "loopback por sí solo no basta: el puerto debe pertenecer al contenedor propio",
  );
});

test("endpoint indeterminado 0.0.0.0/:: → falla cerrado (no es loopback)", () => {
  for (const ep of ["http://0.0.0.0:3002", "http://[::]:3002"]) {
    const { runner, calls } = spyRunner();
    const decision = verifyStackIdentity(goodDetected({ endpoint: ep }), expected);
    const result = applyMutations(decision, runner);
    assert.equal(result.mutated, false, `no debe mutar con ${ep}`);
    assert.deepEqual(calls, []);
    assert.ok(decision.problems.includes("endpoint_not_loopback"));
  }
});

test("binding wildcard del puerto objetivo → falla cerrado aunque haya uno seguro", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), {
    ...expected,
    containerPorts: [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }, // seguro…
      { ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" }, // …pero basta UNO inseguro
      { ip: "::", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "127.0.0.1", port: 5433, containerPort: 5432, containerProto: "tcp" },
    ],
  });
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("port_binding_insecure"));
});

test("binding del puerto objetivo con IP ausente/vacía → falla cerrado", () => {
  for (const ip of ["", undefined, null]) {
    const { runner, calls } = spyRunner();
    const decision = verifyStackIdentity(goodDetected(), {
      ...expected,
      containerPorts: [
        { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
        { ip, port: 3002, containerPort: 8443, containerProto: "tcp" },
      ],
    });
    const result = applyMutations(decision, runner);
    assert.equal(result.mutated, false, `IP ausente/vacía: ${JSON.stringify(ip)}`);
    assert.deepEqual(calls, []);
    assert.ok(decision.problems.includes("port_binding_insecure"));
  }
});

test("todos los bindings del puerto objetivo loopback (127.0.0.1 + ::1) → procede", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), {
    ...expected,
    containerPorts: [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "::1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "127.0.0.1", port: 5433, containerPort: 5432, containerProto: "tcp" },
    ],
  });
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, true);
  assert.deepEqual(decision.problems, []);
  assert.deepEqual(calls, ["migrate", "rotate", "seed", "write"]);
});

test("identidad correcta → ejecuta las 4 mutaciones en orden", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), expected);
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, true);
  assert.deepEqual(calls, ["migrate", "rotate", "seed", "write"]);
});

// ---------------------------------------------------------------------------
// Comprobación viva unificada (performStackCheck) con deps inyectados
// ---------------------------------------------------------------------------

const STACK_ROOT = "/repo/.test-stack";
const RUN_DIR = `${STACK_ROOT}/run-${nonce}`;

function goodDeps(overrides = {}) {
  return {
    canonicalPath: (p) => p,
    isSymlink: () => false,
    readNonce: () => nonce,
    readLocalProject: () => `${stackProjectPrefix(nonce)}-97a259`,
    inspectContainer: () => `${stackContainerPrefix(nonce)}-97a259`,
    inspectPorts: () => [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "127.0.0.1", port: 5433, containerPort: 5432, containerProto: "tcp" },
    ],
    inspectVolumes: () => `amplify_${stackProjectPrefix(nonce)}-97a259_data`,
    ...overrides,
  };
}

function stackExpected(overrides = {}) {
  return {
    runDir: RUN_DIR,
    stackRoot: STACK_ROOT,
    nonce,
    projectPrefix: stackProjectPrefix(nonce),
    containerPrefix: stackContainerPrefix(nonce),
    volumeAnchor: nonce,
    endpoint: "http://localhost:3002",
    ...overrides,
  };
}

test("performStackCheck: identidad correcta → procede", () => {
  const { decision } = performStackCheck(goodDeps(), stackExpected());
  assert.equal(decision.proceed, true);
  assert.deepEqual(decision.problems, []);
});

test("performStackCheck: checkout fuera de .test-stack (canónico) → falla", () => {
  const deps = goodDeps({
    canonicalPath: (p) => (p === RUN_DIR ? "/tmp/foreign/run-x" : p),
  });
  const { decision } = performStackCheck(deps, stackExpected());
  assert.equal(decision.proceed, false);
  assert.ok(decision.problems.includes("checkout_outside_root"));
});

test("performStackCheck: checkout simbólico (symlink ajeno) → falla", () => {
  const deps = goodDeps({ isSymlink: () => true });
  const { decision } = performStackCheck(deps, stackExpected());
  assert.equal(decision.proceed, false);
  assert.ok(decision.problems.includes("checkout_symlink"));
});

test("performStackCheck: identidad AUSENTE → falla cerrado, cero mutaciones", () => {
  const deps = goodDeps({
    readNonce: () => "",
    readLocalProject: () => "",
    inspectContainer: () => "",
    inspectPorts: () => [],
    inspectVolumes: () => "",
  });
  const { decision } = performStackCheck(deps, stackExpected());
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("container_absent"));
});

test("performStackCheck: identidad AJENA → falla cerrado, cero mutaciones", () => {
  const deps = goodDeps({
    readNonce: () => "eeeeeeeeeeeeeeeeeeeeeeee",
    readLocalProject: () => "regrowcode-sales-ai-test-otro-97a259",
    inspectContainer: () => "amplify_regrowcode-sales-ai-test-otro-97a259",
    inspectVolumes: () => "amplify_otro_data",
  });
  const { decision } = performStackCheck(deps, stackExpected());
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("nonce_mismatch"));
  assert.ok(decision.problems.includes("project_mismatch"));
});

test("performStackCheck: proyecto EXACTO exigido (estado) → falla si difiere", () => {
  const { decision } = performStackCheck(
    goodDeps(),
    stackExpected({ project: "regrowcode-sales-ai-test-otro-97a259" }),
  );
  assert.equal(decision.proceed, false);
  assert.ok(decision.problems.includes("project_exact_mismatch"));
});

test("performStackCheck: inspección AUSENTE → falla cerrado (estricto)", () => {
  const deps = goodDeps({
    inspectContainer: () => "",
    inspectPorts: () => [],
    inspectVolumes: () => "",
  });
  const { decision } = performStackCheck(deps, stackExpected());
  assert.equal(decision.proceed, false);
  assert.ok(decision.problems.includes("container_absent"));
  assert.ok(decision.problems.includes("container_mismatch"));
});

test("performStackCheck: publicación wildcard del puerto objetivo → falla cerrado, cero mutaciones", () => {
  const deps = goodDeps({
    inspectPorts: () => [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" },
    ],
  });
  const { decision } = performStackCheck(deps, stackExpected());
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(
    decision.problems.includes("port_binding_insecure"),
    "la ruta real no debe perder la IP del binding",
  );
});

// ---------------------------------------------------------------------------
// Fallback de bindings CONFIGURADOS (solo teardown de stack propio detenido)
// ---------------------------------------------------------------------------

test("performStackCheck: stack detenido (flag de teardown) → acepta bindings configurados loopback", () => {
  const stoppedCalls = [];
  const deps = goodDeps({
    inspectPorts: () => [], // `exited`: NetworkSettings.Ports vacío en runtime
    inspectStoppedPorts: (ref) => {
      stoppedCalls.push(ref);
      return [
        { ip: "127.0.0.1", port: 5433, containerPort: 5432, containerProto: "tcp" },
        { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      ];
    },
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  assert.equal(decision.proceed, true);
  assert.deepEqual(decision.problems, []);
  assert.equal(stoppedCalls.length, 1, "se consulta una sola vez");
  assert.ok(
    stoppedCalls[0].startsWith(stackContainerPrefix(nonce)),
    `debe acreditar el contenedor propio, no otro: ${stoppedCalls[0]}`,
  );
});

test("performStackCheck: SIN flag (setup/pruebas vivas/rotación) → fallback PROHIBIDO, falla cerrado", () => {
  let stoppedCalls = 0;
  const deps = goodDeps({
    inspectPorts: () => [], // runtime vacío…
    inspectStoppedPorts: () => {
      stoppedCalls += 1;
      return [{ ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" }];
    },
  });
  const { decision } = performStackCheck(deps, stackExpected()); // sin flag
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("endpoint_port_mismatch"));
  assert.equal(stoppedCalls, 0, "sin flag de teardown jamás se consultan bindings configurados");
});

test("performStackCheck: flag de teardown pero contenedor NO acreditado exited → falla cerrado", () => {
  const deps = goodDeps({
    inspectPorts: () => [],
    // La acreditación solo devuelve bindings con estado `exited` exacto;
    // running/paused/created/ausente/docker caído devuelven [].
    inspectStoppedPorts: () => [],
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("endpoint_port_mismatch"));
});

test("performStackCheck: bindings configurados wildcard del puerto objetivo → falla cerrado", () => {
  const deps = goodDeps({
    inspectPorts: () => [],
    inspectStoppedPorts: () => [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "tcp" },
      { ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" }, // basta UNO inseguro
    ],
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("port_binding_insecure"));
});

test("performStackCheck: bindings configurados SIN el puerto del endpoint → falla cerrado", () => {
  const deps = goodDeps({
    inspectPorts: () => [],
    // Configurado el servicio correcto (8443/tcp) pero en un hostPort que NO
    // es el del endpoint: no basta el servicio, debe publicar el hostPort.
    inspectStoppedPorts: () => [{ ip: "127.0.0.1", port: 9999, containerPort: 8443, containerProto: "tcp" }],
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  assert.equal(decision.proceed, false);
  assert.ok(
    decision.problems.includes("endpoint_port_mismatch"),
    "solo valen los bindings del puerto interno que publica el endpoint",
  );
});

test("performStackCheck: publicación runtime NO vacía → decide con runtime, sin consultar lo configurado", () => {
  let stoppedCalls = 0;
  const deps = goodDeps({
    inspectStoppedPorts: () => {
      stoppedCalls += 1;
      return [{ ip: "0.0.0.0", port: 3002, containerPort: 8443, containerProto: "tcp" }];
    },
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  assert.equal(decision.proceed, true, "el runtime publicado manda");
  assert.equal(stoppedCalls, 0, "con runtime no vacío el fallback no se consulta");
});

// ---------------------------------------------------------------------------
// Puerto interno/protocolo del servicio API (contrato 8443/tcp)
// ---------------------------------------------------------------------------

test("toHostBindings: conversión real de datos docker ficticios conserva IP, hostPort y puerto interno/protocolo", () => {
  const ports = toHostBindings(
    JSON.parse(`{
      "8443/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "3004" }],
      "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "5435" }],
      "54323/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "54326" }]
    }`),
  );
  assert.deepEqual(ports, [
    { ip: "127.0.0.1", port: 3004, containerPort: 8443, containerProto: "tcp" },
    { ip: "127.0.0.1", port: 5435, containerPort: 5432, containerProto: "tcp" },
    { ip: "127.0.0.1", port: 54326, containerPort: 54323, containerProto: "tcp" },
  ]);
});

test("toHostBindings: metadatos degradados → centinela que jamás satisface el contrato", () => {
  const ports = toHostBindings({
    "3004": [{ HostIp: "127.0.0.1", HostPort: "3004" }], // clave sin protocolo
    "8443/udp": [{ HostIp: "127.0.0.1", HostPort: "3004" }], // protocolo ajeno
    "8443/tcp": [{ HostPort: "3004" }], // HostIp ausente → "" (inseguro)
  });
  assert.deepEqual(ports, [
    { ip: "127.0.0.1", port: 3004, containerPort: Number.NaN, containerProto: "" },
    { ip: "127.0.0.1", port: 3004, containerPort: 8443, containerProto: "udp" },
    { ip: "", port: 3004, containerPort: 8443, containerProto: "tcp" },
  ]);
  assert.deepEqual(toHostBindings(null), [], "mapa ausente → sin bindings");
  assert.deepEqual(
    toHostBindings({ "8443/tcp": [{ HostIp: "127.0.0.1" }] }),
    [],
    "sin HostPort no hay binding",
  );
});

test("hostPort correcto pero puerto interno ERRÓNEO (5432/tcp→3002) → falla cerrado, cero mutaciones", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), {
    ...expected,
    containerPorts: [
      { ip: "127.0.0.1", port: 3002, containerPort: 5432, containerProto: "tcp" },
    ],
  });
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(
    decision.problems.includes("endpoint_service_mismatch"),
    "el hostPort del endpoint solo lo acredita el servicio API 8443/tcp",
  );
});

test("hostPort correcto pero protocolo ERRÓNEO (8443/udp→3002) → falla cerrado", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), {
    ...expected,
    containerPorts: [
      { ip: "127.0.0.1", port: 3002, containerPort: 8443, containerProto: "udp" },
    ],
  });
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("endpoint_service_mismatch"));
});

test("hostPort correcto pero metadatos AUSENTES → falla cerrado", () => {
  const { runner, calls } = spyRunner();
  const decision = verifyStackIdentity(goodDetected(), {
    ...expected,
    containerPorts: [{ ip: "127.0.0.1", port: 3002 }], // sin puerto interno/protocolo
  });
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(
    decision.problems.includes("endpoint_service_mismatch"),
    "sin metadatos de inspección no puede acreditarse el servicio correcto",
  );
});

test("performStackCheck (runtime): publicación viva con puerto interno erróneo → falla cerrado", () => {
  const deps = goodDeps({
    inspectPorts: () => [
      { ip: "127.0.0.1", port: 3002, containerPort: 5432, containerProto: "tcp" },
    ],
  });
  const { decision } = performStackCheck(deps, stackExpected());
  assert.equal(decision.proceed, false);
  assert.ok(decision.problems.includes("endpoint_service_mismatch"));
});

test("fallback real: HostConfig.PortBindings ficticio 8443/tcp→3002 loopback → procede", () => {
  const configured = toHostBindings(
    JSON.parse(`{
      "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "5433" }],
      "8443/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "3002" }]
    }`),
  );
  const deps = goodDeps({
    inspectPorts: () => [],
    inspectStoppedPorts: () => configured,
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  assert.equal(decision.proceed, true);
  assert.deepEqual(decision.problems, []);
});

test("fallback real: HostConfig.PortBindings ficticio 5432/tcp→3002 NO acredita el endpoint", () => {
  // Defecto señalado por devops: sin conservar el puerto interno, un binding
  // de 5432/tcp hacia el hostPort del endpoint pasaría como 8443/tcp.
  const configured = toHostBindings(
    JSON.parse(`{ "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "3002" }] }`),
  );
  const deps = goodDeps({
    inspectPorts: () => [],
    inspectStoppedPorts: () => configured,
  });
  const { decision } = performStackCheck(
    deps,
    stackExpected({ allowStoppedPortBindings: true }),
  );
  const { runner, calls } = spyRunner();
  const result = applyMutations(decision, runner);
  assert.equal(result.mutated, false);
  assert.deepEqual(calls, []);
  assert.ok(decision.problems.includes("endpoint_service_mismatch"));
});

test("validateNonce: solo admite el nonce exacto (24 hex), nunca URL/ruta", () => {
  assert.equal(validateNonce(nonce), nonce);
  assert.equal(validateNonce("  " + nonce + "\n"), nonce); // trim
  for (const bad of [
    "",
    "not-a-nonce",
    "/etc/passwd",
    "http://evil.example",
    "../../stack-123",
    "ABCDEFGHIJKLMNOPQRSTUVWX", // mayúsculas
    "abcd1234abcd1234abcd1234g", // no hex
    "abcd1234abcd1234abcd123", // 23
    "abcd1234abcd1234abcd12345", // 25
    "abcd1234abcd1234abcd1234.json",
  ]) {
    assert.equal(validateNonce(bad), null, `debe rechazar: ${JSON.stringify(bad)}`);
  }
});
