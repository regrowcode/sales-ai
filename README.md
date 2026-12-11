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

## Backlog y trabajo
Abrir `opencode` desde esta raíz y usar los agentes globales existentes (Modo A). El backlog vive en Linear (proyecto `P-REG-5`, historias `REG-46` a `REG-53`); `docs/BACKLOG.md` conserva los alias S0–S7. Para el spike técnico inicial se ejecutó `/plan REG-46`.

Se conserva la configuración global existente (agentes, comandos, Linear y Figma). No hay configuración local que los sustituya.

Documentación: [PRD](docs/PRD.md) · [Arquitectura](docs/ARCHITECTURE.md) · [Backlog](docs/BACKLOG.md) · [Kickoff](docs/KICKOFF.md).

No se han creado recursos AWS ni repositorio remoto. No se necesitan claves para esta fase.
