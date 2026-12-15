# Regrowcode Sales AI
Motor interno de inteligencia comercial de Regrowcode (https://regrowcode.com).

## Estado
Bootstrap (REG-47) + persistencia y acceso privado (REG-48): aplicación Next.js App Router mínima (`GET /` estático) y modelo de datos relacional privado sobre el stack local de Amplify Gen 3 (PostgreSQL + auth + Data API). Aislamiento por organización con RLS, idempotencia y una única ejecución activa global. Sin despliegues ni proveedores externos.

## Requisitos
- Node.js **24.24.0** (LTS "Krypton"), parche exacto fijado en `package.json`, `.nvmrc` y `.node-version`.
- pnpm **12.29.0**, fijada en `packageManager` y `engines`. Sin instalaciones globales: usa `corepack` (incluido en Node) o tu gestor de versiones de Node.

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

## Auth y sesiones: local vs AWS — REG-52
Documentado exclusivamente a partir de las fuentes oficiales de AWS Amplify: [Local auth and emails](https://docs.aws.amazon.com/amplify/latest/userguide/backend-local-auth.html) y [User sessions](https://docs.aws.amazon.com/amplify/latest/userguide/backend-auth-sessions.html).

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
