/**
 * Declaraciones de tipos para `harness-core.mjs` (núcleo puro del harness).
 * Mantener en sincronía con las exportaciones del módulo `.mjs`.
 */

export declare function generateNonce(): string;

export declare function isLoopbackUrl(url: string): boolean;

/** Contrato del servicio API local (Amplify): el endpoint del gateway solo
 * puede estar publicado por el puerto interno 8443/tcp del contenedor. */
export declare const LOCAL_API_CONTAINER_PORT: number;
export declare const LOCAL_API_CONTAINER_PROTO: string;

/** Convierte el mapa de bindings de docker ({{"8443/tcp": [{HostIp,HostPort}]}},
 * tanto `.NetworkSettings.Ports` como `.HostConfig.PortBindings`) a
 * `PortBinding[]`, conservando IP, hostPort y puerto interno/protocolo. */
export declare function toHostBindings(portMap: unknown): PortBinding[];

export declare function stackProjectPrefix(nonce: string): string;

export declare function stackContainerPrefix(nonce: string): string;

export declare function validateNonce(value: unknown): string | null;

/** Binding de host publicado por el contenedor propio. */
export interface PortBinding {
  /** IP de host del binding (p. ej. "127.0.0.1"/"::1"); "" si docker no la declara. */
  ip: string;
  /** Puerto de host publicado. */
  port: number;
  /** Puerto INTERNO del contenedor que publica el hostPort (p. ej. 8443).
   * NaN si docker no declara una clave "puerto/protocolo" válida → jamás
   * satisface el contrato del servicio API (fallo cerrado). */
  containerPort: number;
  /** Protocolo interno ("tcp"/"udp"/"sctp"); "" si docker no lo declara. */
  containerProto: string;
}

export interface DetectedIdentity {
  project: string;
  endpoint: string;
  container: string;
  volume: string;
  nonce: string;
}

export interface ExpectedIdentity {
  projectPrefix?: string;
  containerPrefix?: string;
  containerPorts?: PortBinding[];
  volumeAnchor?: string;
  nonce?: string;
  project?: string;
  /** Contrato del servicio API local; por defecto LOCAL_API_CONTAINER_PORT (8443). */
  apiContainerPort?: number;
  /** Contrato del servicio API local; por defecto LOCAL_API_CONTAINER_PROTO ("tcp"). */
  apiContainerProto?: string;
}

export interface IdentityDecision {
  proceed: boolean;
  problems: string[];
}

export declare function verifyStackIdentity(
  detected: Partial<DetectedIdentity>,
  expected: ExpectedIdentity,
): IdentityDecision;

export interface StackCheckDeps {
  canonicalPath(path: string): string;
  isSymlink(path: string): boolean;
  readNonce(runDir: string): string;
  readLocalProject(runDir: string): string;
  inspectContainer(ref: string): string;
  inspectPorts(ref: string): PortBinding[];
  /** Opcional: bindings CONFIGURADOS (HostConfig.PortBindings) de un
   * contenedor acreditado `exited`. Solo lo consume el teardown oficial
   * (`allowStoppedPortBindings`); PROHIBIDO en setup/pruebas vivas/rotación. */
  inspectStoppedPorts?(ref: string): PortBinding[];
  inspectVolumes(ref: string): string;
}

export interface StackCheckExpected {
  runDir: string;
  stackRoot: string;
  nonce: string;
  projectPrefix: string;
  containerPrefix: string;
  volumeAnchor: string;
  endpoint: string;
  project?: string;
  /** Solo lo fija el teardown oficial de stack propio detenido: acepta los
   * bindings CONFIGURADOS si la publicación runtime está vacía y el contenedor
   * está acreditado como `exited`. */
  allowStoppedPortBindings?: boolean;
}

export interface StackCheckResult {
  detected: DetectedIdentity;
  canonicalRunDir: string;
  decision: IdentityDecision;
}

export declare function performStackCheck(
  deps: StackCheckDeps,
  expected: StackCheckExpected,
): StackCheckResult;

export interface MutationRunner {
  migrate(): void;
  rotateUsers(): void;
  seed(): void;
  writeState(): void;
}

export declare function applyMutations(
  decision: IdentityDecision,
  runner: MutationRunner,
): { mutated: boolean; steps: string[] };
