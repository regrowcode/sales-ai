/**
 * Copys de códigos de error de ejecución (mockup 03): texto corto y humano,
 * nunca detalle técnico del servidor. Allowlist; códigos desconocidos usan
 * el caso genérico.
 */

const DETAILS: Record<string, string> = {
  RATE_LIMITED: "Cuota del proveedor alcanzada; se conservaron los resultados parciales.",
  ANALYSIS_PROVIDER_FAILED: "El proveedor de análisis falló; los prospectos existentes no se perdieron.",
  ANALYSIS_TIMEOUT: "El análisis agotó su plazo; puedes reintentarlo con una nueva ejecución.",
  ANALYSIS_INVALID_OUTPUT: "La respuesta del análisis no era válida; no se escribió puntuación.",
  ANALYSIS_PERSIST_FAILED: "No se pudo confirmar el análisis; reintentar usa una clave nueva.",
  SEARCH_TIMEOUT: "La búsqueda agotó su plazo; puedes reintentarla.",
  SEARCH_PROVIDER_FAILED: "El proveedor de búsqueda falló; puedes reintentarla.",
  SEARCH_INVALID_RESULTS: "Resultados inválidos del proveedor; se descartaron sin escribir datos.",
  SEARCH_PERSIST_FAILED: "No se pudo guardar el lote; la ejecución quedó marcada como fallida.",
};

export function runErrorDetail(code: string): string {
  return DETAILS[code] ?? "La ejecución terminó con un error controlado; puedes reintentarla.";
}
