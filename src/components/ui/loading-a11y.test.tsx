// @vitest-environment jsdom
/**
 * Tests de accesibilidad de los estados de carga (criterio QA): UN único
 * anuncio (role="status" + aria-live) y skeletons decorativos (aria-hidden)
 * en /dashboard y en el detalle.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import DashboardLoading from "@/app/dashboard/loading";
import ProspectDetailLoading from "@/app/dashboard/prospectos/[id]/loading";

afterEach(() => cleanup());

describe("DashboardLoading", () => {
  it("anuncia la carga UNA sola vez en un live region", () => {
    render(<DashboardLoading />);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveAttribute("aria-live", "polite");
    expect(statuses[0].textContent).toMatch(/cargando el panel/i);
  });

  it("marca todos los skeletons como decorativos", () => {
    render(<DashboardLoading />);
    // Las consultas de rol respetan aria-hidden: nada de botones/enlaces
    // falsos en el árbol accesible, solo el anuncio.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});

describe("ProspectDetailLoading", () => {
  it("anuncia la carga UNA sola vez en un live region", () => {
    render(<ProspectDetailLoading />);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveAttribute("aria-live", "polite");
    expect(statuses[0].textContent).toMatch(/cargando el detalle/i);
  });

  it("no expone skeletons a lectores de pantalla", () => {
    render(<ProspectDetailLoading />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
