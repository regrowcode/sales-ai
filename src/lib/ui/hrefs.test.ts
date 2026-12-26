import { describe, expect, it } from "vitest";
import {
  PROSPECT_FILTER_LABELS,
  RUN_FILTERS,
  RUN_FILTER_LABELS,
  dashboardHref,
  normalizeSearch,
  parseDashboardParams,
  prospectHref,
  runsTotalKpiLabel,
} from "./hrefs";

describe("parseDashboardParams", () => {
  it("devuelve valores por defecto sin searchParams", () => {
    expect(parseDashboardParams({})).toEqual({
      tab: "prospectos",
      page: 1,
      estado: "todos",
      runFilter: "todas",
      q: "",
    });
  });

  it("normaliza pestaña, página, filtros y búsqueda", () => {
    expect(
      parseDashboardParams({
        tab: "ejecuciones",
        page: "3",
        estado: "scored",
        filtro: "errores",
        q: " nebula ",
      }),
    ).toEqual({ tab: "ejecuciones", page: 3, estado: "scored", runFilter: "errores", q: "nebula" });
  });

  it("rechaza valores fuera de la allowlist sin romper", () => {
    expect(parseDashboardParams({ tab: "x", estado: "DROP TABLE", page: "-2", filtro: "all" })).toEqual({
      tab: "prospectos",
      page: 1,
      estado: "todos",
      runFilter: "todas",
      q: "",
    });
  });

  it("toma el primer valor cuando el framework entrega arrays", () => {
    expect(parseDashboardParams({ page: ["7", "2"] })).toMatchObject({ page: 7 });
  });
});

describe("dashboardHref", () => {
  it("omite parámetros con valor por defecto", () => {
    expect(
      dashboardHref({ tab: "prospectos", page: 1, estado: "todos", runFilter: "todas", q: "" }),
    ).toBe("/dashboard");
  });

  it("conserva pestaña, filtros y página al navegar", () => {
    expect(dashboardHref({ tab: "prospectos", page: 2, estado: "pending_review" })).toBe(
      "/dashboard?estado=pending_review&page=2",
    );
    expect(dashboardHref({ tab: "ejecuciones" })).toBe("/dashboard?tab=ejecuciones");
    expect(dashboardHref({ tab: "ejecuciones", runFilter: "completadas" })).toBe(
      "/dashboard?filtro=completadas&tab=ejecuciones",
    );
  });

  it("codifica la búsqueda de forma segura", () => {
    expect(dashboardHref({ tab: "prospectos", q: "a&b=c" })).toBe("/dashboard?q=a%26b%3Dc");
  });

  it("mantiene el filtro de runs con la paginación", () => {
    expect(dashboardHref({ tab: "ejecuciones", page: 5, runFilter: "errores" })).toBe(
      "/dashboard?filtro=errores&page=5&tab=ejecuciones",
    );
  });
});

describe("normalizeSearch", () => {
  it("recorta y limita la longitud", () => {
    expect(normalizeSearch("  x  ")).toBe("x");
    expect(normalizeSearch("y".repeat(500))).toHaveLength(200);
  });
});

describe("prospectHref", () => {
  it("codifica el id", () => {
    expect(prospectHref("3f2a91c4-7b52-4c1e-9d64-a1b2c3d4e5f6")).toBe(
      "/dashboard/prospectos/3f2a91c4-7b52-4c1e-9d64-a1b2c3d4e5f6",
    );
  });
});

describe("PROSPECT_FILTER_LABELS", () => {
  it("es español y coincide con el mockup", () => {
    expect(PROSPECT_FILTER_LABELS.todos).toBe("Todos");
    expect(PROSPECT_FILTER_LABELS.pending_review).toBe("Por revisar");
  });
});

describe("runsTotalKpiLabel (criterio QA: total filtrado con etiqueta inequívoca)", () => {
  it("sin filtro dice «Ejecuciones totales» (el total es el real de la organización)", () => {
    expect(runsTotalKpiLabel("todas")).toBe("Ejecuciones totales");
  });

  it("con filtro usa la etiqueta inequívoca del filtro activo", () => {
    expect(runsTotalKpiLabel("completadas")).toBe("Ejecuciones completadas");
    expect(runsTotalKpiLabel("errores")).toBe("Ejecuciones con errores");
  });

  it("cubre exactamente los filtros del contrato, sin caídas", () => {
    for (const filter of RUN_FILTERS) {
      expect(runsTotalKpiLabel(filter).length).toBeGreaterThan(0);
      expect(RUN_FILTER_LABELS[filter].length).toBeGreaterThan(0);
    }
    // La versión defectuosa devolvía siempre «Ejecuciones totales»:
    // estas dos aserciones fallarían contra ella.
    expect(runsTotalKpiLabel("completadas")).not.toBe("Ejecuciones totales");
    expect(runsTotalKpiLabel("errores")).not.toBe("Ejecuciones totales");
  });
});
