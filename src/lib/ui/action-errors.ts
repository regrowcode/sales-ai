/**
 * Copys de error para acciones de servidor (REG-51).
 *
 * Regla de seguridad: el UI nunca muestra mensajes crudos del servidor (podrían
 * contener SQL, PII o secretos). Solo códigos de dominio de la allowlist de
 * src/lib/data/errors.ts, traducidos aquí a texto fijo en español.
 */

export type PublicErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "VALIDATION"
  | "UNAVAILABLE"
  | "UNKNOWN";

export interface ActionErrorCopy {
  title: string;
  detail: string;
}

export const GENERIC: Record<PublicErrorCode, ActionErrorCopy> = {
  UNAUTHORIZED: {
    title: "Tu sesión ha caducado",
    detail: "Vuelve a entrar para continuar; tus datos no se han perdido.",
  },
  FORBIDDEN: {
    title: "No tienes permiso para esta acción",
    detail: "La revisión de borradores está reservada al owner de la organización.",
  },
  NOT_FOUND: {
    title: "El registro no está disponible",
    detail: "Puede que se haya descartado o que no pertenezca a tu organización.",
  },
  CONFLICT: {
    title: "La operación ya está en curso",
    detail: "Ya existe una ejecución o revisión con estos datos; espera a que termine.",
  },
  RATE_LIMITED: {
    title: "Cuota diaria agotada",
    detail: "Se renueva a medianoche. Las ejecuciones en marcha no se ven afectadas.",
  },
  VALIDATION: {
    title: "Datos inválidos",
    detail: "Revisa el formulario e inténtalo de nuevo.",
  },
  UNAVAILABLE: {
    title: "El servicio de datos no responde",
    detail: "Tus datos no se han perdido. Reintenta en unos segundos.",
  },
  UNKNOWN: {
    title: "No se pudo completar la acción",
    detail: "Error inesperado. Reintenta; si persiste, revisa el estado de las ejecuciones.",
  },
};

/**
 * Traduce un código de dominio a copys públicos. `undefined` o códigos fuera de
 * la allowlist devuelven el caso genérico (nunca se filtra texto del servidor).
 */
export function describeActionError(code: string | undefined | null): ActionErrorCopy {
  if (code !== null && code !== undefined && code in GENERIC) {
    return GENERIC[code as PublicErrorCode];
  }
  return GENERIC.UNKNOWN;
}

/** Login genérico (REG-48): nunca revela si el correo existe. */
export const LOGIN_ERROR: ActionErrorCopy = {
  title: "Credenciales inválidas",
  detail: "Comprueba tu correo y contraseña, o pide acceso al administrador de la organización.",
};

/** Login bloqueado por el limitador de intentos (código RATE_LIMITED). */
export const LOGIN_RATE_LIMITED: ActionErrorCopy = {
  title: "Demasiados intentos de acceso",
  detail: "Espera unos minutos antes de volver a intentar entrar.",
};

/** Nota genérica bajo el campo de contraseña (sin revelar cuál falló). */
export const LOGIN_FIELD_ERROR = "Comprueba tu correo y contraseña.";

/** Fallo del portapapeles (mockup 05·d): fallback manual Ctrl+C / ⌘C. */
export const CLIPBOARD_ERROR: ActionErrorCopy = {
  title: "No se pudo copiar automáticamente",
  detail: "El navegador bloqueó el portapapeles. Selecciona el texto y cópialo con Ctrl+C / ⌘C.",
};
