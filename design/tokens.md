# design/tokens.md — Regrowcode Sales AI

Sistema de diseño para REG-51 (Dashboard de prospectos y ejecuciones). Fuente de verdad visual para la implementación frontend. Idioma de la interfaz: **español**. Tema: **oscuro, premium SaaS**. Datos de mockup: **100 % ficticios**.

Estado: **pendiente de aprobación visual** — según el contrato aprobado de REG-51, ningún diseño está aprobado todavía.

---

## 1. Principios

1. **Evidencia antes que volumen**: la puntuación, las citas y las fuentes mandan sobre la decoración. El color acento se reserva para acciones y estados positivos.
2. **Hecho ≠ hipótesis**: los hechos se muestran con cita verificable; las hipótesis se marcan explícitamente y nunca puntúan.
3. **Calma oscura**: fondo casi negro con tinte verde, jerarquía por tipografía y bordes finos, sin sombras duras.
4. **Nunca envía**: todo el flujo de borradores termina en "copiar" o "revisar". Ningún CTA sugiere envío automático.
5. **Responsive móvil primero**: 390 px es una resolución de primera clase, no una reducción.

## 2. Color

### 2.1 Superficies y texto

| Token | Hex | Uso | Contraste vs `bg/base` |
|---|---|---|---|
| `bg/base` | `#0A0E0D` | Fondo de la aplicación | — |
| `bg/surface` | `#101514` | Tarjetas y paneles | — |
| `bg/elevated` | `#151B19` | Elementos elevados: cabeceras, popover, botones secundarios | — |
| `bg/inset` | `#0D1211` | Pozos: cuerpo del borrador, barras de URL, código | — |
| `bg/hover` | `#1A211F` | Fila/botón en hover | — |
| `border/subtle` | `#1E2624` | Separadores de fila, líneas tenues | — |
| `border/default` | `#27312E` | Borde estándar de tarjeta | — |
| `border/strong` | `#36423E` | Bordes de inputs, marcos de captura | — |
| `text/primary` | `#F4F7F6` | Títulos y valores | 16,9:1 ✓ AAA |
| `text/secondary` | `#ADB8B4` | Cuerpo y etiquetas | 8,3:1 ✓ AA |
| `text/muted` | `#77857F` | Notas y metadatos (≥ 12 px) | 4,7:1 ✓ AA |

### 2.2 Marca y semántica

| Token | Hex | Uso |
|---|---|---|
| `accent/300` | `#6EE7B7` | Texto acento sobre fondos tenues |
| `accent/400` | `#34D399` | Acento principal: CTAs, anillos, foco |
| `accent/500` | `#10B981` | Fondo de botón primario |
| `accent/600` | `#059669` | Botón primario pressed |
| `accent/glow` | `rgba(52,211,153,0.14)` | Halos, fondos de 10–12 % para pills |
| `accent/on` | `#04140D` | Texto sobre fondo esmeralda (botones) |
| `success` | `#34D399` | Hecho, completada, aprobado |
| `warning` | `#FBBF24` | Hipótesis, parcial, pendiente de revisión, empty |
| `danger` | `#F87171` | Fallida, rechazado, errores |
| `info` | `#7DD3FC` | En curso, nuevo, loading |

Todos los pares texto/fondo cumplen WCAG AA (≥ 4,5:1; el texto `muted` nunca baja de 12 px).

### 2.3 Puntuación y estados

| Dominio | Valor | Etiqueta ES | Color | Pill |
|---|---|---|---|---|
| Score | ≥ 70 | — | `accent` | número + barra 4 segmentos |
| Score | 40–69 | — | `warning` | ídem |
| Score | `null` | Pendiente | `text/muted` | «—» + anillo vacío |
| Prospecto | `new` | Nuevo | `info` | punto + texto |
| Prospecto | `scored` | Puntuado | `success` | ídem |
| Prospecto | `pending_review` | Por revisar | `warning` | ídem |
| Prospecto | `dismissed` | Descartado | `danger` atenuado | ídem |
| Ejecución | `queued` | En cola | `text/muted` | ídem |
| Ejecución | `running` | En curso | `info` + pulso | ídem |
| Ejecución | `completed` | Completada | `success` | ídem |
| Ejecución | `partial` | Parcial | `warning` | ídem |
| Ejecución | `failed` | Fallida | `danger` | ídem |
| Borrador | `pending_review` | Pendiente de revisión | `warning` | ídem |
| Borrador | `approved` | Aprobado | `success` | ídem |
| Borrador | `rejected` | Rechazado | `danger` atenuado | ídem |
| Hallazgo | `fact` | HECHO | `success` | ídem |
| Hallazgo | `hypothesis` | HIPÓTESIS | `warning` | ídem |

