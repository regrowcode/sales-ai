# QA Integral, Seguridad, Presupuesto, Rollback y Piloto — REG-52 / REG-53 (S6–S7)

Fecha de verificación: **2026-12-31**.
Entornos de ejecución local:
- Windows 11 (x64): Node.js `v24.24.0` (`fnm`), `pnpm 12.29.0`.
- WSL 2 (`Ubuntu-24.04`, x64): Node.js `v24.24.0` (SHA-256 verificado), `pnpm 12.29.0`, AWS CLI `2.44.11` (`aws amplifygen3`), Docker `29.10.2`.

> **Estado de liberación:** **100 % VERDE EN LOCAL (unitarios, UI, build, smoke, harness y BD/RLS real)** — **BLOQUEADO PARA PRODUCCIÓN Y PILOTO REAL** únicamente por los gates obligatorios en AWS real y aprobaciones explícitas del fundador (ver sección 5). Este documento **no autoriza** despliegue, provisión AWS, activación de scheduler ni contratación de fuentes externas.

---

## 1. Evidencia de pruebas ejecutadas (local + WSL 2)

| Verificación | Resultado | Evidencia observada |
|---|---|---|
| Instalación reproducible (`pnpm install --frozen-lockfile`) | **PASS** | 482/482 paquetes resueltos, `Lockfile passes supply-chain policies`, `pnpm v12.29.0` (Windows y WSL 2). |
| Lint (`eslint .`) | **PASS** | 0 errores (0 warnings en archivos modificados/nuevos). |
| Typecheck (`tsc --noEmit`) | **PASS** | Código de salida `0`, TypeScript estricto (`strict: true`). |
| Tests unitarios y componentes UI (`vitest run`) | **PASS** | **27/27 archivos**, **254/254 tests en verde** (0 errores, 0 warnings de React). |
| Build de producción (`next build`, Next.js 16.5.1 Turbopack) | **PASS** | Compilación, TypeScript y generación estática (5/5) exitosos. Rutas: `/`, `/_not-found`, `/acceso`, `/dashboard`, `/dashboard/prospectos/[id]`. |
| Smoke de integración (`node scripts/integration.mjs`) | **PASS** | Servidor real en loopback `127.0.0.1`: `GET / → 200 OK ("Regrowcode Sales AI")`, `GET /no-such-route-* → 404 OK`, cierre limpio. |
| Harness de stacks (`pnpm test:harness` en WSL 2) | **PASS** | **120/120 tests en verde** (1.37 s): identidad estricta, permisos `0600`, saneado de salida, restore sintético y upgrade. |
| Integración BD real (`pnpm test:integration:db` en WSL 2 + Amplify Gen 3 local) | **PASS** | **3/3 suites · 58/58 tests en verde** (stacks aislados creados y destruidos limpiamente): `worker.integration.test.ts` (**2/2**), `dashboard.integration.test.ts` (**11/11**), `repositories.integration.test.ts` (**45/45**). |

### Correcciones aplicadas durante el QA (REG-52 / REG-53)

1. **Configuración AWS fail-closed en todo el servidor (`src/lib/data/client.ts`, `src/lib/dashboard/session.ts`, `src/lib/worker/config.ts`)**:
   - **Hallazgo:** `dataConfig()` en el dashboard llamaba a `localConfig()`, por lo que en AWS (`AMPLIFY_RUNTIME=aws` o Lambda) habría enviado `local: true` y caído en defaults loopback (`http://localhost:3001`, `hpk_v1.local`) en lugar de fallar cerrado.
   - **Corrección:** se centralizó `isAwsRuntime` / `resolveRuntimeDataConfig` en `src/lib/data/client.ts`, se conectó en `src/lib/dashboard/session.ts` (`dataConfig()`) y se añadieron tests de regresión (`src/lib/data/client.test.ts` y `src/lib/dashboard/session.test.ts`).
2. **UI de hallazgos (`src/components/dashboard/detail/findings-list.tsx`)**:
   - Corregido el plural erróneo `hipótesiss` → `hipótesis` y la colisión de `key` de React cuando una hipótesis cita la misma evidencia que un hecho (caso Delta).
3. **Cierre limpio en Windows (`scripts/integration.mjs`)**:
   - Agregado fallback `server.kill(...)` en `shutdown()` cuando `process.kill(-server.pid, ...)` lanza `ESRCH` en Windows, preservando el comportamiento POSIX en Linux/macOS.
4. **Estabilidad de prueba de lease en WSL 2 (`src/lib/data/repositories.integration.test.ts`)**:
   - Ajustada la ventana de lease del test `REG-50: cierre contendido, rollback y recuperación de lease vencida` de `2500 ms` a `6000 ms` (y espera `8000 ms`) para cubrir la latencia de `docker inspect`/`docker exec` en WSL 2 Docker Desktop, manteniendo intactas todas las aserciones de `55P03` (lock) y `57014` (lease vencida).

