/**
 * Núcleo puro del harness de pruebas (sin efectos secundarios, testeable).
 *
 * El harness inicia un stack LOCAL y DESECHABLE propio, con identidad
 * verificable (proyecto = nombre + hash del checkout/temp, contenedor, endpoint
 * loopback real y nonce de ejecución). Falla cerrado ANTES de cualquier
 * mutación (migrar, rotar credenciales, escribir estado o limpiar) si la
 * identidad detectada no coincide con la esperada.
 */

import { randomUUID } from "node:crypto";
import { isAbsolute, relative } from "node:path";

/** Nonce de ejecución: identifica de forma única el stack creado por esta run. */
export function generateNonce() {
  return randomUUID().replaceAll("-", "").slice(0, 24);
}

const LOOPBACK_IPV4 = /^127\.\d+\.\d+\.\d+$/;

/**
 * Allowlist EXPLÍCITA de IP de binding loopback: 127/8 en IPv4, `::1` y la
 * forma mapeada `::ffff:127.x.x.x`. Acepta IPv6 entre corchetes (la URL
 * serializa el hostname como "[::1]"). Se rechaza todo lo demás: IP
 * ausente/vacía, indeterminadas (0.0.0.0 y `::`, publicaciones wildcard) y
 * cualquier IP ajena. Nunca se acepta "cualquier interfaz".
 */
function isLoopbackHostIp(value) {
  if (typeof value !== "string") return false;
  let ip = value.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  if (ip === "" || ip === "0.0.0.0" || ip === "::") return false;
  if (LOOPBACK_IPV4.test(ip)) return true;
  if (ip === "::1") return true;
  return ip.startsWith("::ffff:") && LOOPBACK_IPV4.test(ip.slice(7));
}

export function isLoopbackUrl(url) {
  try {
    const host = new URL(url).hostname;
    if (!host) return false; // host/IP ausente o vacía
    if (host === "0.0.0.0" || host === "::" || host === "[::]") return false; // indeterminada
    if (host === "localhost" || host.endsWith(".localhost")) return true;
    return isLoopbackHostIp(host);
  } catch {
    return false;
  }
}

/**
 * Contrato del stack local (Amplify): el endpoint del gateway API solo puede
 * estar publicado por el puerto interno 8443/tcp del contenedor propio. Un
 * binding de OTRO puerto interno (p. ej. 5432/tcp) o protocolo que publique
 * el mismo hostPort NO acredita el endpoint.
 */
export const LOCAL_API_CONTAINER_PORT = 8443;
export const LOCAL_API_CONTAINER_PROTO = "tcp";

/**
 * "8443/tcp" → {port: 8443, proto: "tcp"}; cualquier otra forma de clave →
 * centinela {NaN, ""} que JAMÁS satisface el contrato (fallo cerrado).
 */
function parseContainerPortKey(key) {
  const m = /^(\d+)\/(tcp|udp|sctp)$/.exec(String(key ?? "").trim().toLowerCase());
  return m ? { port: Number(m[1]), proto: m[2] } : { port: Number.NaN, proto: "" };
}

/**
 * Convierte el mapa de bindings de docker ({{"8443/tcp": [{HostIp,HostPort}]}})
 * — tanto `.NetworkSettings.Ports` (publicación runtime) como
 * `.HostConfig.PortBindings` (publicación configurada de un contenedor
 * detenido) — a bindings {ip,port,containerPort,containerProto}, conservando
 * SIEMPRE el puerto interno/protocolo de la inspección: el núcleo exige que
 * el hostPort del endpoint lo publique el servicio correcto (8443/tcp según
 * contrato) y que TODOS los bindings de ese hostPort sean loopback.
 * SIN descartar la IP: HostIp ausente → "" (que el núcleo deniega como
 * inseguro). Clave sin forma "puerto/protocolo" → centinela {NaN, ""} que
 * nunca satisface el contrato; sin HostPort no hay binding.
 */
