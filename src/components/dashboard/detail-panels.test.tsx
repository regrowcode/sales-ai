// @vitest-environment jsdom
/**
 * Tests de los paneles del detalle (mockup 04·a–04·d): desglose explicable con
 * criterios logrados y no logrados, hallazgos con cita segura (hecho ≠
 * hipótesis) y enlaces externos solo con http(s).
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HYPOTHESIS, type Finding } from "@/lib/analysis/rules";
import { ScoreBreakdown } from "./detail/score-breakdown";
import { FindingsList } from "./detail/findings-list";

afterEach(() => cleanup());

const REASONS = [
  { signal: "intent", reason: "Búsqueda explícita de socio white-label de desarrollo web.", points: 40, evidenceId: "e1" },
  { signal: "fit", reason: "Agencia digital en España: encaje con el segmento experimental.", points: 30, evidenceId: "e2" },
  { signal: "evidence", reason: "Al menos un hecho con cita, URL y fecha de Hunter.", points: 20, evidenceId: "e1" },
];

describe("ScoreBreakdown", () => {
  it("muestra puntos ganados y máximos no logrados (50/100 bajo umbral)", () => {
    render(<ScoreBreakdown scoreReasons={REASONS.slice(0, 2).concat(REASONS[2])} score={90} scoreVersion="reg50-v1" />);
    expect(screen.getByText("+40")).toBeTruthy();
    expect(screen.getByText("+30")).toBeTruthy();
    expect(screen.getByText("0/10")).toBeTruthy(); // vía de contacto no lograda
    expect(screen.getByText("90/100")).toBeTruthy();
  });

  it("marca el total bajo el umbral con aviso", () => {
    render(<ScoreBreakdown scoreReasons={REASONS} score={50} scoreVersion="reg50-v1" />);
    expect(screen.getByText(/no alcanza el umbral/i)).toBeTruthy();
    expect(screen.getByText("50/100")).toBeTruthy();
  });

  it("sin puntuación muestra el estado pendiente (04·d)", () => {
    render(<ScoreBreakdown scoreReasons={[]} score={null} scoreVersion="reg50-v1" />);
    expect(screen.getByText("Todavía no hay puntuación")).toBeTruthy();
    expect(screen.getByText(/intención 40 · encaje 30 · evidencia 20 · vía de contacto 10/i)).toBeTruthy();
    expect(screen.getByText(/el análisis es idempotente/i)).toBeTruthy();
  });
});

const FACT = {
  kind: "fact" as const,
  signal: "intent" as const,
  claim: "Busca un socio white-label para desarrollo web, declarado en su propia página de partners.",
  evidence: {
    id: "e5d0a1f6-7b52-4c1e-9d64-a1b2c3d4e5f6",
    sourceUrl: "https://nebula.hunter.example/partners",
    observedAt: "2026-12-21T08:41:00Z",
    quote: "Ficha sintética: buscamos un socio white-label para desarrollo web.",
  },
};

const HYPOTHESIS_FINDING: Finding = {
  kind: "hypothesis",
  claim: HYPOTHESIS,
  evidence: FACT.evidence,
};

describe("FindingsList", () => {
  it("distingue hecho de hipótesis con badge y cita literal", () => {
    render(
      <FindingsList
        findings={[FACT, HYPOTHESIS_FINDING]}
        evidences={[{ id: FACT.evidence.id, confidence: 0.92 }]}
      />,
    );
    expect(screen.getAllByText("Hecho").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Hipótesis").length).toBeGreaterThan(0);
    // El hecho y la hipótesis citan la misma fuente: la cita aparece dos veces.
    expect(screen.getAllByText(/“Ficha sintética: buscamos un socio white-label para desarrollo web\.”/)).toHaveLength(2);
    // La confianza se resuelve por id de evidencia: el hecho y la hipótesis
    // comparten fuente, así que el valor aparece junto a ambos.
    expect(screen.getAllByText("Confianza 0,92")).toHaveLength(2);
    expect(screen.getByText(/inferencia comercial derivada del encaje/i)).toBeTruthy();
  });

  it("enlaza solo fuentes http(s) seguras", () => {
    render(
      <FindingsList
        findings={[
          FACT,
          {
            ...FACT,
            evidence: { ...FACT.evidence, sourceUrl: "javascript:alert(1)" },
          },
        ]}
        evidences={[]}
      />,
    );
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://nebula.hunter.example/partners");
    // La fuente peligrosa se muestra como texto, nunca como enlace.
    expect(document.body.textContent).not.toContain("javascript:alert(1)");
  });

  it("estado vacío con CTA opcional de análisis", () => {
    render(<FindingsList findings={[]} evidences={[]} emptyAction={<button type="button">Analizar ahora</button>} />);
    expect(screen.getByText("Sin hallazgos todavía")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Analizar ahora" })).toBeTruthy();
  });
});
