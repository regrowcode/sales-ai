# Backlog semilla para Linear
Proyecto sugerido: Regrowcode Sales AI. Los códigos S0–S7 son alias de planificación, NO IDs reales de Linear. @pm debe identificar el equipo, revisar duplicados, proponer el lote y pedir aprobación antes de crear. Una sola épica/milestone MVP inicial basta; no crear subtareas innecesarias.

| Alias | Historia | Prioridad | Depende de | Criterios de aceptación |
|---|---|---|---|---|
| S0 | Spike AWS y fuentes de prospección | P1 | — | ADR con compatibilidad Amplify, auth, DB, Lambda, región, estimación y fuente permitida; prueba local o bloqueo explícito; cero despliegues no autorizados. |
| S1 | Bootstrap del repo y controles de calidad | P1 | S0 | Next.js/TS/pnpm, scripts dev/lint/typecheck/test/test:integration/build reales, lockfile, README, CI local o propuesta CI, .env.example sin claves, tests verdes. |
| S2 | Persistencia y acceso privado | P1 | S1 | Modelo mínimo, migraciones reversibles o plan de recuperación, seed ficticio, auth y permisos negativos, unicidad y persistencia de ejecución. |
| S3 | Hunter: búsqueda de prospectos | P1 | S2 | Adaptador autorizado y fake; normalización, fuente/fecha, deduplicación, límites y fallos probados. |
| S4 | Research, scoring y borradores | P1 | S3 | Evidencia trazable, score explicable, borradores sin envío; entradas maliciosas y ausencia de evidencia cubiertas en tests. |
| S5 | Dashboard de prospectos y ejecuciones | P1 | S2; contratos S3–S4 | Mockup aprobado; lista, detalle, score, fuentes, estados, copia de borrador, inicio manual; estados loading/empty/error y acceso privado. |
| S6 | Ejecución manual y programada en AWS | P1 | S3–S5 | Worker integrado, idempotencia, límites y logs; fixture end-to-end; scheduler inicialmente apagado; aprobación previa a despliegue. |
| S7 | QA integral y piloto | P1 | S6 | Suite completa, seguridad, presupuesto y rollback revisados; fundador aprueba despliegue y piloto; métricas iniciales documentadas. |

## Primer corte funcional
S0 → S1 → S2 → S3: encontrar y guardar oportunidades reales cuando se autorice el proveedor. S4/S5 añaden inteligencia y revisión. S6/S7 completan la automatización. Diseño puede adelantarse con contratos aprobados; no bloquear backend con mockups.
