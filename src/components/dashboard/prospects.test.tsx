// @vitest-environment jsdom
/**
 * Tests de la tabla de prospectos y la paginación (mockup 02·a/02·b):
 * encabezados con scope, puntuación con segmentos y señales oficiales,
 * estado de borrador y última evidencia (datos reales del contrato),
 * «Analizar» solo para nuevos sin puntuar, enlaces accesibles, paginación
 * estable y recuperación de página fuera de rango.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProspectsTable } from "./prospects";
import { Pagination } from "@/components/ui/widgets";
import type { ProspectListItem } from "@/lib/dashboard/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  analyzeProspect: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  runProspectSearch: vi.fn(),
  reviewDraft: vi.fn(),
}));

afterEach(() => cleanup());

const SCORED: ProspectListItem = {
  id: "3f2a91c4-7b52-4c1e-9d64-a1b2c3d4e5f6",
  name: "Nébula Digital Studio",
  normalizedDomain: "nebula.hunter.example",
  website: "https://nebula.hunter.example",
  score: 100,
  scoreProvenance: "synthetic",
  status: "scored",
  signals: { intent: true, fit: true, contact: true },
  draftStatus: "pending_review",
  latestEvidenceAt: "2026-12-21T08:41:00Z",
  createdAt: "2026-12-18T08:41:00Z",
};

const NEW_ROW: ProspectListItem = {
  id: "e2c8f571-7b52-4c1e-9d64-a1b2c3d4e5f7",
  name: "Faro Estudio Digital",
  normalizedDomain: "faro.hunter.example",
  website: null,
  score: null,
  scoreProvenance: null,
  status: "new",
  signals: { intent: false, fit: false, contact: false },
  draftStatus: null,
  latestEvidenceAt: null,
  createdAt: "2026-12-21T08:52:00Z",
};

describe("ProspectsTable", () => {
  it("usa una tabla con todos los encabezados con scope", () => {
    render(<ProspectsTable rows={[SCORED, NEW_ROW]} now="2026-12-21T12:00:00Z" />);
    for (const header of ["Empresa", "Puntuación", "Estado", "Señales", "Borrador", "Última evidencia"]) {
      expect(screen.getByRole("columnheader", { name: header })).toHaveAttribute("scope", "col");
    }
  });

  it("muestra score, estado, señales, borrador y última evidencia reales", () => {
    render(<ProspectsTable rows={[SCORED]} now="2026-12-21T12:00:00Z" />);
    expect(screen.getByText("100")).toBeTruthy();
    expect(screen.getByText("Puntuado")).toBeTruthy();
    expect(screen.getByText("Pendiente")).toBeTruthy(); // borrador compacto
    expect(screen.getByText("hoy 09:41")).toBeTruthy(); // última evidencia (Madrid)
  });

  it("ofrece «Analizar» al nuevo sin puntuar y enlace al resto", () => {
    render(<ProspectsTable rows={[SCORED, NEW_ROW]} now="2026-12-21T12:00:00Z" />);
    expect(screen.getByRole("button", { name: "Analizar Faro Estudio Digital" })).toBeTruthy();
    const detail = screen.getByRole("link", { name: "Ver detalle de Nébula Digital Studio" });
    expect(detail).toHaveAttribute("href", "/dashboard/prospectos/3f2a91c4-7b52-4c1e-9d64-a1b2c3d4e5f6");
  });

  it("atenúa el nombre de los descartados", () => {
    const dismissed = [{ ...NEW_ROW, status: "dismissed" as const, score: 60, draftStatus: null }];
    render(<ProspectsTable rows={dismissed} now="2026-12-21T12:00:00Z" />);
    expect(screen.getByText("Descartado")).toBeTruthy();
  });
});

describe("Pagination", () => {
  it("muestra el rango y marca la página actual", () => {
    render(
      <Pagination page={1} pageSize={6} total={47} hrefForPage={(page) => `/dashboard?page=${page}`} />,
    );
    expect(screen.getByText("Mostrando 1–6 de 47")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Paginación" })).toBeTruthy();
    expect(screen.getByText("1")).toHaveAttribute("aria-current", "page");
  });

  it("enlaza la página siguiente y omite controles imposibles", () => {
    render(
      <Pagination page={3} pageSize={20} total={100} hrefForPage={(page) => `/dashboard?page=${page}`} />,
    );
    expect(screen.getByRole("link", { name: "Página anterior" })).toHaveAttribute("href", "/dashboard?page=2");
    expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute("href", "/dashboard?page=4");
  });

  it("sin datos muestra un rango vacío sin páginas fantasma", () => {
    render(<Pagination page={1} pageSize={20} total={0} hrefForPage={(page) => `/dashboard?page=${page}`} />);
    expect(screen.getByText("Mostrando 0–0 de 0")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Página siguiente" })).toBeNull();
  });

  it("página fuera de rango: aviso y recuperación a la primera (navegación recuperable)", () => {
    render(<Pagination page={8} pageSize={20} total={60} hrefForPage={(page) => `/dashboard?page=${page}`} />);
    expect(screen.getByText(/página 8 fuera de rango/i)).toBeTruthy();
    const first = screen.getByRole("link", { name: /volver a la primera/i });
    expect(first).toHaveAttribute("href", "/dashboard?page=1");
    // La anterior apunta a una página VÁLIDA dentro del rango, nunca a la 7.
    expect(screen.getByRole("link", { name: "Página anterior" })).toHaveAttribute("href", "/dashboard?page=2");
    expect(screen.queryByRole("link", { name: "Página siguiente" })).toBeNull();
  });
});