---

## 2. Revisión de seguridad (OWASP / AGENTS.md)

| Control | Estado | Evidencia en código y migraciones |
|---|---|---|
| **SSRF y contenido web no confiable** | **VERIFICADO (offline)** | `src/lib/hunter/http-policy.ts` (33 tests): bloquea esquemas distintos de `http/https`, credenciales en URL, IPv4/IPv6 privados/especiales, pinned IP, redirecciones, bytes y timeout global (2 s). `src/lib/ui/url.ts` bloquea `javascript:`/`data:` en enlaces UI. **Nota:** no existe transporte DNS/HTTP real conectado todavía; antes de activar fuentes reales se requieren pruebas de red controladas. |
| **Secretos y superficie cliente** | **VERIFICADO** | Escaneo completo en `src/`: **0** variables `NEXT_PUBLIC_*`, **0** claves de proveedores (`OPENAI_API_KEY`, `BRAVE_API_KEY`), **0** clientes `service_role`. `HUNTER_RPC_KEY` se lee únicamente en servidor (`src/lib/data/hunter-authority.ts`), nunca se registra ni se envía al navegador. `.gitignore` excluye `.env*`, `.secrets/`, `*.key`, `*.pem`. |
| **Acceso privado y mínimo privilegio** | **VERIFICADO** | `amplify.jsonc` tiene `disableSignUp: true`. `anon` no tiene grants de lectura/escritura en tablas privadas. Todas las rutas `/dashboard*` exigen `requireViewer()`. Organización y rol se derivan del JWT + RLS (`resolveOrganization`), jamás del DTO. Revisión de borradores restringida a `owner` en UI, Server Action (`reviewDraftOp`) y BD (`is_org_owner`). Cookie `rgw_session` plana con `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` en producción. |
| **Protección CSRF y fuerza bruta** | **VERIFICADO** | `assertSameOriginRequest()` en todas las Server Actions + `FixedWindowLimiter` (10 intentos / 5 min por `sha256(ip|email)`) con errores genéricos (sin enumeración de cuentas). |
| **Logs sin PII ni secretos** | **VERIFICADO** | `src/lib/worker/logger.ts` usa allowlist estricta de claves técnicas + redacción por regex (emails, Bearer, JWT, URLs, claves hex de 64 chars, `hpk_`, `sk-`). Errores al cliente pasan por allowlist cerrada (`src/lib/data/errors.ts`, `src/lib/dashboard/core.ts`). |
| **Sin envío automático ni fuentes no autorizadas** | **VERIFICADO** | Solo existen adaptadores sintéticos (`FakeSearchProvider`, `FakeResearchProvider`, `FakeDraftProvider`, dominios `*.hunter.example`). Borradores con prefijo obligatorio `[BORRADOR SINTÉTICO · NO ENVIAR]`, copia manual y revisión sin envío. |
| **EventBridge Scheduler apagado** | **VERIFICADO** | `DEFAULT_EVENTBRIDGE_SCHEDULE.state === "DISABLED"`, `maxConcurrency: 1`, `maximumRetryAttempts: 0`, `SCHEDULER_ENABLED=false` por defecto (`403 SCHEDULER_DISABLED`) y fail-closed adicional si falta identidad aprobada (`403 EXECUTION_IDENTITY_UNAVAILABLE`). |

---

## 3. Límites de presupuesto y cuotas duras

> **Regla:** las alertas presupuestarias de AWS son solo complementarias y **no sustituyen** los límites duros en aplicación y base de datos.

| Recurso | Límite duro implementado | Dónde se aplica |
|---|---|---|
| Concurrencia global | **1 ejecución activa global** | Índice único parcial `run_one_active_global_idx` + `pg_advisory_xact_lock(490049, 1)` |
| Búsquedas Hunter | **2 consultas/ejecución · 10 consultas/día UTC globales** | Tabla append-only `public.hunter_reservation` + RPC `start_hunter` |
| Resultados y tamaño Hunter | **≤ 20 resultados · ≤ 32 KiB · plazo 2 s** | `run-prospect-search.ts` + `normalize-results.ts` + `finish_hunter` |
| Análisis (Research + Draft) | **20 análisis/día UTC globales · ≤ 20 evidencias/análisis** | `public.prospect_analysis` + RPC `start_prospect_analysis` |
| Presupuesto de entrada/salida (sintético) | **3000 bytes entrada + 1000 bytes salida** | `src/lib/analysis/rules.ts` / `providers.ts` *(pendiente validar contador real de tokens antes de habilitar LLM real)* |
| Duración síncrona | **Análisis: 3 s (50–10000 ms) · Worker: 60 s (1–110 s < timeout Lambda 120 s)** | `analyze-prospect.ts`, `worker/config.ts`, `run-campaign-worker.ts` |
| Presupuesto mensual de referencia (ADR 0001) | **USD 27,13/mes con Amplify Pro** (techo objetivo ≤ USD 50/mes con licencia de búsqueda) | Sobreconsumo Amplify apagado; requiere aprobación del fundador antes de contratar |

