// @vitest-environment jsdom
/**
 * Tests del panel de borrador (mockup 04·a / 05·a–05·d): prefijo de no envío,
 * copia con portapapeles simulado (éxito y bloqueo con fallback manual),
 * revisión owner-only con protección de doble clic y estados aprobado y
 * rechazado. Ninguna acción envía mensajes.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DraftReviewPanel } from "./draft-review";
import { reviewDraft } from "@/lib/dashboard/actions";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  reviewDraft: vi.fn(),
}));

const reviewDraftMock = vi.mocked(reviewDraft);

const DRAFT = {
  id: "99999999-0000-0000-0000-000000000001",
  status: "pending_review" as const,
  body: "[BORRADOR SINTÉTICO · NO ENVIAR]\nHola, equipo de Nébula:\n¿Os interesa una conversación de 20 minutos?",
  createdAt: "2026-12-21T08:52:00Z",
  updatedAt: "2026-12-21T08:52:00Z",
};

function copyButton() {
  return screen.getByRole("button", { name: /copiar borrador/i });
}

beforeEach(() => {
  reviewDraftMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DraftReviewPanel", () => {
  it("muestra el prefijo de no envío y la nota del MVP", () => {
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    expect(screen.getByText("[BORRADOR SINTÉTICO · NO ENVIAR]")).toBeTruthy();
    expect(screen.getByText(/el mvp no envía mensajes/i)).toBeTruthy();
    expect(screen.getByText(/basado en 3 evidencias citadas/i)).toBeTruthy();
  });

  it("copia el cuerpo completo al portapapeles y anuncia el resultado", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    fireEvent.click(copyButton());
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(DRAFT.body);
    expect(screen.getByText("Borrador copiado al portapapeles")).toBeTruthy();
  });

  it("con portapapeles bloqueado muestra el fallback manual (05·d)", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    fireEvent.click(copyButton());
    // Aviso persistente en el panel + toast de error: ambos genéricos.
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getAllByText("No se pudo copiar automáticamente")).toHaveLength(2);
    expect(screen.getAllByText(/ctrl\+c \/ ⌘c/i)).toHaveLength(2);
    // El botón pasa a modo reintento y la revisión sigue disponible.
    expect(screen.getByRole("button", { name: /reintentar copia/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /aprobar/i })).toBeEnabled();
  });

  it("bloquea la revisión para quien no es owner", () => {
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={2} isOwner={false} />);
    expect(screen.getByRole("button", { name: /aprobar/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /descartar/i })).toBeDisabled();
    expect(copyButton()).toBeEnabled();
    expect(screen.getByText(/solo el owner puede aprobar o descartar/i)).toBeTruthy();
  });

  it("aprueba vía reviewDraft y protege el doble clic", async () => {
    let release!: (value: { ok: true; data: { draftId: string; status: "approved"; provenance: "synthetic" } }) => void;
    reviewDraftMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    const approve = screen.getByRole("button", { name: /aprobar/i });
    fireEvent.click(approve);
    expect(reviewDraftMock).toHaveBeenCalledWith({ draftId: DRAFT.id, decision: "approved" });
    // Mientras pending: ambos botones de revisión deshabilitados (doble clic seguro).
    await waitFor(() => expect(screen.getByRole("button", { name: /descartar/i })).toBeDisabled());
    fireEvent.click(approve);
    expect(reviewDraftMock).toHaveBeenCalledTimes(1);
    release({ ok: true, data: { draftId: DRAFT.id, status: "approved", provenance: "synthetic" } });
    await waitFor(() => expect(screen.getByText("Borrador aprobado")).toBeTruthy());
  });

  it("descarta vía reviewDraft con decisión rejected", async () => {
    reviewDraftMock.mockResolvedValue({
      ok: true,
      data: { draftId: DRAFT.id, status: "rejected", provenance: "synthetic" },
    });
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    fireEvent.click(screen.getByRole("button", { name: /descartar/i }));
    await waitFor(() =>
      expect(reviewDraftMock).toHaveBeenCalledWith({ draftId: DRAFT.id, decision: "rejected" }),
    );
    await waitFor(() => expect(screen.getByText("Borrador descartado")).toBeTruthy());
  });

  it("REGRESIÓN · aprobado (owner): sin Aprobar/Descartar, copia disponible y sin atribución falsa", () => {
    render(
      <DraftReviewPanel
        draft={{ ...DRAFT, status: "approved", updatedAt: "2026-12-21T10:02:00Z" }}
        evidenceCount={3}
        isOwner
        now="2026-12-21T12:00:00Z"
      />,
    );
    expect(screen.getByText(/aprobado hoy/i)).toBeTruthy();
    // Estado terminal: NO se ofrecen decisiones (la versión defectuosa
    // renderizaba Aprobar/Descartar habilitados para el owner).
    expect(screen.queryByRole("button", { name: /^aprobar$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^descartar$/i })).toBeNull();
    expect(reviewDraftMock).not.toHaveBeenCalled();
    // Sin acciones terminales no permitidas (contrato: solo approved|rejected
    // sobre borradores PENDIENTES) y sin Deshacer/Reabrir.
    expect(screen.queryByRole("button", { name: /deshacer/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /reabrir/i })).toBeNull();
    // La copia manual sigue disponible en el estado terminal.
    expect(screen.getByRole("button", { name: /copiar de nuevo/i })).toBeEnabled();
    // Nota de decisión registrada SIN atribuir al visor (el contrato no
    // registra quién revisó).
    expect(screen.queryByText(/por daniel herrera/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bpor (daniel|el owner)\b/iu);
    expect(screen.getByText(/la revisión quedó registrada/i)).toBeTruthy();
  });

  it("REGRESIÓN · rechazado (owner): sin Aprobar/Descartar, copia disponible y sin atribución falsa", () => {
    render(
      <DraftReviewPanel
        draft={{ ...DRAFT, status: "rejected", updatedAt: "2026-12-21T10:10:00Z" }}
        evidenceCount={3}
        isOwner
        now="2026-12-21T12:00:00Z"
      />,
    );
    expect(screen.getByText(/descartado hoy/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^aprobar$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^descartar$/i })).toBeNull();
    expect(reviewDraftMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /deshacer/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /reabrir/i })).toBeNull();
    expect(screen.getByRole("button", { name: /copiar igualmente/i })).toBeEnabled();
    expect(screen.queryByText(/por (daniel|el owner)/i)).toBeNull();
    expect(screen.getByText(/la revisión quedó registrada/i)).toBeTruthy();
  });

  it("traduce un fallo de revisión a copys del código, sin detalle del servidor", async () => {
    reviewDraftMock.mockResolvedValue({ ok: false, code: "CONFLICT" });
    render(<DraftReviewPanel draft={DRAFT} evidenceCount={3} isOwner />);
    fireEvent.click(screen.getByRole("button", { name: /aprobar/i }));
    await waitFor(() => expect(screen.getByText("La operación ya está en curso")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/conflict|error crudo/i);
  });
});
