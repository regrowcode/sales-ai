# Runbook operativo AWS y gates de producción — REG-52 (S6)

Estado: **preparado para ejecución futura bajo autorización explícita del fundador**. Este documento **no autoriza** provisión, despliegue, migraciones destructivas ni activación del scheduler o de fuentes reales.

## 1. Pre-flight de cuenta, región y variables (sin defaults loopback)

Antes de cualquier despliegue en AWS (`eu-west-1` Irlanda, según [ADR 0001](../adr/0001-arquitectura-mvp-y-fuente-de-busqueda.md)):

1. Confirmar en la cuenta AWS real que Amplify Gen 3 (Auth + PostgreSQL + Data API + SSR Next.js 16.5.1 en Node 24) está disponible en `eu-west-1`.
2. Configurar las variables de servidor (sin secretos en el repo ni `NEXT_PUBLIC_*`):
   - `AMPLIFY_RUNTIME=aws`
   - `AMPLIFY_BACKEND_URL=https://<branch-endpoint>` (HTTPS obligatorio, no loopback; `resolveRuntimeDataConfig` falla cerrado si falta o apunta a loopback, tanto en el worker como en el dashboard SSR/Server Actions vía `dataConfig()`).
   - `AMPLIFY_BACKEND_PUBLISHABLE_KEY=<clave-publicable-del-branch>` (nunca `hpk_v1.local`).
   - `HUNTER_RPC_KEY=<64-hex-32-bytes>` (solo en secretos de servidor; provisionar exactamente los mismos 32 bytes en la fila única `hunter_private.authority.mac_key` por canal administrativo sin registrar valores).
   - `PROSPECT_ANALYSIS_DEADLINE_MS=3000` (50–10000 ms).
   - `WORKER_DEADLINE_MS=60000` (1000–110000 ms, siempre inferior al timeout Lambda de 120 s).
   - `WORKER_MAX_ANALYSES=20` (1–20).
   - `SCHEDULER_ENABLED=false` (**apagado por defecto**).
3. Plan Amplify: preferir **Pro** (USD 20/mes, PITR 7 días, sobreconsumo apagado) para datos reales; Basic solo para pruebas desechables. Configurar alertas presupuestarias como complemento (nunca sustituyen los límites duros en BD).

## 2. Despliegue coordinado app + BD y política de migraciones

- Las migraciones versionadas en `migrations/*.sql` (8 migraciones acumuladas de REG-48/49/50; **0 migraciones nuevas en REG-51/REG-52**) incluyen un `DROP COLUMN` sin migración inversa (`down`) en `20261214140002_draft_evidence.sql`.
- **Requisito obligatorio:**
  1. Coordinar el despliegue de aplicación y base de datos en la misma ventana controlada (o entorno nuevo desde cero).
  2. Si existen datos previos, **abortar** cualquier migración si no hay copia física verificada (sección 3).
  3. Nunca desactivar triggers ni RLS en un entorno compartido.

## 3. Backup físico consistente y restore integral probado

El ensayo local [db-restore-trial.mjs](../../scripts/db-restore-trial.mjs) valida únicamente 6 tablas sintéticas y **no** cubre `run` (append-only con triggers), `organization_member` ni `auth`. Antes de operar sobre datos reales:

1. Realizar una **copia física consistente** de la instancia PostgreSQL completa (snapshot gestionado / PITR en Amplify Pro o volumen detenido en entorno aislado).
2. Restaurar en una **instancia vacía aislada** con versión compatible de PostgreSQL, manteniendo el entorno sin acceso público y con Hunter deshabilitado.
3. Verificar integridad del historial restaurado:
   - Conteos exactos de `organization`, `organization_member`, `campaign`, `run`, `prospect`, `evidence`, `prospect_analysis`, `draft`, `draft_evidence`.
   - En `run`: IDs, `status`, `total_found`, `total_scored`, `cost_estimate`, `created_at`, `started_at`, `finished_at` y vínculos con `evidence.hunter_run_id`.
4. **Rotación obligatoria de `HUNTER_RPC_KEY` en el destino:** reemplazar `hunter_private.authority.mac_key` en el stack restaurado por 32 bytes aleatorios nuevos y configurar solo esa nueva clave en el servidor de destino (jamás portar la clave de producción ni copiar dumps físicos a CI/logs).

## 4. Gate de piloto BLOQUEADO — Revocación real de sesiones y JWT en AWS (≤ 30 s)

Registrado en Linear (`REG-52`, comentario `fdc174bc`). El piloto permanece **BLOQUEADO** hasta aportar evidencia ejecutada contra **AWS real** (no Amplify local):

1. Iniciar sesión con un usuario de prueba en el entorno AWS desplegado y confirmar acceso autorizado a una lectura bajo RLS con el JWT emitido.
2. Ejecutar revocación oficial (`auth.revokeSessions()` desde SDK o `revokeUserSessions` desde servidor; nunca revocación personalizada).
3. Verificar inmediatamente que la sesión revocada **no emite** nuevos JWT (`auth.token()` / `refetch` falla).
4. Reintentar la llamada a Data API con el JWT previamente emitido y registrar la marca temporal hasta recibir `401 invalid_credential`.
5. **Criterio de aprobación:** denegación efectiva en **≤ 30 segundos** con evidencia de tiempos redactada (sin imprimir el JWT).

## 5. EventBridge Scheduler (apagado por defecto) e identidad del worker

La definición declarativa en [lambda-handler.ts](../../src/lib/worker/lambda-handler.ts) (`DEFAULT_EVENTBRIDGE_SCHEDULE`) fija:
- `state: "DISABLED"`
- `maxConcurrency: 1`
- `retryPolicy: { maximumRetryAttempts: 0 }`

Para habilitar ejecución programada en el futuro se requieren **las tres condiciones** simultáneas:
1. Decisión explícita por escrito sobre identidad sin usuario (ADR 0001): identidad restringida con RLS verificable **o** aceptación escrita del riesgo residual de un rol privilegiado (`amplifygen3:Connect` / `service_role`, Lambda privada, rol propio acotado al ARN exacto de la rama, sin URL pública).
2. Gate de revocación `≤ 30 s` en AWS y restore integral aprobados.
3. Autorización explícita del fundador para cambiar `SCHEDULER_ENABLED=true` y `state: "ENABLED"`.

## 6. Plan de rollback

- **Worker / Scheduler:** fijar `SCHEDULER_ENABLED=false` y `state: "DISABLED"` en EventBridge; revertir el código del worker/handler a la versión anterior conservando esquema, historial de `run`, reservas y evidencias (sin SQL destructivo ni borrado de filas).
- **Hunter / Análisis:** suspender invocaciones y, si aplica incidente de clave, rotar `HUNTER_RPC_KEY` y `hunter_private.authority.mac_key` de forma atómica.