export function toHostBindings(portMap) {
  const bindings = [];
  for (const [key, configured] of Object.entries(portMap ?? {})) {
    const container = parseContainerPortKey(key);
    for (const binding of configured ?? []) {
      if (binding?.HostPort) {
        bindings.push({
          ip: typeof binding.HostIp === "string" ? binding.HostIp : "",
          port: Number(binding.HostPort),
          containerPort: container.port,
          containerProto: container.proto,
        });
      }
    }
  }
  return bindings;
}

/**
 * Prefijo de proyecto propio: el nonce va incrustado en el nombre de la app
 * para que el proyecto (y el contenedor/volumen derivados por Amplify) quede
 * anclado a esta ejecución. El CLI recorta el NOMBRE a 33 caracteres y añade
 * un hash del checkout (`-c6ae16`), así que el prefijo debe ser CORTO: el
 * nonce de 24 hex tiene que caber íntegro en el nombre efectivo
 * (verificado empíricamente contra el CLI real; de lo contrario la
 * verificación de identidad falla cerrado).
 */
export function stackProjectPrefix(nonce) {
  return `rst-${nonce}`;
}

/** Prefijo del nombre de contenedor derivado del proyecto. */
export function stackContainerPrefix(nonce) {
  return `amplify_${stackProjectPrefix(nonce)}`;
}

/**
 * Valida ESTRICTAMENTE el selector de nonce de esta ejecución. Solo admite el
 * formato exacto que genera `generateNonce` (24 hex minúsculas). Nunca se
 * acepta una URL, una ruta ni una cadena arbitraria.
 *
 * @param {unknown} value
 * @returns {string|null} el nonce normalizado, o null si es inválido.
 */
export function validateNonce(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return /^[a-f0-9]{24}$/.test(v) ? v : null;
}

/**
 * Decide si se puede operar sobre el stack detectado.
 *
 * Cada campo de `expected` es independiente del de `detected` (el nonce es la
 * única fuente de verdad): un valor ausente o ajeno FALLA CERRADO. Un
 * endpoint loopback o un nombre que "coincide" no bastan por sí solos.
 *
 * @param {object} detected { project, endpoint, container, volume, nonce }
 *   - project:  nombre devuelto por `local status` (app + hash del checkout).
 *   - endpoint: URL devuelta por `local status` (debe ser loopback real).
 *   - container: nombre devuelto por `docker inspect` (sin la `/` inicial).
 *   - volume:   nombre del volumen de datos montado por el contenedor.
 *   - nonce:    nonce leído del checkout temporal (`.nonce`), no una variable.
 * @param {object} expected { projectPrefix, containerPrefix, containerPorts, volumeAnchor, nonce }
 *   - projectPrefix:   prefijo esperado del nombre de proyecto (incluye nonce).
 *   - containerPrefix: prefijo esperado del nombre del contenedor.
 *   - containerPorts:  bindings {ip,port,containerPort,containerProto} de
 *                      host publicados por el contenedor propio (vía
 *                      `toHostBindings`); el puerto del endpoint debe tener
 *                      AL MENOS uno publicado por el servicio API local
 *                      (8443/tcp según contrato) y TODOS los de ese puerto
 *                      deben ser IP loopback (un binding inseguro deniega,
 *                      aunque también haya uno seguro).
 *   - volumeAnchor:    cadena que debe aparecer en el nombre del volumen (nonce).
 *   - nonce:           nonce de esta ejecución.
 *   - project:         (opcional) nombre EXACTO esperado del proyecto; si se
 *                      aporta, se exige coincidencia total además del prefijo.
 *   - apiContainerPort/apiContainerProto: (opcionales) contrato del servicio
 *                      API local; por defecto LOCAL_API_CONTAINER_PORT (8443)
 *                      y LOCAL_API_CONTAINER_PROTO ("tcp").
 * @returns {{ proceed: boolean, problems: string[] }}
 */
