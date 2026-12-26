// @vitest-environment jsdom
/**
 * Tests del toast (tokens.md §6): aria-live, auto-hide de 4 s y cierre manual.
 */

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toast, useToast } from "./toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("useToast", () => {
  it("muestra el aviso y lo oculta tras 4 s", () => {
    const { result } = renderHook(() => useToast());
    expect(result.current.toast).toBeNull();
    act(() => {
      result.current.show({ tone: "success", title: "Borrador copiado al portapapeles" });
    });
    expect(result.current.toast?.title).toBe("Borrador copiado al portapapeles");
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(result.current.toast).toBeNull();
  });

  it("un aviso nuevo sustituye al anterior y reinicia el temporizador", () => {
    const { result } = renderHook(() => useToast());
    act(() => {
      result.current.show({ tone: "success", title: "Primero" });
    });
    act(() => {
      vi.advanceTimersByTime(2_500);
    });
    act(() => {
      result.current.show({ tone: "error", title: "Segundo" });
    });
    act(() => {
      vi.advanceTimersByTime(2_500);
    });
    expect(result.current.toast?.title).toBe("Segundo");
    act(() => {
      vi.advanceTimersByTime(1_600);
    });
    expect(result.current.toast).toBeNull();
  });

  it("dismiss cierra inmediatamente", () => {
    const { result } = renderHook(() => useToast());
    act(() => {
      result.current.show({ tone: "error", title: "Fallo" });
    });
    act(() => {
      result.current.dismiss();
    });
    expect(result.current.toast).toBeNull();
  });
});

describe("Toast", () => {
  function ToastHarness() {
    const { toast, show, dismiss } = useToast();
    return (
      <>
        <button type="button" onClick={() => show({ tone: "success", title: "Borrador copiado al portapapeles", detail: "Pégalo en tu correo y envíalo manualmente." })}>
          mostrar
        </button>
        <Toast toast={toast} onDismiss={dismiss} />
      </>
    );
  }

  it("anuncia el aviso en un live region accesible y permite cerrarlo", () => {
    render(<ToastHarness />);
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "mostrar" }));
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("Borrador copiado al portapapeles")).toBeTruthy();
    expect(screen.getByText(/pégalo en tu correo/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("no renderiza nada sin aviso", () => {
    const { container } = render(<Toast toast={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
