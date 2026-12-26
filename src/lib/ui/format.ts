/**
 * Utilidades de presentación (REG-51). Puras, sin dependencias de React ni de
 * la capa de datos: se validan con tests unitarios y las usan los Server
 * Components y las islas de cliente.
 *
 * Copys fijos: español, costes en euros con coma decimal (design/tokens.md §8).
 */

/** Zona horaria de visualización del piloto (mercado ES, determinista). */
export const DISPLAY_TZ = "Europe/Madrid";

const MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;

function toDate(iso: string): Date {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`fecha inválida: ${iso}`);
  }
  return date;
}

function parts(iso: string): { year: number; month: number; day: number; minutes: number; hours: number } {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: DISPLAY_TZ,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const map = new Map<string, string>();
  for (const part of fmt.formatToParts(toDate(iso))) {
    map.set(part.type, part.value);
  }
  return {
    year: Number(map.get("year")),
    month: Number(map.get("month")),
    day: Number(map.get("day")),
    hours: Number(map.get("hour")),
    minutes: Number(map.get("minute")),
  };
}

/** "21 dic 2026" — fecha larga de fichas y hallazgos. */
export function formatDateEs(iso: string): string {
  const { year, month, day } = parts(iso);
  return `${day} ${MONTHS_ES[month - 1]} ${year}`;
}

/** "09:41" — hora 24 h en la zona de visualización. */
export function formatTimeEs(iso: string): string {
  const { hours, minutes } = parts(iso);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Día de calendario en la zona de visualización como número ordinal. */
function dayNumber(iso: string): number {
  const { year, month, day } = parts(iso);
  return Math.trunc(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Marca relativa compacta para listas: "hoy 09:41" · "ayer 18:20" ·
 * "20 dic · 18:02" (mismo año) · "20 dic 2024 · 18:02" (otro año).
 */
export function formatStamp(iso: string, now: string = new Date().toISOString()): string {
  const time = formatTimeEs(iso);
  const today = dayNumber(now);
  const stamp = dayNumber(iso);
  if (stamp === today) return `hoy ${time}`;
  if (stamp === today - 1) return `ayer ${time}`;
  const { year, month, day } = parts(iso);
  const monthLabel = `${day} ${MONTHS_ES[month - 1]}`;
  return parts(now).year === year ? `${monthLabel} · ${time}` : `${monthLabel} ${year} · ${time}`;
}

/** Duración redondeada de una ejecución: "14 min". */
export function formatDuration(startIso: string, endIso: string): string {
  const ms = toDate(endIso).getTime() - toDate(startIso).getTime();
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

/** "€0,42" — euros con coma decimal, sin símbolos dependientes del entorno. */
export function formatEuros(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`importe inválido: ${value}`);
  }
  return `€${value.toFixed(2).replace(".", ",")}`;
}

/** "0,92" — confianza con coma decimal. */
export function formatConfidence(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/** Iniciales de empresa para el avatar: "Nébula Digital Studio" → "ND". */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/u)
    .filter((word) => /^\p{L}/u.test(word));
  if (words.length === 0) return "?";
  const first = words[0].charAt(0);
  const second = words.length > 1 ? words[1].charAt(0) : words[0].charAt(1) ?? "";
  return (first + second).toUpperCase();
}

/** Prefijo corto y estable de un id para filas de ejecución: "8c2d91e4". */
export function shortId(id: string): string {
  return id.replace(/-/gu, "").slice(0, 8).toLowerCase();
}
