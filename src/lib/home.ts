export const APP_NAME = "Regrowcode Sales AI";

export interface HomeContent {
  title: string;
  body: string;
}

/**
 * Contenido estático de la portada. Sin datos, sin proveedores externos.
 * Mantenerlo determinista: el test unitario y el smoke de integración lo verifican.
 */
export function getHomeContent(): HomeContent {
  return {
    title: APP_NAME,
    body: "Motor interno de inteligencia comercial de Regrowcode. Acceso privado; aún no se exponen datos.",
  };
}
