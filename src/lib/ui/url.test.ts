import { describe, expect, it } from "vitest";
import { isSafeExternalUrl, urlLabel } from "./url";

describe("isSafeExternalUrl", () => {
  it("acepta solo http(s) absoluto", () => {
    expect(isSafeExternalUrl("https://nebula.hunter.example/partners")).toBe(true);
    expect(isSafeExternalUrl("http://example.com/")).toBe(true);
  });

  it("rechaza esquemas peligrosos y relativos", () => {
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html;base64,xxx")).toBe(false);
    expect(isSafeExternalUrl("/ruta-relativa")).toBe(false);
    expect(isSafeExternalUrl("//host-relativo/x")).toBe(false);
    expect(isSafeExternalUrl("")).toBe(false);
  });

  it("rechaza URLs larguísimas", () => {
    expect(isSafeExternalUrl(`https://example.com/${"a".repeat(2100)}`)).toBe(false);
  });
});

describe("urlLabel", () => {
  it("muestra host y ruta sin esquema ni www", () => {
    expect(urlLabel("https://nebula.hunter.example/partners")).toBe("nebula.hunter.example/partners");
    expect(urlLabel("https://www.example.com/")).toBe("example.com");
  });

  it("cae al texto crudo si no es URL válida", () => {
    expect(urlLabel("no-es-url")).toBe("no-es-url");
  });
});