---

## 4. Plan de rollback revisado

1. **Aplicación web (Next.js SSR en Amplify):** revertir al deployment/commit anterior en Amplify Hosting sin ejecutar SQL destructivo.
2. **Worker y Scheduler:** fijar `SCHEDULER_ENABLED=false` y `state: "DISABLED"` en EventBridge Scheduler; revertir el paquete Lambda a la versión anterior conservando `run`, `hunter_reservation`, `prospect_analysis`, `evidence` y `draft`.
3. **Incidente de clave o acceso (`HUNTER_RPC_KEY`):** suspender invocaciones, rotar atómicamente los 32 bytes en `hunter_private.authority.mac_key` y en el secreto de servidor `HUNTER_RPC_KEY`, y revocar sesiones afectadas (`auth.revokeSessions()` / `revokeUserSessions`).
4. **Base de datos y migraciones:** las 8 migraciones acumuladas incluyen un `DROP COLUMN` sin migración `down` en `20261214140002_draft_evidence.sql`. Por ello:
   - Todo despliegue sobre datos existentes exige **backup físico consistente + restore integral verificado previamente** (ver [docs/runbooks/REG-52-aws-release.md](../runbooks/REG-52-aws-release.md)).
   - Nunca ejecutar `DROP`/borrado manual de filas para revertir; ante fallo en BD, restaurar desde el snapshot físico / PITR de Amplify Pro.

---

## 5. Gates obligatorios antes de cerrar REG-52 / REG-53 y arrancar el piloto

Todas las verificaciones locales (incluidas `pnpm test:harness` y `pnpm test:integration:db` contra PostgreSQL/Auth/RLS reales) están **100 % en verde**. Ninguno de los siguientes gates de AWS/negocio puede completarse ni aprobarse automáticamente por el agente:

1. **Decisión de fuente comercial real (ADR 0001):** hoy solo operan fixtures (`*.hunter.example`). Brave estándar no permite persistencia en BD; Wikidata (CC0) solo cubre semilla factual (no intención). Sin fuente autorizada con licencia de persistencia y derechos de terceros, el piloto real no se activa.
2. **Decisión escrita sobre identidad del scheduler (ADR 0001):** identidad restringida con RLS verificable o aceptación escrita del riesgo residual de `service_role` (`amplifygen3:Connect` acotado a la rama), o mantener solo ejecución manual.
3. **Aprobación explícita del fundador** para provisionar y desplegar en AWS (`eu-west-1`, presupuesto Pro ≈ USD 20/mes + variables de servidor).
4. **Gate bloqueante en AWS real (Linear `REG-52`, comentario `fdc174bc`):** ejecutar y registrar evidencia redactada de revocación de sesión + denegación de JWT previo en **≤ 30 segundos** contra el backend desplegado en AWS (no local), más **backup físico y restore integral probado**.

---

## 6. Plantilla de métricas iniciales del piloto (pendiente de ejecución real)

Hipótesis inicial a validar o descartar (PRD v0.1): *agencias digitales en España que requieren socios white-label de desarrollo web/software (en español)*. Revisión de ajuste tras **30–50 resultados revisados**.

| Métrica | Objetivo / referencia | Valor observado (piloto) | Notas |
|---|---|---|---|
| Resultados revisados / día | Hasta 20/día (objetivo, no promesa) | _Pendiente de piloto_ | — |
| Total resultados revisados (corte validación) | 30–50 resultados | _Pendiente de piloto_ | — |
| % con evidencia verificable (URL + fecha + cita) | Medir real | _Pendiente de piloto_ | — |
| % útiles para contacto comercial | Medir real | _Pendiente de piloto_ | — |
| Horas ahorradas / semana | Medir manual | _Pendiente de piloto_ | — |
| Coste real por prospecto útil (USD) | Dentro de presupuesto aprobado | _Pendiente de piloto_ | En fixtures: USD 0,00 |
| Respuestas / reuniones conseguidas (manual) | Medir manual | _Pendiente de piloto_ | Sin envío automático |
| Decisión sobre segmento y umbral (70/100) | Validar / ajustar / descartar | _Pendiente tras 30–50 revisiones_ | — |