## 3. Tipografía

- Familia: **Inter** (`ui-sans-serif`, `system-ui` de respaldo). Monoespaciada del sistema para IDs, dominios, URLs y citas.
- Números tabulares (`tabular-nums`) en scores, contadores, costes y horas.

| Rol | px / interlineado | Peso | Uso |
|---|---|---|---|
| Display | 30 / 38 | 700 | Título de acceso |
| H1 | 22 / 30 | 600 | Título de página (desktop) |
| H2 | 16 / 24 | 600 | Cabecera de tarjeta |
| Cuerpo | 14 / 22 | 400 | Texto por defecto |
| Pequeño | 13 / 20 | 400 | Filas de tabla densas, notas |
| Caption | 12 / 18 | 500 | Etiquetas, meta, chips |
| Micro | 11 / 16 | 600, `uppercase`, `tracking 0.08em` | Cejas y cabeceras de tabla |

- Máx. ~70 caracteres por línea en cuerpo. Citas en monoespaciada 13 px.

## 4. Espaciado, layout y forma

- **Escala**: base 4 px (`4/8/12/16/20/24/32/40/56`).
- **Radios**: controles e inputs 10 px; tarjetas 16 px (`rounded-2xl`); pills `full`.
- **Bordes**: 1 px; sin sombras duras. Elevación con `bg/elevated` + `border` + `shadow/pop` suave.
- **Sombras**: `shadow/glow` (halo esmeralda del CTA), `shadow/pop` (`0 16px 40px -20px rgba(0,0,0,0.9)`).
- **Foco**: `outline 2px accent/400, offset 2px`. Visible en teclado (`focus-visible`).
- **Layout desktop (1440)**: sidebar fija 256 px + contenido fluido; gutter 32 px; máx. de texto 72 caracteres.
- **Layout móvil (390)**: control segmentado arriba, tarjetas apiladas, paddings 16 px; áreas táctiles ≥ 44 px.
- **Motion**: 150–200 ms `ease-out`; skeletons con shimmer 1,5 s; pulso de "En curso" 1,6 s. `prefers-reduced-motion` desactiva animaciones.

## 5. Iconografía

- Trazo 1,6 px, esquinas redondeadas, 16 px en línea y 20 px en botones. Sin emojis.
- Set usado: búsqueda, reproducción (ejecutar), portapapeles, check, x, alerta, info, externo, chevron, flecha, candado, ojo, rayo (analizar), reloj/historial, objetivo, logout, filtro, calendario, brillito (hallazgo), refrescar, más, menú.

## 6. Componentes

| Componente | Variantes / estados |
|---|---|
| Botón | `primary` (esmeralda, texto oscuro), `secondary` (borde + elevated), `ghost`, `danger` (borde rojo tenue); hover, pressed, focus, disabled, loading (spinner) |
| Input | default, foco (borde acento + anillo 30 %), error (borde `danger` + mensaje), disabled; label siempre visible |
| Pill de estado | punto + texto; colores por §2.3; nunca solo color (texto + forma) |
| Tarjeta KPI | ceja micro, valor tabular 24 px, delta, nota de contexto |
| Fila de tabla | hover `bg/hover`, dividers `border/subtle`; fila "En curso" con punto pulsante y celdas atenuadas |
| Barra de score | 4 segmentos (intención/encaje/contacto/evidencia) logrados vs no logrados + número |
| Anillo de score | `conic-gradient` esmeralda, máscara radial; vacío si `score: null` |
| Tarjeta de hallazgo | badge HECHO/HIPÓTESIS + afirmación + cita monoespaciada + URL + fecha observada + confianza |
| Panel de borrador | aviso permanente `[BORRADOR SINTÉTICO · NO ENVIAR]`, cuerpo en `bg/inset`, refs de evidencias, acciones Copiar/Aprobar/Descartar; nota "solo el owner revisa" |
| Alerta | `info`, `warning`, `danger`; icono + título + acción inline |
| Empty | icono en anillo punteado, título, explicación, CTA primario |
| Error | banner superior + tarjeta con código mono + "Reintentar"; degradación visible |
| Skeleton | bloques `bg/elevated` + shimmer; estructura estable (sin saltos de layout) |
| Toast | inferior centrado, `bg/elevated` + borde fuerte; auto-hide 4 s |
| Paginación | "Mostrando 1–6 de 47" + páginas numeradas; estado estable durante recargas |
| Segmented control | móvil: Prospectos / Ejecuciones |
| Switch | apagado por defecto (programación diaria); disabled con nota |