export function verifyStackIdentity(detected, expected) {
  const problems = [];

  if (
    !detected?.project ||
    !expected?.projectPrefix ||
    !detected.project.startsWith(expected.projectPrefix)
  ) {
    problems.push("project_mismatch");
  }
  if (expected?.project && detected?.project !== expected.project) {
    problems.push("project_exact_mismatch");
  }

  if (!detected?.endpoint || !isLoopbackUrl(detected.endpoint)) {
    problems.push("endpoint_not_loopback");
  } else {
    const ports = expected?.containerPorts ?? [];
    const apiPort = expected?.apiContainerPort ?? LOCAL_API_CONTAINER_PORT;
    const apiProto = expected?.apiContainerProto ?? LOCAL_API_CONTAINER_PROTO;
    try {
      const port = Number(new URL(detected.endpoint).port);
      // Bindings del PUERTO objetivo: basta UNO inseguro (IP ausente/vacía,
      // 0.0.0.0/:: wildcard o IP no-loopback) para denegar, aunque también
      // exista un binding seguro del mismo puerto.
      const bindings = ports.filter((b) => b?.port === port);
      if (!Number.isFinite(port) || bindings.length === 0) {
        problems.push("endpoint_port_mismatch");
      } else if (bindings.some((b) => !isLoopbackHostIp(b?.ip))) {
        problems.push("port_binding_insecure");
      } else if (
        // hostPort correcto pero publicado por OTRO puerto interno/protocolo
        // (p. ej. 5432/tcp→3004) o con metadatos ausentes: el hostPort del
        // endpoint SOLO lo acredita el servicio API local (8443/tcp).
        !bindings.some(
          (b) => b?.containerPort === apiPort && b?.containerProto === apiProto,
        )
      ) {
        problems.push("endpoint_service_mismatch");
      }
    } catch {
      problems.push("endpoint_invalid");
    }
  }

  if (
    !detected?.container ||
    !expected?.containerPrefix ||
    !detected.container.startsWith(expected.containerPrefix)
  ) {
    problems.push("container_mismatch");
  }

  if (
    !detected?.volume ||
    (expected?.volumeAnchor && !detected.volume.includes(expected.volumeAnchor))
  ) {
    problems.push("volume_mismatch");
  }

  if (!detected?.nonce || detected.nonce !== expected?.nonce) {
    problems.push("nonce_mismatch");
  }

  return { proceed: problems.length === 0, problems };
}

/**
 * Comprobación viva y unificada de la identidad del stack: checkout canónico
 * (sin symlinks ajenos), nonce, proyecto, contenedor, volumen y endpoint.
 * Sin efectos secundarios: toda la I/O se inyecta en `deps`.
 *
 * @param {object} deps
 *   - canonicalPath(p): string   (realpath; "" si falla)
 *   - isSymlink(p): boolean
 *   - readNonce(runDir): string
 *   - readLocalProject(runDir): string
 *   - inspectContainer(ref): string  (nombre del contenedor; "" si no hay)
 *   - inspectPorts(ref): {ip,port,containerPort,containerProto}[]  (bindings
 *                                      de host publicados vía `toHostBindings`;
 *                                      HostIp ausente → "" = inseguro)
 *   - inspectStoppedPorts(ref): {ip,port,containerPort,containerProto}[]
 *                                      (OPCIONAL, solo teardown oficial de
 *                                      stack propio detenido: bindings
 *                                      CONFIGURADOS de un contenedor
 *                                      acreditado `exited`. PROHIBIDO en
 *                                      setup, pruebas vivas o rotación)
 *   - inspectVolumes(ref): string    (nombres unidos por ",")
 * @param {object} expected
 *   - runDir, stackRoot, nonce,
 *   - projectPrefix, containerPrefix, volumeAnchor,
 *   - endpoint (URL reclamada), project (exacto, opcional)
 *   - allowStoppedPortBindings (opcional; ÚNICAMENTE lo fija el teardown
 *                                      oficial y solo habilita el fallback
 *                                      anterior si el runtime está vacío)
 * @returns {{ detected: object, canonicalRunDir: string, decision: { proceed: boolean, problems: string[] } }}
 *
 * Nota: la comprobación es ESTRICTA. Si la inspección viva (contenedor,
 * volumen o endpoint) falta o falla, se devuelve `proceed: false`; nunca se
 * omite la parte docker.
 */
