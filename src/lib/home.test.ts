import { describe, expect, it } from "vitest";
import { APP_NAME, getHomeContent } from "./home";

describe("home", () => {
  it("expone el nombre de la aplicación", () => {
    expect(APP_NAME).toBe("Regrowcode Sales AI");
  });

  it("devuelve contenido estático de portada", () => {
    const content = getHomeContent();
    expect(content.title).toBe(APP_NAME);
    expect(content.body).toContain("Regrowcode");
  });

  it("es determinista", () => {
    expect(getHomeContent()).toEqual(getHomeContent());
  });
});
