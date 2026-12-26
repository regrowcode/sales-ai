import { describe, expect, it } from "vitest";
import {
  formatConfidence,
  formatDateEs,
  formatDuration,
  formatEuros,
  formatStamp,
  formatTimeEs,
  initials,
  shortId,
} from "./format";

// Mediodía UTC del lunes 21 dic 2026 → mismo día de calendario en Madrid.
const NOW = "2026-12-21T12:00:00Z";

describe("formatDateEs", () => {
  it("formatea fecha larga en español", () => {
    expect(formatDateEs("2026-12-18T09:41:00Z")).toBe("18 dic 2026");
  });

  it("convierte a la zona de visualización (Madrid)", () => {
    // 23:30 UTC del día 20 → ya es 21 dic a las 00:30 en Madrid.
    expect(formatDateEs("2026-12-20T23:30:00Z")).toBe("21 dic 2026");
  });

  it("rechaza fechas inválidas", () => {
    expect(() => formatDateEs("no-es-fecha")).toThrow("fecha inválida");
  });
});

describe("formatTimeEs", () => {
  it("usa hora 24 h con ceros", () => {
    expect(formatTimeEs("2026-12-21T08:41:00Z")).toBe("09:41");
  });
});

describe("formatStamp", () => {
  it("marca el mismo día como hoy", () => {
    expect(formatStamp("2026-12-21T08:41:00Z", NOW)).toBe("hoy 09:41");
  });

  it("marca el día anterior como ayer", () => {
    expect(formatStamp("2026-12-20T17:20:00Z", NOW)).toBe("ayer 18:20");
  });

  it("usa fecha corta dentro del mismo año", () => {
    expect(formatStamp("2026-12-18T15:34:00Z", NOW)).toBe("18 dic · 16:34");
  });

  it("incluye el año en fechas de otro año (incluye 1 de enero sin padding)", () => {
    expect(formatStamp("2027-01-01T02:00:00Z", NOW)).toBe("1 ene 2027 · 03:00");
  });

  it("no padece con días y meses de un dígito en la víspera", () => {
    // Víspera del 1 mar 2027 (Madrid): 28 feb a las 13:00, claves sin padding deben empatar.
    const march = "2027-03-01T12:00:00Z";
    expect(formatStamp("2027-02-28T12:00:00Z", march)).toBe("ayer 13:00");
  });
});

describe("formatDuration", () => {
  it("redondea a minutos con mínimo de 1", () => {
    expect(formatDuration("2026-12-21T08:38:00Z", "2026-12-21T08:52:00Z")).toBe("14 min");
    expect(formatDuration("2026-12-21T08:52:00Z", "2026-12-21T08:52:10Z")).toBe("1 min");
    expect(formatDuration("2026-12-21T08:38:00Z", "2026-12-21T08:52:29Z")).toBe("14 min");
  });

  it("expresa horas cuando supera 60 minutos", () => {
    expect(formatDuration("2026-12-21T08:00:00Z", "2026-12-21T09:30:00Z")).toBe("1 h 30 min");
  });
});

describe("formatEuros", () => {
  it("usa coma decimal y prefijo de euro", () => {
    expect(formatEuros(0.42)).toBe("€0,42");
    expect(formatEuros(0)).toBe("€0,00");
    expect(formatEuros(2)).toBe("€2,00");
  });

  it("rechaza importes inválidos", () => {
    expect(() => formatEuros(-1)).toThrow("importe inválido");
    expect(() => formatEuros(Number.NaN)).toThrow("importe inválido");
  });
});

describe("formatConfidence", () => {
  it("usa coma decimal", () => {
    expect(formatConfidence(0.92)).toBe("0,92");
  });
});

describe("initials", () => {
  it("toma la primera letra de las dos primeras palabras", () => {
    expect(initials("Nébula Digital Studio")).toBe("ND");
    expect(initials("Marea Creativa")).toBe("MC");
  });

  it("cae a la segunda letra con una sola palabra", () => {
    expect(initials("Quantic")).toBe("QU");
  });

  it("ignora tokens sin letras y nunca devuelve vacío", () => {
    expect(initials("  Studio - 42 ")).toBe("ST");
    expect(initials("42 7 ")).toBe("?");
    expect(initials("   ")).toBe("?");
  });
});

describe("shortId", () => {
  it("recorta el id sin guiones", () => {
    expect(shortId("8C2D91E4-7B52-4C1E-9D64-A1B2C3D4E5F6")).toBe("8c2d91e4");
  });
});
