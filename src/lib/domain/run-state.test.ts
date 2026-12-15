import { describe, expect, it } from "vitest";
import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  assertTransition,
  canTransition,
  isActive,
  isRunStatus,
  isTerminal,
  RunTransitionError,
} from "./run-state";

describe("run-state", () => {
  it("clasifica estados activos y terminales", () => {
    expect(ACTIVE_RUN_STATUSES).toEqual(["queued", "running"]);
    expect(TERMINAL_RUN_STATUSES).toEqual(["completed", "partial", "failed"]);
    expect(isActive("queued")).toBe(true);
    expect(isActive("running")).toBe(true);
    expect(isActive("completed")).toBe(false);
    expect(isTerminal("completed")).toBe(true);
    expect(isTerminal("partial")).toBe(true);
    expect(isTerminal("failed")).toBe(true);
    expect(isTerminal("queued")).toBe(false);
  });

  it("valida literales de estado", () => {
    expect(isRunStatus("queued")).toBe(true);
    expect(isRunStatus("bogus")).toBe(false);
    expect(isRunStatus(42)).toBe(false);
    expect(isRunStatus(null)).toBe(false);
  });

  it("permite las transiciones válidas", () => {
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("queued", "failed")).toBe(true);
    expect(canTransition("running", "completed")).toBe(true);
    expect(canTransition("running", "partial")).toBe(true);
    expect(canTransition("running", "failed")).toBe(true);
  });

  it("rechaza transiciones inválidas", () => {
    expect(canTransition("queued", "completed")).toBe(false);
    expect(canTransition("running", "queued")).toBe(false);
    expect(canTransition("queued", "queued")).toBe(true); // no-op permitido
  });

  it("no reabre estados terminales", () => {
    for (const terminal of ["completed", "partial", "failed"] as const) {
      expect(canTransition(terminal, "running")).toBe(false);
      expect(canTransition(terminal, "queued")).toBe(false);
      expect(() => assertTransition(terminal, "running")).toThrow(RunTransitionError);
    }
  });

  it("assertTransition lanza con mensaje específico para terminales", () => {
    expect(() => assertTransition("completed", "running")).toThrow(
      /estado terminal "completed"/,
    );
  });

  it("assertTransition no lanza para transiciones válidas", () => {
    expect(() => assertTransition("queued", "running")).not.toThrow();
    expect(() => assertTransition("running", "completed")).not.toThrow();
  });
});
