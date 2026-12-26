// @vitest-environment jsdom
/**
 * Tests del botón «Analizar» (criterio QA): resultado y error visibles y
 * anunciados EN LÍNEA (role=status / role=alert), sin perder el foco (el
 * elemento permanece montado durante router.refresh()) y con reintento.
 * Variantes compacta (celda/tarjeta) y extendida (detalle).
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyzeButton } from "./analyze-button";
import { analyzeProspect } from "@/lib/dashboard/actions";

const replace = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  analyzeProspect: vi.fn(),
}));

const analyzeMock = vi.mocked(analyzeProspect);
const PROSPECT = "e2c8f571-7b52-4c1e-9d64-a1b2c3d4e5f7";

function ok(score: number | null, draftId: string | null = null) {
  return {
    ok: true as const,
    data: {
      analysisId: "a1",
      prospectId: PROSPECT,
      status: "scored" as const,
      score,
      scoreReasons: [],
      findings: [],
      draftId,
      provenance: "synthetic" as const,
      scoreVersion: "reg50-v1",
      errorCode: null,
    },
  };
}

beforeEach(() => {
  analyzeMock.mockReset();
  refresh.mockReset();
  replace.mockReset();
  vi.stubGlobal("crypto", { randomUUID: () => "1b0f-uuid-fijo-de-test-0001" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AnalyzeButton · compacta (celda de tabla)", () => {
  it("muestra el botón Analizar para la fila analizable", () => {
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    expect(screen.getByRole("button", { name: "Analizar Faro Estudio Digital" })).toBeEnabled();
  });

  it("renderiza el enlace al detalle cuando la fila no es analizable", () => {
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable={false} compact />);
    const link = screen.getByRole("link", { name: "Ver detalle de Nébula" });
    expect(link).toHaveAttribute("href", `/dashboard/prospectos/${PROSPECT}`);
  });

  it("en tarjeta móvil no duplica el enlace de la tarjeta (render nulo)", () => {
    const { container } = render(
      <AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable={false} compact context="card" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("resultado visible y anunciado (role=status) SIN perder el foco", async () => {
    analyzeMock.mockResolvedValue(ok(90, "99999999-0000-0000-0000-000000000001"));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    const button = screen.getByRole("button", { name: "Analizar Faro Estudio Digital" });
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    // Resultado visible en línea (no solo toast) y con la puntuación real.
    expect(screen.getByText(/análisis completado — puntuación 90\/100/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /ver detalle/i })).toHaveAttribute(
      "href",
      `/dashboard/prospectos/${PROSPECT}`,
    );
    // El botón sigue montado y con el foco: router.refresh() no lo desmonta.
    expect(screen.getByRole("button", { name: /analizar/i })).toBeEnabled();
    expect(document.activeElement).toBe(button);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("REGRESIÓN · 50/100 sin borrador: sugiere resultado/evidencias, jamás el borrador", async () => {
    // 50 < umbral 70: reg50 NO genera borrador y el contrato lo confirma
    // con draftId null. La versión defectuosa invitaba a «revisar borrador».
    analyzeMock.mockResolvedValue(ok(50, null));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Binaria Agencia" analyzable compact />);
    const button = screen.getByRole("button", { name: "Analizar Binaria Agencia" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    const status = screen.getByRole("status");
    // Anuncio con la puntuación real y sugerencia de resultado/evidencias.
    expect(status.textContent).toMatch(/análisis completado — puntuación 50\/100/i);
    expect(status.textContent).toMatch(/revisa el resultado y las evidencias en el detalle/i);
    // La existencia del borrador NO se infiere del score.
    expect(status.textContent).not.toMatch(/borrador/i);
    // Foco estable y botón operativo tras el resultado.
    expect(document.activeElement).toBe(button);
    expect(button).toBeEnabled();
  });

  it("REGRESIÓN · score alto sin draftId tampoco menciona borrador (no inferir por score)", async () => {
    // Incluso con 100/100, sin draftId del contrato no se afirma borrador.
    analyzeMock.mockResolvedValue(ok(100, null));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable compact />);
    fireEvent.click(screen.getByRole("button", { name: "Analizar Nébula" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByRole("status").textContent).not.toMatch(/borrador/i);
    expect(screen.getByRole("status").textContent).toMatch(/revisa el resultado y las evidencias/i);
  });

  it("menciona el borrador SOLO cuando el contrato confirma su existencia (draftId)", async () => {
    analyzeMock.mockResolvedValue(ok(90, "99999999-0000-0000-0000-000000000001"));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable compact />);
    fireEvent.click(screen.getByRole("button", { name: "Analizar Nébula" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByRole("status").textContent).toMatch(/revisa hallazgos y borrador en el detalle/i);
  });

  it("score null: anuncia pendiente sin evidencia (mockup 04·d)", async () => {
    analyzeMock.mockResolvedValue(ok(null));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    fireEvent.click(screen.getByRole("button", { name: "Analizar Faro Estudio Digital" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByText(/sin evidencia suficiente/i)).toBeTruthy();
  });

  it("error visible y anunciado (role=alert) con reintento y foco estable", async () => {
    analyzeMock.mockResolvedValueOnce({ ok: false, code: "RATE_LIMITED" });
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    const button = screen.getByRole("button", { name: "Analizar Faro Estudio Digital" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText(/cuota diaria agotada/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/429|too many/i);
    // Reintento: el MISMO botón cambia de etiqueta y conserva el foco.
    const retry = screen.getByRole("button", { name: /reintentar análisis de faro estudio digital/i });
    expect(retry).toBeEnabled();
    expect(document.activeElement).toBe(retry);
    analyzeMock.mockResolvedValue(ok(50));
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  });

  it("protege el doble clic mientras pending (guard sin disabled, foco estable)", async () => {
    let release!: (value: ReturnType<typeof ok>) => void;
    analyzeMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    const button = screen.getByRole("button", { name: "Analizar Faro Estudio Digital" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: "Analizando" })).toBeTruthy());
    expect(button).toBeEnabled(); // nunca disabled: el foco no se pierde
    fireEvent.click(button);
    expect(analyzeMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    release(ok(90));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  });

  it("redirige a /acceso cuando la sesión ha caducado (UNAUTHORIZED)", async () => {
    analyzeMock.mockResolvedValue({ ok: false, code: "UNAUTHORIZED" });
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Faro Estudio Digital" analyzable compact />);
    fireEvent.click(screen.getByRole("button", { name: "Analizar Faro Estudio Digital" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/acceso"));
  });
});

describe("AnalyzeButton · extendida (cabecera del detalle)", () => {
  it("etiqueta según estado previo del análisis", () => {
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable analyzed />);
    expect(screen.getByRole("button", { name: /volver a analizar/i })).toBeEnabled();
  });

  it("resultado y error en línea bajo el botón", async () => {
    analyzeMock.mockResolvedValueOnce({ ok: false, code: "CONFLICT" });
    render(<AnalyzeButton prospectId={PROSPECT} prospectName="Nébula" analyzable />);
    fireEvent.click(screen.getByRole("button", { name: /analizar ahora/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText(/la operación ya está en curso/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /reintentar análisis/i })).toBeEnabled();
  });
});
