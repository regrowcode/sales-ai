/**
 * Errores de la capa de datos y mapeo desde PostgrestError.
 *
 * REDACCION (allowlist): estos errores son la ÚNICA superficie que se expone
 * hacia arriba. Nunca se incluyen el mensaje, `details`, `hint` ni el objeto
 * crudo del error subyacente (podrían contener SQL, PII o secretos). Solo se
 * conserva el `code` (SQLSTATE/código propio) para clasificar.
 */

export type DomainErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "VALIDATION"
  | "UNAVAILABLE"
  | "UNKNOWN";

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;

  constructor(code: DomainErrorCode, message: string, status: number) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "sin permiso para esta operación") {
    super("FORBIDDEN", message, 403);
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "recurso no encontrado o inaccesible") {
    super("NOT_FOUND", message, 404);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends DomainError {
  constructor(message: string) {
    super("CONFLICT", message, 409);
    this.name = "ConflictError";
  }
}

export class UnavailableError extends DomainError {
  constructor(message = "servicio de datos no disponible") {
    super("UNAVAILABLE", message, 503);
    this.name = "UnavailableError";
  }
}

export class RateLimitedError extends DomainError {
  constructor(message = "cuota diaria de búsqueda agotada") {
    super("RATE_LIMITED", message, 429);
  }
}

/** Mínimo del error que exponen los clientes de datos. Solo se lee `code`. */
interface DataErrorLike {
  code?: string;
  status?: number;
}

/**
 * Traduce un error de la capa de datos a un error de dominio, con mensajes
 * fijos (allowlist) y sin propagar el error crudo.
 *
 * Códigos:
 *  - 42501 insufficient_privilege        → FORBIDDEN
 *  - P0002 no_data_found (nuestro)       → NOT_FOUND
 *  - PGRST116 single con cero filas      → NOT_FOUND (IDOR/oculto por RLS)
 *  - 40901 single active run (nuestro)   → CONFLICT
 *  - 40900 idempotencia otra campaña     → CONFLICT
 *  - 23505 unique_violation              → CONFLICT
 *  - 23503 foreign_key_violation         → CONFLICT (referencia cruzada)
 *  - 23514/22023/22P02 check/invalido    → VALIDATION
 *  - 23000 integrity (transición/estado) → CONFLICT
 *  - WRITE_CONFLICT (RLS/restricción)    → CONFLICT
 *  - status 5xx / 0 (transporte)         → UNAVAILABLE
 */
export function toDomainError(error: unknown): DomainError {
  if (error instanceof DomainError) return error;

  const code = (error as DataErrorLike | null)?.code ?? "";
  const status = (error as DataErrorLike | null)?.status;

  switch (code) {
    case "42501":
      return new ForbiddenError();
    case "P0002":
    case "PGRST116":
      return new NotFoundError();
    case "40901":
      return new ConflictError("ya existe una ejecución activa");
    case "40900":
      return new ConflictError(
        "la clave de idempotencia ya se usó en otra campaña",
      );
    case "23505":
      return new ConflictError("el registro ya existe");
    case "23503":
      return new ConflictError("referencia cruzada rechazada");
    case "23514":
    case "22007":
    case "22008":
    case "22023":
    case "22P02":
      return new DomainError("VALIDATION", "entrada inválida", 422);
    case "23000":
      return new ConflictError("escritura rechazada por el contrato de ejecución");
    case "WRITE_CONFLICT":
      return new ConflictError("escritura rechazada por una restricción o por el control de acceso");
    case "55P03":
    case "57014":
      return new UnavailableError();
    default:
      break;
  }

  if (typeof status === "number" && status >= 500) {
    return new UnavailableError();
  }
  if (typeof status === "number" && status === 0) {
    return new UnavailableError("no se pudo conectar al servicio de datos");
  }

  return new DomainError("UNKNOWN", "error desconocido", 500);
}
