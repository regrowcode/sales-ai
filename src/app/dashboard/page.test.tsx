// @vitest-environment jsdom
/**
 * Prueba focal del KPI de ejecuciones (ajuste QA confirmado por el usuario):
 * las TRES etiquetas exactas —«Ejecuciones totales», «Ejecuciones
 * completadas», «Ejecuciones con errores»— y el VALOR real del contrato:
 * el total filtrado COMPLETO (pageInfo.total), nunca las filas de la
 * página actual (items.length) ni el pageSize. Se prueba con total > pageSize
 * y con la página final de una sola tanda de filas.
 *
 * El backend y las Server Actions van simulados: sin red, sin datos reales.
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "./page";

// Los fixtures viven en vi.hoisted: los factories de vi.mock se evalúan
// antes que el resto del módulo.
const { viewer, summary, TOTALS, PAGE_SIZE, runItem } = vi.hoisted(() => {
  const viewer = {
    summary: {
      userId: "u1",
      email: "d.herrera@regrowcode.com",
      name: "Daniel Herrera",
      organizationId: "11111111-1111-1111-1111-111111111111",
      organizationName: "Regrowcode (ficticia)",
      role: "owner" as const,
    },
    userId: "u1",
    organizationId: "11111111-1111-1111-1111-111111111111",
    role: "owner" as const,
    db: {},
  };
  const summary = {
    totalProspects: 47,
    pendingDrafts: 3,
    averageScore: 74,
    scoredWindow: 12,
    estimatedCostToday: 0.84,
  };
  /** Totales por filtro del contrato simulado: all=47, completed=47, failed=9. */
  const TOTALS: Record<string, number> = { all: 47, completed: 47, failed: 9 };
  const PAGE_SIZE = 20;
  const runItem = (index: number, status: "completed" | "failed" | "partial" = "completed") => ({
    id: `10000000-0000-0000-0000-0000000000${String(index).padStart(2, "0")}`,
    status,
    campaignId: "aaaaaaaa-0000-0000-0000-000000000001",
    campaignName: "Agencias digitales ES",
    startedAt: "2026-12-21T08:38:00Z",
    finishedAt: "2026-12-21T08:52:00Z",
    totalFound: 3,
    totalScored: 3,
    costEstimate: 0,
    errorCode: null,
    createdAt: "2026-12-21T08:38:00Z",
  });
  return { viewer, summary, TOTALS, PAGE_SIZE, runItem };
});

vi.mock("@/lib/dashboard/server", () => ({
  requireViewer: vi.fn(async () => viewer),
  getViewer: vi.fn(async () => viewer),
  getDashboardSummary: vi.fn(async () => summary),
  getCampaigns: vi.fn(async () => []),
  getProspectList: vi.fn(async () => ({
    items: [],
    pageInfo: { page: 1, pageSize: PAGE_SIZE, total: 47, pageCount: 3, hasPrev: false, hasNext: true },
  })),
  getRunList: vi.fn(async (_viewer: unknown, query: { status?: string; page?: number | string }) => {
    const total = TOTALS[query.status ?? "all"] ?? 47;
    const page = Number(query.page ?? 1);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const rowsInPage = page < pageCount ? PAGE_SIZE : total - PAGE_SIZE * (pageCount - 1);
    return {
      items: Array.from({ length: rowsInPage }, (_unused, index) => runItem(index + 1)),
      pageInfo: { page, pageSize: PAGE_SIZE, total, pageCount, hasPrev: page > 1, hasNext: page < pageCount },
    };
  }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  login: vi.fn(),
  logout: vi.fn(),
  runProspectSearch: vi.fn(),
  analyzeProspect: vi.fn(),
  reviewDraft: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

async function renderRunsTab(searchParams: Record<string, string>) {
  const element = await DashboardPage({ searchParams: Promise.resolve(searchParams) });
  render(element);
}

/** Tarjeta del KPI de ejecuciones: etiqueta + valor juntos. */
function runsKpiCard(): HTMLElement | null {
  return screen
    .getByText(/^(ejecuciones totales|ejecuciones completadas|ejecuciones con errores)$/i)
    .closest("div");
}

afterEach(() => {
  cleanup();
});

describe("KPI de ejecuciones · etiquetas confirmadas y total filtrado COMPLETO", () => {
  it("sin filtro: «Ejecuciones totales» con el total real (47), no las 20 filas de la página", async () => {
    await renderRunsTab({ tab: "ejecuciones" });
    await waitFor(() => expect(screen.getByText("Ejecuciones totales")).toBeTruthy());
    const card = runsKpiCard();
    expect(card).not.toBeNull();
    // Total filtrado COMPLETO del contrato, no items.length (20 en página 1)
    // ni pageSize (20): con total > pageSize debe verse 47.
    expect(card?.textContent).toContain("47");
    expect(card?.textContent).not.toMatch(/\b20\b/);
  });

  it("completadas, página final de 7 filas: «Ejecuciones completadas» con 47, no 7", async () => {
    await renderRunsTab({ tab: "ejecuciones", filtro: "completadas", page: "3" });
    await waitFor(() => expect(screen.getByText("Ejecuciones completadas")).toBeTruthy());
    const card = runsKpiCard();
    // La página 3 solo muestra 7 filas (47 - 2·20): el KPI es el TOTAL
    // filtrado completo (47), nunca las filas visibles de la página.
    expect(card?.textContent).toContain("47");
    expect(card?.textContent).not.toMatch(/\b7\b/);
    // La paginación confirma el mismo total real bajo el filtro.
    expect(screen.getByText(/mostrando 41–47 de 47/i)).toBeTruthy();
  });

  it("con errores: «Ejecuciones con errores» con el total del filtro (9)", async () => {
    await renderRunsTab({ tab: "ejecuciones", filtro: "errores" });
    await waitFor(() => expect(screen.getByText("Ejecuciones con errores")).toBeTruthy());
    const card = runsKpiCard();
    expect(card?.textContent).toContain("9");
    // Etiqueta exacta confirmada: la versión defectuosa («Ejecuciones
    // totales» con filtro activo) haría fallar esta aserción.
    expect(screen.queryByText("Ejecuciones totales")).toBeNull();
  });

  it("las tres etiquetas exactas del usuario, una por filtro", async () => {
    const cases = [
      [{ tab: "ejecuciones" }, "Ejecuciones totales"],
      [{ tab: "ejecuciones", filtro: "completadas" }, "Ejecuciones completadas"],
      [{ tab: "ejecuciones", filtro: "errores" }, "Ejecuciones con errores"],
    ] as const;
    for (const [searchParams, etiqueta] of cases) {
      cleanup();
      await renderRunsTab(searchParams);
      expect(screen.getByText(etiqueta)).toBeTruthy();
    }
  });
});
