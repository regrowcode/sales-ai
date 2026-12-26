// @vitest-environment jsdom
/**
 * Tests de «Iniciar búsqueda» (mockup 02/03/06): habilitación por campaña,
 * clave de idempotencia por intento, deshabilitado durante pending, toasts
 * de éxito/error y redirección a /acceso cuando la sesión ha caducado.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunSearchButton } from "./run-search-button";
import { runProspectSearch } from "@/lib/dashboard/actions";

const replace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  runProspectSearch: vi.fn(),
}));

const runMock = vi.mocked(runProspectSearch);
const CAMPAIGN = "aaaaaaaa-0000-0000-0000-000000000001";

beforeEach(() => {
  runMock.mockReset();
  replace.mockReset();
  vi.stubGlobal("crypto", {
    randomUUID: () => "1b0f-uuid-fijo-de-test-0001",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RunSearchButton", () => {
  it("queda deshabilitado sin campaña activa y no llama a la acción", () => {
    render(<RunSearchButton campaignId={null} disabledReason="Sin campaña activa habilitada" />);
    const button = screen.getByRole("button", { name: /iniciar búsqueda/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(runMock).not.toHaveBeenCalled();
  });

  it("llama a la acción con campaignId y una clave de idempotencia apta", async () => {
    runMock.mockResolvedValue({
      ok: true,
      data: { runId: "run-1", status: "completed", totalFound: 3, totalScored: 3, costEstimate: 0, errorCode: null },
    });
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} />);
    fireEvent.click(screen.getByRole("button", { name: /iniciar búsqueda/i }));
    await waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
    const input = runMock.mock.calls[0]?.[0];
    expect(input?.campaignId).toBe(CAMPAIGN);
    expect(input?.idempotencyKey).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u);
    await waitFor(() => expect(screen.getByText("Búsqueda iniciada")).toBeTruthy());
  });

  it("protege el doble clic mientras pending (guard, sin perder el foco)", async () => {
    let release!: (value: {
      ok: true;
      data: { runId: string; status: "completed"; totalFound: number; totalScored: number; costEstimate: number; errorCode: string | null };
    }) => void;
    runMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} />);
    const button = screen.getByRole("button", { name: /iniciar búsqueda/i });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: /iniciando búsqueda/i })).toBeTruthy());
    // Reentrada bloqueada por guard: sigue habilitado (foco estable) y solo
    // llama una vez aunque se repita el clic.
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    release({ ok: true, data: { runId: "r", status: "completed", totalFound: 0, totalScored: 0, costEstimate: 0, errorCode: null } });
    await waitFor(() => expect(screen.getByRole("button", { name: /iniciar búsqueda/i })).toBeEnabled());
  });

  it("traduce RATE_LIMITED a copys fijos (sin texto del servidor)", async () => {
    runMock.mockResolvedValue({ ok: false, code: "RATE_LIMITED" });
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} />);
    fireEvent.click(screen.getByRole("button", { name: /iniciar búsqueda/i }));
    await waitFor(() => expect(screen.getByText("Cuota diaria agotada")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/429|too many/i);
  });

  it("redirige a /acceso cuando la sesión ha caducado (UNAUTHORIZED)", async () => {
    runMock.mockResolvedValue({ ok: false, code: "UNAUTHORIZED" });
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} />);
    fireEvent.click(screen.getByRole("button", { name: /iniciar búsqueda/i }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/acceso"));
  });

  it("versión iconOnly accesible por aria-label", () => {
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} iconOnly />);
    expect(screen.getByRole("button", { name: "Iniciar búsqueda" })).toBeTruthy();
  });

  it("versión iconOnly respeta una etiqueta alternativa", () => {
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} iconOnly label="Lanzar búsqueda" />);
    expect(screen.getByRole("button", { name: "Lanzar búsqueda" })).toBeTruthy();
  });

  it("acepta una etiqueta alternativa para el CTA de estados vacíos", () => {
    render(<RunSearchButton campaignId={CAMPAIGN} disabledReason={null} label="Iniciar búsqueda" />);
    expect(screen.getByRole("button", { name: "Iniciar búsqueda" })).toBeTruthy();
  });
});
