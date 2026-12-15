/**
 * Adaptador READ-ONLY de inspección del stack (compartido entre `db-harness`
 * y el test de upgrade). Provee los `deps` que consume `performStackCheck`
 * (checkout canónico, nonce, proyecto, contenedor, volumen y endpoint) SIN
 * efectos secundarios: solo `docker inspect` y lecturas de archivos.
 *
 * Sin overrides de destino: nunca lee env ni redirige el endpoint.
 */

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { toHostBindings } from "./harness-core.mjs";

/** Nombre del contenedor (con la `/` inicial), o null si no existe. */
export function dockerInspectName(ref) {
  try {
    return execFileSync("docker", ["inspect", "--format", "{{.Name}}", ref], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Bindings de host publicados por el contenedor ({ip,port,containerPort,
 * containerProto}), SIN descartar la IP: el núcleo deniega puertos cuyo
 * binding sea wildcard (0.0.0.0/::), con IP ausente/vacía o no-loopback, y
 * exige que el hostPort del endpoint lo publique el servicio API local
 * (8443/tcp según contrato). La conversión (`toHostBindings`, del núcleo)
 * conserva el puerto interno/protocolo de la inspección. HostIp no
 * declarada → "" (inseguro).
 */
export function dockerPublishedPorts(ref) {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "--format", "{{json .NetworkSettings.Ports}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return toHostBindings(JSON.parse((out ?? "").trim() || "{}"));
  } catch {
    return [];
  }
}

/**
 * Bindings CONFIGURADOS (`.HostConfig.PortBindings`) de un contenedor
 * DETENIDO, exclusivos del TEARDOWN oficial: Docker vacía
 * `.NetworkSettings.Ports` cuando el contenedor está `exited`, pero conserva
 * la publicación configurada.
 *
 * Acredita PRIMERO con `docker inspect` que el estado del contenedor sea
 * EXACTAMENTE `exited`; ante cualquier otro estado (running, paused,
 * restarting, created, dead…), contenedor ausente o fallo de inspección
 * devuelve [] → el núcleo falla cerrado. La conversión es la MISMA que la
 * publicación runtime (`toHostBindings`, con puerto interno/protocolo
 * conservado), así que el núcleo solo acepta los bindings del puerto interno
 * correcto (8443/tcp, el servicio API local según contrato) y exige que
 * TODOS los bindings de ese hostPort sean loopback. PROHIBIDO usar este
 * fallback en setup, pruebas vivas, rotación u otros estados: solo
 * `runTeardown` lo habilita vía `allowStoppedPortBindings`.
 */
export function dockerStoppedContainerPorts(ref) {
  try {
    const state = execFileSync(
      "docker",
      ["inspect", "--format", "{{.State.Status}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if ((state ?? "").trim() !== "exited") return [];
    const out = execFileSync(
      "docker",
      ["inspect", "--format", "{{json .HostConfig.PortBindings}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return toHostBindings(JSON.parse((out ?? "").trim() || "{}"));
  } catch {
    return [];
  }
}

/** Nombres de los volúmenes de datos montados por el contenedor (unidos por
 *  ","), o "" si no hay ninguno. */
export function dockerVolumeNames(ref) {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "--format", "{{json .Mounts}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const mounts = JSON.parse((out ?? "").trim() || "[]");
    return (mounts ?? [])
      .filter((m) => m?.Type === "volume" && typeof m?.Name === "string")
      .map((m) => m.Name)
      .join(",");
  } catch {
    return "";
  }
}

export function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return "";
  }
}

export function isSymlinkPath(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function readNonceFile(runDir) {
  try {
    return readFileSync(join(runDir, ".nonce"), "utf8").trim();
  } catch {
    return "";
  }
}

export function readLocalProjectFile(runDir) {
  try {
    const cfg = JSON.parse(readFileSync(join(runDir, "amplify.local.json"), "utf8"));
    return cfg?.project?.name ?? "";
  } catch {
    return "";
  }
}

/** deps read-only para `performStackCheck`. */
export function buildInspectDeps() {
  return {
    canonicalPath,
    isSymlink: isSymlinkPath,
    readNonce: readNonceFile,
    readLocalProject: readLocalProjectFile,
    inspectContainer: (ref) => (dockerInspectName(ref) ?? "").replace(/^\//, ""),
    inspectPorts: dockerPublishedPorts,
    // Solo teardown oficial (contenedor detenido): nunca lo consumen setup,
    // pruebas vivas ni rotación, que no fijan `allowStoppedPortBindings`.
    inspectStoppedPorts: dockerStoppedContainerPorts,
    inspectVolumes: dockerVolumeNames,
  };
}
