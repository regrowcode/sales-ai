/**
 * URLs seguras para enlaces externos (defensa en profundidad): el backend ya
 * valida las fuentes, pero el UI nunca renderiza <a href> con esquemas
 * peligrosos (javascript:, data:). Solo se enlaza http(s) absoluto.
 */

const SAFE_URL = /^https?:\/\/[^\s]*$/iu;

export function isSafeExternalUrl(url: string): boolean {
  return SAFE_URL.test(url) && url.length <= 2048;
}

/** Etiqueta legible de una URL fuente: host + ruta, sin esquema. */
export function urlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/u, "");
    return `${parsed.hostname.replace(/^www\./u, "")}${path}`;
  } catch {
    return url;
  }
}
