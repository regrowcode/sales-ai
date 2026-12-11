# PRD v0.1 — Regrowcode Sales AI
Estado: borrador para aprobación. Fecha: 2026-12-09.

## Problema y usuario
El fundador de Regrowcode dedica demasiado tiempo a encontrar clientes manualmente. El producto debe encontrar, investigar y priorizar oportunidades para que el fundador decida a quién contactar.

## Hipótesis inicial (editable)
Agencias digitales que requieren socios white-label de desarrollo web/software. Primer mercado propuesto: España; lenguaje español. No es una decisión definitiva: validar oferta, región y fuentes con el fundador. Alternativas: inmobiliarias y startups, mercados EE. UU. y Latinoamérica.

## MVP
1. Acceso privado para el fundador y dashboard básico de prospectos y ejecuciones.
2. Una campaña configurable: sector, mercado, consulta y máximo de resultados. Ejecución manual inicialmente y programación diaria después.
3. Hunter: buscar empresas o solicitudes públicas mediante un proveedor autorizado; normalizar dominio, título y fuente.
4. Research: extraer evidencia verificable y distinguir intención de compra de inferencia comercial.
5. Scoring: reglas explicables (intención 40, encaje 30, evidencia 20, vía de contacto empresarial pública 10); sin evidencia suficiente, marcar pendiente. Umbral experimental 70/100.
6. Outreach: borrador personalizado, basado en evidencias, para revisión y copia manual. Sin envío automático.
7. Historial de ejecuciones, estados, deduplicación, errores, consumo estimado y límites.

## Aceptación end-to-end
Un usuario autorizado inicia una campaña, el worker procesa resultados, guarda fuentes y puntuaciones, elimina duplicados y muestra prospectos y borradores en el dashboard. Una repetición de la misma entrada no duplica registros. Fallos externos no corrompen estados. El flujo puede probarse con fixtures sin gasto externo. El scheduler reproduce el mismo flujo cuando esté habilitado explícitamente.

## Métricas de validación
Piloto: revisar manualmente hasta 20 resultados/día (objetivo, no promesa), proporción con evidencia verificable, proporción útiles para contacto, horas ahorradas, coste por prospecto útil. Medir respuestas y reuniones de forma manual. Tras 30–50 resultados revisados, ajustar segmento y scoring; no confundir cantidad con demanda real.

## Fuera del MVP
CRM avanzado, envío masivo, scraping de plataformas restringidas, automatización LinkedIn/WhatsApp, facturación, multi-tenancy completo, múltiples proveedores simultáneos, app móvil y agentes autónomos complejos.
