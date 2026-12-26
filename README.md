# Regrowcode Sales AI
Motor interno de inteligencia comercial de Regrowcode (https://regrowcode.com).

## Estado
Bootstrap (REG-47) + persistencia y acceso privado (REG-48): aplicación Next.js App Router mínima (`GET /` estático) y modelo de datos relacional privado sobre el stack local de Amplify Gen 3 (PostgreSQL + auth + Data API). Aislamiento por organización con RLS, idempotencia y una única ejecución activa global. Sin despliegues ni proveedores externos.

## Requisitos
- Node.js **24.24.0** (LTS "Krypton"), parche exacto fijado en `package.json`, `.nvmrc` y `.node-version`.
- pnpm **12.29.0**, fijada en `packageManager` y `engines`. Sin instalaciones globales: usa `corepack` (incluido en Node) o tu gestor de versiones de Node.

## Toolchain local aislado (Node 24.24.0)
En este entorno Node 24.24.0 está instalado de forma aislada y reutilizable en `~/.nvm/versions/node/v24.24.0` (extraído del tarball oficial `node-v24.24.0-linux-x64.tar.xz` de `nodejs.org`, con SHA-256 `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17` verificado contra `SHASUMS256.txt`; la firma GPG no se comprobó porque no había clave pública confiable en el keyring local).

Para activarlo en una sesión sin cambios globales:
```bash
export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH"
node -v            # v24.24.0
pnpm -v            # 12.29.0 (binario local existente; sin descargas adicionales)
pnpm exec node -v  # v24.24.0
```

## Arranque
```bash
corepack enable
corepack prepare pnpm@12.29.0 --activate
pnpm install                 # usa el lockfile versionado pnpm-lock.yaml
pnpm dev                     # http://127.0.0.1:3000 (loopback)
```
La instalación es estricta con las versiones de Node y pnpm (`engine-strict=true` en `.npmrc`).

## Comandos
| Comando | Descripción |
|---|---|
| `pnpm dev` | Servidor de desarrollo en loopback (127.0.0.1). |
| `pnpm lint` | ESLint con la configuración de Next.js. |
| `pnpm typecheck` | TypeScript estricto (`tsc --noEmit`). |
| `pnpm test` | Tests unitarios (Vitest, no vacíos). |
| `pnpm build` | Build de producción. |
| `pnpm test:integration` | Levanta el build de producción en loopback y verifica 200 (texto) y 404, con plazo y limpieza. |
| `pnpm test:integration:db` | Tests de integración contra el stack local real de Amplify (RLS, aislamiento, idempotencia concurrente, contrato de run, vínculos draft↔evidencia). Requiere `pnpm db:setup`. |
| `pnpm db:setup` | Prepara el stack local (aislado, no destructivo): aplica migraciones, rota credenciales efímeras de los usuarios de prueba y aplica el seed. |

## CI local (reproducible)
```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:integration          # construye y prueba el servidor real en loopback
```
Los tests de integración son locales y aislados; no consumen créditos de proveedores.

## Backend local (Amplify Gen 3) — REG-48
Persistencia y acceso privado sobre el stack local (`aws amplifygen3 local run`, Docker, sin credenciales AWS ni recursos remotos). Modelo: `organization`, `organization_member`, `campaign`, `run`, `prospect`, `evidence`, `draft`, `draft_evidence` con claves compuestas para aislamiento por organización, restricciones únicas de idempotencia/dedup y una única ejecución activa GLOBAL (ADR 0001). El historial de `run` es append-only (contrato de escritura en base).

- **Migraciones versionadas** en `migrations/*.sql` (esquema + RLS + RPC `create_run`/`create_draft` + contrato de `run`). Se aplican de forma incremental con `aws amplifygen3 local migration apply` (no destructivas); `local run` las aplica al arrancar. La migración 3 convierte `draft.evidence_ids` (array) en la tabla relacional `draft_evidence` con FK compuestas (mismo org+prospecto), rellenando y preservando datos.
- **RLS efectiva**: la aplicación opera con el token del usuario (`authenticated`) y nunca con `service_role`. La organización se deriva de la sesión/membresía, no de la entrada del cliente. Sin acceso anónimo. Los predicados `is_org_member`/`is_org_owner` son de solo lectura (SECURITY DEFINER) para evitar recursión de RLS.
- **Credenciales efímeras**: `pnpm db:setup` genera contraseñas nuevas por ejecución (nunca impresas) y las guarda en `.secrets/test-users-<nonce>.json` junto al estado del stack en `.secrets/stack-<nonce>.json` (gitignored, 0600). Cada ejecución usa su propio nonce y no sobrescribe los archivos de ejecuciones previas. No hay contraseñas fijas en el repositorio.
- **Tipos** en `src/lib/data/database.types.ts`, generados con `aws amplifygen3 local gen-types` (no editar a mano).

```bash
aws amplifygen3 local run                 # arranca backend (3001) + Postgres (5432)
pnpm db:setup                             # migraciones + credenciales efímeras + seed
export REG48_STACK_NONCE=<nonce>          # el nonce que imprime `db:setup`
pnpm test:integration:db                  # suite contra el stack real
node scripts/db-restore-trial.mjs         # copia auténtica + restore en otra instancia desechable
pnpm db:teardown                          # destruye SOLO el stack del nonce (o: ... teardown <nonce>)
```

`db:setup` imprime el nonce de esa ejecución (`export REG48_STACK_NONCE=…`). La suite, el ensayo de restore y el teardown exigen esa referencia explícita (24 hex exactos, nunca URL ni ruta) y no enumeran ni eligen por fecha: sin `REG48_STACK_NONCE` fallan cerrado. La rotación de credenciales escribe un staging privado (0600), verifica el login de las 5 cuentas de prueba y solo entonces publica atómicamente; en fallo se elimina el staging sin publicar credenciales mixtas. Si una ejecución muere antes de publicar el estado listo, queda persistido un **descriptor de recuperación** `stack-<nonce>.recovery.json` (publicación atómica **sin reemplazo** —enlace duro exclusivo que falla ante colisión conservando cualquier fichero o symlink previo—, 0600, **sin credenciales**; su lectura es fail-closed y rechaza symlinks, no-regulares y permisos distintos de 0600) que habilita el descarte oficial reproducible con `pnpm db:teardown <nonce>`, exigiendo identidad viva igual que siempre. El ensayo de restore exporta **solo las seis tablas sintéticas de aplicación** del stack propio (allowlist con filtro por marcador no-seed; sin auth) y las restaura en una instancia PostgreSQL desechable DISTINTA, verificando datos no-seed y vínculos exactos por identidad (sin re-aplicar migraciones ni seed); el dump es privado (0600) y la salida es sintética.

### Alcance del ensayo de restore y preservación del historial

- **Alcance**: el ensayo existente (`scripts/db-restore-trial.mjs`) exporta y restaura **solo las seis tablas sintéticas de aplicación** (`organization`, `campaign`, `prospect`, `evidence`, `draft`, `draft_evidence`), con allowlist explícita de columnas, filtro por marcador no-seed y snapshot común (`REPEATABLE READ` en una única sesión psql). **No exporta** `run` (historial append-only), ni `organization_member`, ni ningún dato de auth; el dump es efímero (0600, exclusivo) y se borra siempre.
- **Historial antes de migrar**: el script existente **no cubre** `run` ni membresías, y se **descarta** hacer `COPY`/`INSERT` de `run` contra los triggers activos (el contrato impone id/timestamps del sistema y append-only: la carga directa viola o es rechazada por el propio contrato). Método compatible, documentado y **no automatizado**: realizar una **copia física consistente y autorizada** de la instancia PostgreSQL **completa** del stack propio (p. ej. con el contenedor propio detenido, copia de su volumen de datos) y restaurarla de forma **aislada en una instancia vacía con una versión compatible de PostgreSQL**. La copia física contiene datos de auth: se mantiene privada y efímera (solo instancias propias, destinos 0600) y **no se confunde** con el dump sintético del ensayo (que nunca incluye auth). Antes de migrar, verificar el historial restaurado por **IDs, estados, resultados, timestamps, vínculos y conteos**; **abortar si no hay copia verificada**. Nunca desactivar triggers ni RLS en un stack compartido. Este procedimiento es un requisito documentado: **no se ha ejecutado**, no sustituye a una copia de seguridad real (no existe) ni implica despliegue autorizado (no lo hay).

Ver `.env.example` para las variables (URL y clave publicable; sin credenciales).

## Hunter local — REG-49

`runProspectSearch` es una operación síncrona de servidor. Recibe un repositorio acotado a la organización y al `userId` de la sesión verificada (tercer argumento de `Repositories`). Solo existe `FakeSearchProvider`: devuelve una muestra determinista de dominios `.hunter.example` y evidencia ficticia de tipo `fact`, nunca oportunidades verificadas ni señales de intención. No hay endpoint de búsqueda, selector ni configuración para habilitar fuentes externas.

- El claim de PostgreSQL valida membresía y campaña habilitada, resuelve la clave idempotente por organización y reserva **2 consultas por ejecución y 10 al día globales (UTC)**, incluso si fallan o no usan el reintento. Solo hay replay si existe reserva Hunter (aunque esté en `running` o la cuota se haya agotado); una clave REG-48 da conflicto. El índice de REG-48 mantiene una sola ejecución activa globalmente.
- Hasta 20 resultados, 32 KiB de campos devueltos y un plazo de 2 segundos compartido entre el intento inicial y el único reintento (solo para error transitorio). El fake nunca hace HTTP. Fuera de la llamada al fake, el guardado en lote preserva la unicidad `(organization_id, normalized_domain)`, añade URL/fecha/extracto y cierra el run en la misma transacción.
- No se amplían los privilegios del cliente ni se usa `service_role`. Además de la membresía, cada RPC exige HMAC-SHA256 de vigencia corta ligado a identidad JWT, operación, organización y argumentos exactos. El cierre requiere el token opaco del claim y la base vuelve a validar el máximo fijado en la reserva y las fechas de evidencia. RLS conserva la lectura por organización y bloquea el cierre de un run Hunter a través de las actualizaciones de REG-48. Esto no cambia los permisos generales de REG-48 sobre sus propias tablas.
- **Autoridad de servidor:** la migración no contiene ni genera una clave. En un stack autorizado, un operador de base provisiona 32 bytes aleatorios en la fila única de `hunter_private.authority.mac_key` mediante un canal administrativo privado, con parámetros binarios y sin registrar valores. El servidor recibe el mismo material en hexadecimal en `HUNTER_RPC_KEY`, nunca en variables públicas, el navegador o logs. La app no tiene permisos para consultar ni cambiar esa fila. Sin provisionamiento queda deshabilitada; no se habilitó ningún entorno. Para rotar, suspender llamadas, actualizar ambas copias y reanudar; las pruebas firmadas con la clave anterior dejan de funcionar.
- **Custodia y restore:** excluir `hunter_private.authority` de exportaciones lógicas ordinarias. Una copia física completa sí incluye la clave y debe cifrarse, custodiarse con acceso restringido y no copiarse a artefactos de CI ni compartirse en logs. Para restaurar en **otro stack**, mantenerlo aislado y con Hunter deshabilitado, reemplazar la clave heredada por una aleatoria distinta usando el canal administrativo, y configurar solo esa nueva clave en el servidor de destino antes de habilitar el acceso. No portar `HUNTER_RPC_KEY` del origen ni modificar las reservas o el historial para rotar la clave.
- Solo los claims **Hunter** tienen vencimiento de **30 segundos**. Un inicio autorizado recupera claims Hunter vencidos; un replay solo puede recuperar su propio claim vencido y no reabre un estado terminal. Hunter nunca cambia ejecuciones REG-48: tanto `queued` como `running` conservan su estado y bloquean un nuevo claim con conflicto, sin importar su antigüedad. Para desactivar, volver al código anterior y conservar esquema, historial y reservas; no revertir datos por SQL destructivo.
- La política HTTP se prueba con dobles offline: verifica esquema, DNS/IP público, pin de conexión y peer, redirecciones y límites de bytes/solicitudes. Usa un plazo propio de hasta 2 segundos compartido entre DNS, redirecciones y cuerpo, y cancela cuerpos que lleguen tarde. No tiene adaptador DNS/HTTP real ni se conecta al fake. Antes de habilitar cualquier fuente se necesitan autorización y licencia por escrito, transporte real con validación del pin/TLS y pruebas controladas de red; estas pruebas offline no demuestran esas garantías en red.

La prueba de integración REG-49 usa el stack local existente (`pnpm db:setup` + `pnpm test:integration:db`). Requiere un stack de prueba propio y nuevo: carga una clave efímera no reutilizable, consume el presupuesto diario sintético y comprueba, tras más de 30 segundos reales, que un `queued` legado sigue intacto y que un claim Hunter vencido se recupera.

## Análisis sintético manual — REG-50

- Código de servidor: `createProspectAnalysis(sessionVerificada, config).analyzeProspect({ prospectId, idempotencyKey })`. No hay endpoint, UI, scheduler ni envío. La organización se resuelve con el JWT y se comprueba en cada RPC. Se devuelve `analysisId`, `prospectId`, `status`, `findings`, `score`, `scoreReasons`, `draftId`, `provenance: "synthetic"`, `scoreVersion` y un `errorCode` controlado. La misma clave por organización y prospecto devuelve el mismo análisis, incluso si está en ejecución o falló; otro prospecto da conflicto. Volver a intentar un fallo requiere una nueva clave y sesión válida.
- Solo se leen evidencias **ya persistidas por Hunter**, con `evidence.hunter_run_id` y una reserva correspondiente a un run `completed` o `partial`. No se visitan URLs ni se cambian runs. La migración no atribuye evidencia anterior sin procedencia: si se necesitan datos sintéticos antiguos, generar nuevas observaciones en **una ejecución manual nueva** de Hunter dentro de su cuota; no reabrir ni refirmar runs terminales.
- Los proveedores son fakes fijos. Lumen puntúa **90**; Delta aporta encaje, pero su negación no acredita intención: puntúa **50** y no genera borrador. Los hechos incluyen ID, URL, fecha y cita literal. La hipótesis de Delta cita la misma evidencia de encaje como **base de la inferencia**, sigue marcada como hipótesis y no añade puntos. No se interpretan fragmentos de texto libre, subcadenas, negaciones ni instrucciones. En `reg50-v1`: intención 40, encaje con agencias digitales en España 30, evidencia trazada 20 y formulario comercial público en el propio dominio 10. Cada criterio puntúa una sola vez; se exige intención o encaje fundamentados. El umbral experimental es **70**, inclusive. Sin evidencia suficiente se devuelve `score: null` y no se crea borrador.
- Se comparten con Hunter el bloqueo transaccional y el límite de una operación global activa, sin retener transacciones durante los adaptadores. El análisis no consume consultas de Hunter; reserva una de **20 operaciones de análisis/día UTC globales**, incluso en caso de fallo. Esta reserva se guarda en `prospect_analysis`. La configuración `PROSPECT_ANALYSIS_DEADLINE_MS` limita sesión, claim, proveedores y persistencia normal (por defecto 3000 ms, rango 50–10000); hay hasta 2000 ms adicionales para confirmar un fallo. La base usa el mismo vencimiento. El cliente de análisis desactiva los reintentos automáticos del SDK: un `503 Retry-After` por contención no vuelve a enviar la solicitud con el mismo plazo firmado. Si muere el proceso o no se confirma el cierre, la lease vencida no bloquea otros trabajos y se materializa como fallo en un claim posterior.
- Se reservan en total **3000 unidades de entrada y 1000 de salida** para Research y Draft juntos, usando bytes UTF-8 del contrato de cada fake como cota conservadora (no son tokens facturados, ni un contador validado para un proveedor futuro): **la validación de tokens reales queda pendiente antes de activar inferencia**. Se incluyen ambas entradas/salidas; no hay prompts ocultos. Las fuentes externas, la IA real y los envíos siguen bloqueados en REG-50. Hasta 20 evidencias por resultado: ante un lote que no cabe se devuelve evidencia insuficiente sin recortar afirmaciones. Un output no canónico o fuera del presupuesto falla sin escribir puntuación o borrador.
- Análisis, proyección de score (`score_provenance`), borrador y vínculos se confirman juntos. `finish` recalcula los hechos, la hipótesis, los puntos y el texto esperado en PostgreSQL a partir de evidencia Hunter, y rechaza una carga incoherente aunque tenga una firma válida. Inicio y cierre usan un plazo firmado; PostgreSQL acota las esperas al tiempo restante y vuelve a comprobarlo antes de confirmar. Para leer `prospect_analysis` bajo RLS se seleccionan columnas explícitas; la autoridad del claim no es legible. Se mantiene la custodia de `HUNTER_RPC_KEY` de REG-49. Los registros legacy sin procedencia no son fuentes confiables del análisis.
- Los borradores oficiales se leen mediante `listAnalysisDrafts`/`getAnalysisDraft` y la vista de solo lectura `official_analysis_draft`, que exige relación con un análisis y procedencia sintética. `listDrafts`/`getDraft` y `create_draft` siguen siendo vías legacy. El cuerpo nunca acredita el origen; se reserva el prefijo `[BORRADOR SINTÉTICO · NO ENVIAR]` para nuevas escrituras oficiales. Solo un `owner` puede ejecutar `reviewDraft({ draftId, decision: "approved" | "rejected" })` sobre un borrador oficial pendiente de su organización. Revisar no envía nada. Las escrituras directas a proyecciones, evidencia y borradores sintéticos están bloqueadas.
- Pruebas locales focalizadas: `pnpm exec vitest run src/lib/analysis` y, con **un stack desechable nuevo**, `REG48_STACK_NONCE=<nonce> pnpm test:integration:db -t 'REG-49|REG-50'`. `REG50_SQL_TRACE=1` muestra fase y tiempo relativo al plazo medido dentro de PostgreSQL, sin incluir el transporte HTTP. Usar la misma receta de aislamiento que en REG-48. Para desactivar, retirar el llamador de servidor y conservar esquema, historial y reservas; no borrar ni recalificar datos en una reversión.

## Dashboard de prospectos y ejecuciones — REG-51
UI privada sobre el contrato de `src/lib/dashboard` (lecturas con Server Components, mutaciones con Server Actions), tema oscuro con tokens de `design/tokens.md`, responsive 1440/390 y Tailwind compilado en build (sin CDN). Rutas: `/acceso` (única puerta; sin registro público), `/dashboard` (pestañas Prospectos/Ejecuciones; filtros de estado, de ejecuciones y búsqueda viajan en searchParams y los resuelve el servidor) y `/dashboard/prospectos/[id]`; `/` es una portada estática con enlace a acceso. Estados completos por pantalla (default/loading/empty/error) según el mockup aprobado.

- **Permisos**: cada página resuelve el viewer UNA vez (`requireViewer`; sin sesión válida redirige a `/acceso` sin filtrar datos). Lecturas y acciones derivan la organización del JWT (RLS de REG-48), nunca del cliente. La revisión de borradores es **solo owner**; copiar el borrador está disponible para cualquier miembro. El cierre de sesión está en la sidebar (escritorio) y en la barra superior móvil, siempre operable por teclado.
- **Acciones**: `login`/`logout` (cookie `rgw_session`, HttpOnly + SameSite=Lax + Secure en producción), `runProspectSearch({campaignId, idempotencyKey})`, `analyzeProspect({prospectId, idempotencyKey})` y `reviewDraft({draftId, decision})`. Devuelven `ActionResult` con códigos públicos de una allowlist (el servidor nunca envía mensajes); `UNAUTHORIZED` redirige a `/acceso`. Login con error genérico (sin enumeración) y limitador de 10 intentos/5 min por IP+correo hasheada.
- **Resultado visible y foco estable**: «Analizar» (compacto y extendido) muestra su resultado o error EN LÍNEA, anunciado con `role="status"`/`role="alert"` — no depende de un toast. El borrador solo se menciona cuando el contrato confirma su existencia (`draftId` del análisis); con `draftId` null se sugiere «revisar el resultado y las evidencias», jamás se infiere del score (un 50/100 no genera borrador). Los botones nunca se deshabilitan durante pending (un botón `disabled` pierde el foco): la reentrada se bloquea con guard + `aria-busy` y la idempotencia real la garantiza el servidor. La celda de acciones es siempre la misma isla de cliente, así `router.refresh()` no desmonta el elemento con el foco.
- **Ejecución**: «Iniciar búsqueda» dispara la ejecución manual de la campaña habilitada con clave de idempotencia nueva por clic; la base mantiene una sola ejecución activa global y la cuota diaria (REG-49). «Analizar» usa el contrato idempotente de REG-50. La programación diaria está **apagada**: no existe ejecución programada y el conmutador del panel es informativo y fijo.
- **Lista con datos reales**: columnas Empresa, Puntuación (número + segmentos), Estado, Señales (intención/encaje/contacto oficiales), Borrador y Última evidencia — todo del `ProspectListItem` del contrato (una query por página). **Última evidencia = fecha de observación** (`observed_at`) de la evidencia más reciente. Orden real por **Mayor puntuación** (NULLS last) y ejecuciones filtrables: Todas · **Completadas** (solo `completed`) · **Con errores** (`partial` + `failed`). Una página fuera de rango devuelve lista vacía con el total real: el panel ofrece «Volver a la primera página» y la pagulación solo enlaza páginas válidas (navegación recuperable).
- **Coste cero**: búsquedas y análisis usan los adaptadores ficticios de REG-49/REG-50 (dominios `*.hunter.example`); el coste externo real es 0. El borrador lleva el prefijo `[BORRADOR SINTÉTICO · NO ENVIAR]`, se copia a mano (portapapeles con fallback de selección manual) y **ningún paso envía mensajes**; aprobar o descartar solo registra la decisión, sin atribuir el revisor (el contrato no lo registra).
- **Accesibilidad móvil (390)**: todos los controles (Iniciar búsqueda, segmentado, filtros, Analizar compacto, paginación, logout) con área activa ≥ 44×44 px y foco visible; en escritorio se compactan. Los estados de carga anuncian UNA sola vez (`role="status"` + `aria-live`) y todos los skeletons son decorativos (`aria-hidden`). Móvil: orden segmentado → búsqueda → 2 KPIs → chips → tarjetas; escritorio: cabecera → 4 KPIs → tabla.
- **Diferencias funcionales conocidas** (no se prometen funciones no disponibles): sesión corta por diseño (JWT ~15 min; sin «mantener sesión»); la revisión solo acepta `approved|rejected` (sin Deshacer/Reabrir); los KPI no incluyen delta diario ni límite de coste (no existen en el contrato; el coste real con fixtures es 0); las tarjetas móviles de prospectos analizables usan el botón del pie como objetivo (la tarjeta entera enlaza en el resto de filas).

```bash
pnpm lint && pnpm typecheck && pnpm test   # unitarios + componentes UI (jsdom, sin stack)
pnpm exec vitest run src/components src/lib/ui   # suite de UI focalizada
pnpm build && pnpm test:integration        # build real + smoke 200/404 en loopback

# Flujo completo contra el stack local (receta REG-48):
aws amplifygen3 local run                  # backend (3001) + Postgres
pnpm db:setup && export REG48_STACK_NONCE=<nonce>   # migraciones + credenciales efímeras + seed
pnpm test:integration:db                   # incluye src/lib/dashboard/dashboard.integration.test.ts
pnpm dev                                   # http://127.0.0.1:3000 (loopback)
```

Sin stack local, `/acceso` renderiza y `/dashboard` muestra su estado de error de datos (`UNAVAILABLE`) sin exponer nada. El flujo real de login→dashboard→acciones se valida con las credenciales efímeras de `db:setup` y la suite de integración; no hay credenciales fijas en el repositorio.

## Auth y sesiones: local vs AWS — REG-52
Documentado exclusivamente a partir de las fuentes oficiales de AWS Amplify: [Local auth and emails](https://docs.aws.amazon.com/amplify/latest/userguide/backend-local-auth.html) y [User sessions](https://docs.aws.amazon.com/amplify/latest/userguide/backend-auth-sessions.html).

### Worker integrado y scheduler apagado (Tramo 1 local)
- `runCampaignWorker(session, config, { campaignId, idempotencyKey, maxAnalyses? })` (`src/lib/worker/run-campaign-worker.ts`) orquesta de forma síncrona **Hunter → Research/Scoring → Draft** bajo JWT de usuario + RLS (sin `service_role` ni tokens guardados). Reutiliza los fixtures de REG-49/REG-50 con coste externo 0 y sin envío automático.
- Idempotencia E2E: la clave del worker se propaga a Hunter y se deriva determinísticamente (`wrk-<sha256>`) por `(idempotencyKey, prospectId)` para cada análisis; repetir la misma entrada reproduce los mismos registros sin duplicados. Respeta plazo global (`WORKER_DEADLINE_MS`, máx. 110 s < timeout Lambda 120 s), tope por ejecución (`WORKER_MAX_ANALYSES`, 1–20) y concurrencia única global; ante plazo o cuota agotada conserva el progreso persistido (`status: "partial"`).
- Logs JSON estructurados por allowlist (`src/lib/worker/logger.ts`): solo IDs opacos, conteos, estados, duración y códigos; sin PII, citas, cuerpos, URLs ni secretos.
- Adaptador Lambda + definición declarativa EventBridge (`src/lib/worker/lambda-handler.ts`): `DEFAULT_EVENTBRIDGE_SCHEDULE` nace `DISABLED` (`maxConcurrency: 1`, `maximumRetryAttempts: 0`) y `SCHEDULER_ENABLED` está apagado por defecto (`403 SCHEDULER_DISABLED`). En modo AWS (`AMPLIFY_RUNTIME=aws` o Lambda), `resolveRuntimeDataConfig` falla cerrado ante ausencia, HTTP, loopback o clave `hpk_v1.local`.
- Runbook operativo de AWS, despliegue coordinado, restore integral y gate de revocación `≤ 30 s`: [docs/runbooks/REG-52-aws-release.md](docs/runbooks/REG-52-aws-release.md).

```bash
pnpm exec vitest run src/lib/worker              # unitarios del worker/handler/logger/config
pnpm test:integration:db -- worker               # fixture E2E completo contra stack local aislado
```

- **Sesión ≠ JWT.** El sign-in crea una **sesión** (7 días por defecto; configurable en `backend.auth.session.expiresIn`, 300–31536000 s, extendida con el uso como máximo una vez al día según `updateAge`). El SDK canjea la sesión por un **JWT de 15 min** para las llamadas a la Data API y lo renueva desde la misma cuando expira; la app no guarda ningún refresh token (el backend no emite: se pide otro con `auth.token()`).
- **Revocación oficial de sesión**: `auth.revokeSessions()` (todas, incluida la actual), `auth.revokeSession({ token })` y `auth.revokeOtherSessions()` desde el SDK; `revokeUserSessions` desde código de servidor. El cambio de contraseña también cierra sesiones, pero no sustituye a la revocación explícita.
- **Diferencia crítica local vs AWS**: tras sign-out o revocación, en el backend **local** el JWT ya emitido **sigue autorizando hasta su propia expiración (15 min)**; en un backend **desplegado**, el mismo token recibe `401 invalid_credential` en ≤30 s. Un JWT expirado produce un error distinto («bearer token is not valid for this backend»). Por eso una prueba local de revocación debe verificar la **sesión** (con `refetch`/`auth.token()`, que ya no emite), nunca confundir el JWT previo con la sesión: la denegación del JWT previo solo llega con su expiración real.
- **Frescura de sesión**: acciones sensibles (`listSessions`, revocar una sesión concreta) exigen una sesión más reciente que `freshAge` (1 día por defecto); en caso contrario, `403 SESSION_NOT_FRESH`.
- **Solo local**: clave publicable fija `hpk_v1.local`; usuarios locales aislados de cualquier entorno desplegado; límites de tasa de auth desactivados; cookie de sesión `amplifygen3.session_token` (en AWS, `__Host-…`); correos de auth a Mailpit.
- **Gate piloto (≤30 s)**: emisión + acceso autorizado + `revokeSessions` + misma-sesión-sin-nuevo-JWT + control de disponibilidad cabe en segundos contra el stack local. La denegación del JWT previo es una ventana única de 15 min en local (en AWS, ≤30 s según la documentación), y no admite simulación de reloj: se espera la expiración real una sola vez.

## Backlog y trabajo
Abrir `opencode` desde esta raíz y usar los agentes globales existentes (Modo A). El backlog vive en Linear (proyecto `P-REG-5`, historias `REG-46` a `REG-53`); `docs/BACKLOG.md` conserva los alias S0–S7. Para el spike técnico inicial se ejecutó `/plan REG-46`.

Se conserva la configuración global existente (agentes, comandos, Linear y Figma). No hay configuración local que los sustituya.

Documentación: [PRD](docs/PRD.md) · [Arquitectura](docs/ARCHITECTURE.md) · [Backlog](docs/BACKLOG.md) · [Kickoff](docs/KICKOFF.md).

No se han creado recursos AWS ni repositorio remoto. No se necesitan claves para esta fase.
