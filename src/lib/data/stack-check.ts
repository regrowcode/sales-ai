/**
 * Verificación viva de la propiedad del stack de pruebas para la suite de
 * integración. Reutiliza la MISMA comprobación unificada del harness
 * (`performStackCheck`): checkout canónico, sin symlinks ajenos, nonce,
 * proyecto, contenedor, volumen y endpoint.
 *
 * Sin override por env: el endpoint se toma SOLO del estado `stack-<nonce>.json`
 * generado por `pnpm db:setup` y debe superar la comprobación viva. En otro
 * caso, FALLA CERRADO.
 */

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  performStackCheck,
  stackContainerPrefix,
  stackProjectPrefix,
  toHostBindings,
  validateNonce,
  type PortBinding,
  type StackCheckDeps,
} from "../../../scripts/lib/harness-core.mjs";
import type { DataClientConfig } from "@/lib/data/client";

export interface StackState {
  nonce: string;
  project: string;
  endpoint: string;
  publishableKey: string;
  container: string;
  runDir: string;
  createdAt?: string;
}

function dockerInspect(ref: string): string {
  try {
    return execFileSync("docker", ["inspect", "--format", "{{.Name}}", ref], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .replace(/^\//, "");
  } catch {
    return "";
  }
}

function dockerPorts(ref: string): PortBinding[] {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "--format", "{{json .NetworkSettings.Ports}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    // Conversión REAL compartida con el harness (`toHostBindings`): conserva
    // el puerto interno/protocolo de la inspección para que el núcleo exija
    // que el hostPort del endpoint lo publique el servicio API local
    // (8443/tcp según contrato) y que TODOS sus bindings sean loopback.
    return toHostBindings(JSON.parse((out ?? "").trim() || "{}"));
  } catch {
    return [];
  }
}

function dockerVolumes(ref: string): string {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "--format", "{{json .Mounts}}", ref],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const mounts = JSON.parse((out ?? "").trim() || "[]") as Array<{
      Type?: string;
      Name?: string;
    }>;
    return mounts
      .filter((m) => m?.Type === "volume" && typeof m?.Name === "string")
      .map((m) => m.Name as string)
      .join(",");
  } catch {
    return "";
  }
}

function readNonce(runDir: string): string {
  try {
    return readFileSync(join(runDir, ".nonce"), "utf8").trim();
  } catch {
    return "";
  }
}

function readLocalProject(runDir: string): string {
  try {
    const cfg = JSON.parse(
      readFileSync(join(runDir, "amplify.local.json"), "utf8"),
    ) as { project?: { name?: string } };
    return cfg?.project?.name ?? "";
  } catch {
    return "";
  }
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return "";
  }
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function buildDeps(): StackCheckDeps {
  return {
    canonicalPath,
    isSymlink,
    readNonce,
    readLocalProject,
    inspectContainer: dockerInspect,
    inspectPorts: dockerPorts,
    inspectVolumes: dockerVolumes,
  };
}

/**
 * Selector explícito del nonce de ESTA ejecución. Solo se acepta la variable
 * `REG48_STACK_NONCE` (24 hex exactos, nunca URL ni ruta) y se valida de forma
 * estricta. Sin fallback ni enumeración.
 */
function currentNonce(): string {
  const nonce = validateNonce(process.env.REG48_STACK_NONCE);
  if (!nonce) {
    throw new Error(
      "REG48_STACK_NONCE ausente o inválido. Captura el nonce de `pnpm db:setup` " +
        "(imprime `export REG48_STACK_NONCE=…`) y expórtalo antes de esta suite.",
    );
  }
  return nonce;
}

/**
 * Contenedor propio ACREDITADO en vivo: re-verifica la identidad completa
 * (checkout/nonce/proyecto/contenedor/volumen/endpoint) y devuelve el nombre
 * DETECTADO por docker inspect solo si coincide EXACTAMENTE con el declarado
 * en el estado. Ante discordancia estado/inspección (o identidad no
 * verificada) lanza ANTES de que el llamante mute nada: nunca se opera con
 * `state.container` sin cotejar contra la inspección viva.
 */
export function ownedStackContainer(state: StackState): string {
  const stackRoot = join(process.cwd(), ".test-stack");
  const { detected, decision } = performStackCheck(buildDeps(), {
    runDir: state.runDir,
    stackRoot,
    nonce: state.nonce,
    projectPrefix: stackProjectPrefix(state.nonce),
    containerPrefix: stackContainerPrefix(state.nonce),
    volumeAnchor: state.nonce,
    endpoint: state.endpoint,
    project: state.project,
  });
  if (!decision.proceed) {
    throw new Error(
      `Identidad del stack no verificada (${decision.problems.join(",")}); se rechaza operar.`,
    );
  }
  if (detected.container !== state.container) {
    // Discordancia estado/inspección viva: fallo cerrado ANTES de mutar.
    throw new Error(
      "El contenedor del estado no coincide con el contenedor propio acreditado en vivo; se rechaza operar.",
    );
  }
  return detected.container;
}

/**
 * Re-verifica la identidad viva de un estado dado —incluida la concordancia
 * del contenedor declarado con la inspección viva—; lanza si no es propio.
 */
export function assertStackOwned(state: StackState): void {
  ownedStackContainer(state);
}

/**
 * Lee el estado del nonce explícito (`stack-<nonce>.json`), verifica su
 * identidad viva y devuelve la configuración de cliente + el estado.
 */
export function loadOwnedStack(): { config: DataClientConfig; state: StackState } {
  const nonce = currentNonce();
  const secretsDir = join(process.cwd(), ".secrets");
  const file = join(secretsDir, `stack-${nonce}.json`);

  let state: Partial<StackState>;
  try {
    state = JSON.parse(readFileSync(file, "utf8")) as Partial<StackState>;
  } catch {
    throw new Error(`No se encontró .secrets/stack-${nonce}.json. Ejecuta: pnpm db:setup`);
  }
  if (
    !state.endpoint ||
    !state.publishableKey ||
    !state.nonce ||
    !state.project ||
    !state.runDir
  ) {
    throw new Error("Estado de stack incompleto. Ejecuta: pnpm db:setup");
  }
  if (state.nonce !== nonce) {
    throw new Error("El nonce del estado no coincide con REG48_STACK_NONCE.");
  }
  const owned = state as StackState;
  assertStackOwned(owned);
  return {
    config: { url: owned.endpoint, publishableKey: owned.publishableKey, local: true },
    state: owned,
  };
}
