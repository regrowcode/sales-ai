# Regrowcode Sales AI
Motor interno de inteligencia comercial de Regrowcode (https://regrowcode.com).

## Estado
Bootstrap del repositorio (REG-47): aplicación Next.js App Router mínima. Solo `GET /` estático con texto, 404 para rutas desconocidas. Sin API, base de datos ni diseño. Sin despliegues ni proveedores externos.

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
| `pnpm test:integration` | Levanta el build de producción en loopback y verifica 200 (texto) y 404, con plazo y limpieza. |
| `pnpm build` | Build de producción. |

## CI local (reproducible)
```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration          # construye y prueba el servidor real en loopback
pnpm build
```
Los tests de integración son locales y aislados; no consumen créditos de proveedores.

## Planificación inicial (referencia histórica)
2. Abrir `opencode` desde esta raíz y seleccionar el agente global `orchestrator`.
3. Usar el prompt de `docs/KICKOFF.md`. Revisar la propuesta antes de crear tickets en Linear.
4. Con los IDs reales de Linear, ejecutar `/plan <ID>` para la historia de fundación.

Se conserva la configuración global existente (agentes, comandos, Linear y Figma). No hay configuración local que los sustituya.

Documentación: [PRD](docs/PRD.md) · [Arquitectura](docs/ARCHITECTURE.md) · [Backlog](docs/BACKLOG.md) · [Kickoff](docs/KICKOFF.md).

No se han creado recursos AWS, tickets Linear ni repositorio remoto. No se necesitan claves para esta fase.