## 7. Pantallas y estados (REG-51)

Rutas del contrato: `/acceso` (privado), `/dashboard`, `/dashboard/prospectos/[id]`. Referencias de frames: `design/mockups/REG-51.html` (`01·a` … `06·i`).

| Pantalla | default | loading | empty | error |
|---|---|---|---|---|
| Acceso | ✓ 01·a / 01·c (1440/390) | ✓ botón "Verificando…" · 01·d | n/a | ✓ credenciales inválidas · 01·b |
| Dashboard · Prospectos | ✓ 02·a / 02·b | ✓ skeletons · 06·a / 06·d | ✓ sin prospectos + CTA · 06·b / 06·e | ✓ banner + reintento · 06·c / 06·g |
| Dashboard · Ejecuciones | ✓ 03·a / 03·b | ✓ mismo patrón de skeletons que 06·a; la fila "En curso" muestra progreso · 03 | ✓ sin ejecuciones + CTA · 06·f | ✓ mismo patrón de banner/reintento que 06·c; códigos por fila · 03 |
| Detalle de prospecto | ✓ 04·a / 04·b | ✓ skeletons · 06·h | ✓ sin análisis (`score: null`) · 04·d | ✓ no encontrado/inaccesible · 06·i |
| Variante de datos | ✓ 04·c (50/100 bajo umbral, con hipótesis) | — | — | — |
| Revisión de borrador | ✓ pendiente/aprobado/rechazado · 05·a–c | ✓ copiando | — | ✓ fallo al copiar (fallback manual) · 05·d |

Acciones reflejadas: **Iniciar búsqueda** (`runProspectSearch`), **Analizar** (`analyzeProspect`), **Copiar borrador** (portapapeles), **Aprobar / Descartar** (`reviewDraft`, owner). Ninguna acción envía mensajes.

## 8. Copys fijos (glosario ES)

- Puntuación (no "score" en etiquetas), Ejecución, Evidencia, Hallazgo, Borrador, Encaje, Intención, Vía de contacto.
- Estados: En cola / En curso / Completada / Parcial / Fallida; Nuevo / Puntuado / Por revisar / Descartado; Pendiente de revisión / Aprobado / Rechazado; HECHO / HIPÓTESIS.
- Umbral experimental: "Umbral de borrador: 70/100".
- Sin evidencia: "Pendiente — sin evidencia suficiente".
- Borrador: prefijo obligatorio `[BORRADOR SINTÉTICO · NO ENVIAR]` + "El MVP no envía mensajes: copia el texto y envíalo manualmente."
- Costes en euros con coma decimal (`€0,42`); fechas `21 dic 2026` y horas `09:41`.

## 9. Snippet de configuración Tailwind

```js
// tailwind.config (extracto; colores = tokens de §2)
colors: {
  base: "#0A0E0D", surface: "#101514", elevated: "#151B19",
  inset: "#0D1211", hover: "#1A211F",
  line: { subtle: "#1E2624", DEFAULT: "#27312E", strong: "#36423E" },
  content: { primary: "#F4F7F6", secondary: "#ADB8B4", muted: "#77857F" },
  accent: { 300: "#6EE7B7", 400: "#34D399", 500: "#10B981", 600: "#059669",
            glow: "rgba(52,211,153,0.14)" },
  danger: { 300: "#FCA5A5", 400: "#F87171", 500: "#EF4444" },
  warn: { 300: "#FCD34D", 400: "#FBBF24", 500: "#F59E0B" },
  info: { 300: "#7DD3FC", 400: "#38BDF8" },
},
fontFamily: {
  sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
  mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
},
boxShadow: {
  glow: "0 0 24px -6px rgba(52,211,153,0.45)",
  pop: "0 16px 40px -20px rgba(0,0,0,0.9)",
}
```

## 10. Accesibilidad

- Contraste AA verificado en todos los pares de §2.1–2.2.
- Estados nunca solo por color: siempre texto + icono/punto.
- Foco visible con `accent/400`; orden de tabulación lógico; `aria-live` para toasts; labels en todos los inputs; tablas con `<th scope>`.
- Áreas táctiles ≥ 44 px en móvil; animaciones respetan `prefers-reduced-motion`.
