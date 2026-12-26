// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyToClipboard, draftClipboardText, selectElementText } from "./clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("copyToClipboard", () => {
  it("copia el texto con el portapapeles del navegador", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyToClipboard("hola")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hola");
  });

  it("devuelve false si el navegador bloquea el portapapeles", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyToClipboard("hola")).resolves.toBe(false);
  });

  it("devuelve false sin portapapeles disponible", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyToClipboard("hola")).resolves.toBe(false);
  });
});

describe("draftClipboardText", () => {
  it("conserva el cuerpo tal cual (el prefijo ya forma parte del texto)", () => {
    expect(draftClipboardText("[BORRADOR SINTÉTICO · NO ENVIAR]\nHola")).toBe(
      "[BORRADOR SINTÉTICO · NO ENVIAR]\nHola",
    );
  });
});

describe("selectElementText", () => {
  it("selecciona el contenido del elemento para la copia manual", () => {
    const element = document.createElement("div");
    element.textContent = "texto del borrador";
    document.body.appendChild(element);
    selectElementText(element);
    expect(window.getSelection()?.toString()).toBe("texto del borrador");
    element.remove();
  });
});
