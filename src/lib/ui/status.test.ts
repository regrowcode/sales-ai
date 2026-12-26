import { describe, expect, it } from "vitest";
import {
  DRAFT_STATUS_LABELS,
  PROSPECT_STATUS_LABELS,
  RUN_STATUS_LABELS,
  criterionValue,
  scoreSegments,
  scoreTier,
  segmentsFromSignals,
} from "./status";

describe("etiquetas de estado", () => {
  it("cubre todos los estados de ejecución", () => {
    expect(RUN_STATUS_LABELS).toEqual({
      queued: "En cola",
      running: "En curso",
      completed: "Completada",
      partial: "Parcial",
      failed: "Fallida",
    });
  });

  it("cubre todos los estados de prospecto y borrador", () => {
    expect(PROSPECT_STATUS_LABELS.scored).toBe("Puntuado");
    expect(PROSPECT_STATUS_LABELS.dismissed).toBe("Descartado");
    expect(DRAFT_STATUS_LABELS.pending_review).toBe("Pendiente de revisión");
    expect(DRAFT_STATUS_LABELS.rejected).toBe("Rechazado");
  });
});

describe("scoreTier", () => {
  it("es acento en y por encima del umbral 70", () => {
    expect(scoreTier(70)).toBe("accent");
    expect(scoreTier(100)).toBe("accent");
  });

  it("es aviso entre 40 y 69", () => {
    expect(scoreTier(69)).toBe("warn");
    expect(scoreTier(40)).toBe("warn");
  });

  it("es pendiente sin puntuación", () => {
    expect(scoreTier(null)).toBe("pending");
  });
});

describe("scoreSegments", () => {
  it("ordena intención, encaje, contacto y evidencia", () => {
    const segments = scoreSegments(null);
    expect(segments.map(({ signal }) => signal)).toEqual(["intent", "fit", "contact", "evidence"]);
    expect(segments.every(({ achieved }) => achieved === false)).toBe(true);
  });

  it("marca como logrados los criterios presentes", () => {
    const segments = scoreSegments([{ signal: "intent" }, { signal: "fit" }, { signal: "evidence" }]);
    expect(segments.find(({ signal }) => signal === "contact")?.achieved).toBe(false);
    expect(segments.find(({ signal }) => signal === "intent")?.achieved).toBe(true);
  });
});

describe("segmentsFromSignals", () => {
  it("traduce las señales oficiales de la fila a los 4 segmentos", () => {
    const segments = segmentsFromSignals({ intent: true, fit: true, contact: true });
    expect(segments.map(({ signal }) => signal)).toEqual(["intent", "fit", "contact", "evidence"]);
    expect(segments.every(({ achieved }) => achieved === true)).toBe(true);
  });

  it("deriva evidencia de la regla reg50 (intención o encaje fundamentado)", () => {
    const onlyFit = segmentsFromSignals({ intent: false, fit: true, contact: false });
    expect(onlyFit.find(({ signal }) => signal === "evidence")?.achieved).toBe(true);
    const none = segmentsFromSignals({ intent: false, fit: false, contact: true });
    expect(none.find(({ signal }) => signal === "evidence")?.achieved).toBe(false);
  });

  it("sin señales todo queda apagado (y null se trata igual)", () => {
    for (const signals of [null, { intent: false, fit: false, contact: false }]) {
      expect(segmentsFromSignals(signals).every(({ achieved }) => achieved === false)).toBe(true);
    }
  });
});

describe("criterionValue", () => {
  it("muestra puntos ganados y máximos no logrados", () => {
    expect(criterionValue("intent", true)).toBe("+40");
    expect(criterionValue("contact", false)).toBe("0/10");
  });
});
