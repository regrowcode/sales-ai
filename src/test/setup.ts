/**
 * Setup global de Vitest: matchers de jest-dom para los tests de UI
 * (jsdom). Registrarlo aquí lo aplica a toda la suite; los tests en
 * entorno node no usan estos matchers, así que no los tocan.
 */

import "@testing-library/jest-dom/vitest";