export function performStackCheck(deps, expected) {
  const problems = [];

  // 1. Checkout canónico: realpath estricto bajo stackRoot y sin symlink.
  const canonicalRunDir = deps.canonicalPath(expected.runDir);
  if (!canonicalRunDir) {
    problems.push("checkout_unresolvable");
  } else {
    const canonicalRoot = deps.canonicalPath(expected.stackRoot);
    if (!canonicalRoot) {
      problems.push("stack_root_unresolvable");
    } else {
      const rel = relative(canonicalRoot, canonicalRunDir);
      if (rel === "" || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
        problems.push("checkout_outside_root");
      }
    }
  }
  if (deps.isSymlink(expected.runDir)) {
    problems.push("checkout_symlink");
  }

  // 2. Recolección de identidad desde archivos + docker inspect.
  const detectedNonce = deps.readNonce(expected.runDir) ?? "";
  const detectedProject = deps.readLocalProject(expected.runDir) ?? "";
  const containerRef = detectedProject ? `amplify_${detectedProject}` : "";
  const detectedContainer = containerRef
    ? (deps.inspectContainer(containerRef) ?? "")
    : "";
  let containerPorts = containerRef ? (deps.inspectPorts(containerRef) ?? []) : [];

  // Docker vacía `.NetworkSettings.Ports` en un contenedor DETENIDO, pero
  // conserva la publicación configurada en `.HostConfig.PortBindings`. El
  // fallback a esos bindings se permite EXCLUSIVAMENTE en el teardown oficial
  // de un stack propio detenido (`allowStoppedPortBindings` solo lo fija
  // `runTeardown`) y únicamente si `inspectStoppedPorts` acredita que el
  // contenedor está `exited`. Las reglas del núcleo NO cambian: el puerto del
  // endpoint debe estar publicado por el contenedor propio y TODOS sus
  // bindings deben ser loopback. En setup, pruebas vivas, rotación u otros
  // estados el fallback está PROHIBIDO y la ausencia de publicación runtime
  // falla cerrado (endpoint_port_mismatch).
  if (
    expected.allowStoppedPortBindings === true &&
    containerRef &&
    containerPorts.length === 0
  ) {
    const stopped =
      typeof deps.inspectStoppedPorts === "function"
        ? (deps.inspectStoppedPorts(containerRef) ?? [])
        : [];
    containerPorts = Array.isArray(stopped) ? stopped : [];
  }

  const detected = {
    project: detectedProject,
    endpoint: expected.endpoint ?? "",
    container: detectedContainer,
    volume: containerRef ? (deps.inspectVolumes(containerRef) ?? "") : "",
    nonce: detectedNonce,
  };

  const identity = verifyStackIdentity(detected, {
    projectPrefix: expected.projectPrefix,
    containerPrefix: expected.containerPrefix,
    containerPorts,
    volumeAnchor: expected.volumeAnchor,
    nonce: expected.nonce,
    project: expected.project,
  });

  problems.push(...identity.problems);
  if (!detectedContainer) {
    problems.push("container_absent");
  }

  return {
    detected,
    canonicalRunDir,
    decision: { proceed: problems.length === 0, problems },
  };
}

/**
 * Aplica las mutaciones solo si la identidad es correcta.
 * @param {{ proceed: boolean }} decision
 * @param {{ migrate():void, rotateUsers():void, seed():void, writeState():void }} runner
 * @returns {{ mutated: boolean, steps: string[] }}
 */
export function applyMutations(decision, runner) {
  if (!decision.proceed) {
    return { mutated: false, steps: [] };
  }
  const steps = [];
  runner.migrate();
  steps.push("migrate");
  runner.rotateUsers();
  steps.push("rotate");
  runner.seed();
  steps.push("seed");
  runner.writeState();
  steps.push("write");
  return { mutated: true, steps };
}
