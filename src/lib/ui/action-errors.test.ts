import { describe, expect, it } from "vitest";
import { CLIPBOARD_ERROR, LOGIN_ERROR, describeActionError } from "./action-errors";

describe("describeActionError", () => {
  it("traduce códigos de la allowlist a copys públicos", () => {
    expect(describeActionError("RATE_LIMITED")).toMatchObject({ title: "Cuota diaria agotada" });
    expect(describeActionError("CONFLICT").title).toBe("La operación ya está en curso");
    expect(describeActionError("UNAVAILABLE").detail).toContain("no se han perdido");
    expect(describeActionError("UNAUTHORIZED").title).toBe("Tu sesión ha caducado");
  });

  it("nunca expone códigos fuera de la allowlist ni textos del servidor", () => {
    const copy = describeActionError("DROP TABLE users; SELECT 1");
    expect(copy.title).toBe("No se pudo completar la acción");
    expect(describeActionError(undefined).title).toBe("No se pudo completar la acción");
    expect(describeActionError(null).title).toBe("No se pudo completar la acción");
  });

  it("no copia detalles técnicos en ningún caso", () => {
    for (const code of ["FORBIDDEN", "NOT_FOUND", "VALIDATION", "UNKNOWN", "extraño"]) {
      const { title, detail } = describeActionError(code);
      expect(title.length).toBeGreaterThan(0);
      expect(detail.length).toBeGreaterThan(0);
      expect(detail).not.toMatch(/SQL|password|token|JWT/iu);
    }
  });

  it("login: mensaje genérico sin revelar si el correo existe", () => {
    expect(LOGIN_ERROR.title).toBe("Credenciales inválidas");
    expect(LOGIN_ERROR.detail).not.toMatch(/correo no existe|usuario desconocido/iu);
    expect(CLIPBOARD_ERROR.detail).toContain("Ctrl+C");
  });
});
