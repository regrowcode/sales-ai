// @vitest-environment jsdom
/**
 * Tests de componente del formulario de acceso (mockup 01): envío, error
 * GENÉRICO (sin enumeración de usuarios), bloqueo del limitador y estado
 * de verificación. Las Server Actions van simuladas: sin red ni datos.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "./login-form";
import { login } from "@/lib/dashboard/actions";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/dashboard/actions", () => ({
  login: vi.fn(),
}));

const loginMock = vi.mocked(login);

const fill = async () => {
  fireEvent.change(screen.getByLabelText("Correo de trabajo"), {
    target: { value: "d.herrera@regrowcode.com" },
  });
  fireEvent.change(screen.getByLabelText("Contraseña"), {
    target: { value: "secreto-seguro" },
  });
};

beforeEach(() => {
  loginMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("LoginForm", () => {
  it("muestra el botón de acceso sin estado inicial", () => {
    render(<LoginForm />);
    expect(screen.getByRole("button", { name: /entrar al panel/i })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("envía email y contraseña a la acción login", async () => {
    loginMock.mockResolvedValue({ ok: true, data: { userId: "u1", email: null, name: null, redirectTo: "/dashboard" } });
    render(<LoginForm />);
    await fill();
    fireEvent.click(screen.getByRole("button", { name: /entrar al panel/i }));
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(1));
    // Contrato definitivo: sesión corta; no se envía `remember` (el backend
    // lo acepta pero lo ignora, y el UI no promete persistencia larga).
    expect(loginMock).toHaveBeenCalledWith({
      email: "d.herrera@regrowcode.com",
      password: "secreto-seguro",
    });
    // Sin checkbox fantasma: solo correo y contraseña en el formulario.
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("muestra un error GENÉRICO y nunca el texto del servidor", async () => {
    loginMock.mockResolvedValue({ ok: false, code: "FORBIDDEN" });
    render(<LoginForm />);
    await fill();
    fireEvent.click(screen.getByRole("button", { name: /entrar al panel/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText("Credenciales inválidas")).toBeTruthy();
    // Banner y nota de campo: dos textos genéricos, ninguno del servidor.
    expect(screen.getAllByText(/comprueba tu correo y contraseña/i)).toHaveLength(2);
    expect(document.body.textContent).not.toContain("Forbidden");
    expect(screen.getByLabelText("Contraseña")).toHaveAttribute("aria-invalid", "true");
  });

  it("distingue el bloqueo del limitador de intentos (RATE_LIMITED)", async () => {
    loginMock.mockResolvedValue({ ok: false, code: "RATE_LIMITED" });
    render(<LoginForm />);
    await fill();
    fireEvent.click(screen.getByRole("button", { name: /entrar al panel/i }));
    await waitFor(() => expect(screen.getByText("Demasiados intentos de acceso")).toBeTruthy());
    expect(screen.queryByText("Credenciales inválidas")).toBeNull();
  });

  it("muestra «Verificando acceso…» mientras pending", async () => {
    let release!: (value: { ok: false; code: "UNKNOWN" }) => void;
    loginMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    render(<LoginForm />);
    await fill();
    fireEvent.click(screen.getByRole("button", { name: /entrar al panel/i }));
    await waitFor(() => expect(screen.getByText("Verificando acceso…")).toBeTruthy());
    expect(screen.getByLabelText("Correo de trabajo")).toBeDisabled();
    expect(screen.getByLabelText("Contraseña")).toBeDisabled();
    release({ ok: false, code: "UNKNOWN" });
    await waitFor(() => expect(screen.queryByText("Verificando acceso…")).toBeNull());
  });
});
