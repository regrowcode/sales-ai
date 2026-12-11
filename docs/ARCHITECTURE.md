# Arquitectura v0.1 — propuesta pendiente de spike

## Flujo
Dashboard Next.js → API/autorización → solicitud de ejecución persistida → worker Lambda → SearchProvider → Research → Score → Draft → persistencia → dashboard. EventBridge Scheduler activa el mismo worker/contrato de ejecución; no depende del navegador. Las cuatro etapas son módulos TypeScript, no cuatro servicios independientes.

## Infraestructura
Preferencia: AWS Amplify Gen 3 para hosting, auth, PostgreSQL y Data API. Lambda externa con acceso de servicio documentado y mínimo privilegio; EventBridge Scheduler; secretos de servidor y CloudWatch. Confirmar disponibilidad regional, autenticación servicio a servicio, RLS, entorno local, hosting Next.js y facturación antes de fijar versión. Si no es viable, documentar alternativa Gen 2 y revisar el cambio de persistencia (Amplify Data/DynamoDB o PostgreSQL independiente) con el fundador. No instalar ni desplegar por defecto.

## Entidades lógicas iniciales (no migraciones todavía)
- Organization: id, name. Una organización inicial; sin onboarding público.
- Campaign: id, organization_id, sector, market, query, max_results, enabled.
- Run: id, organization_id, campaign_id, idempotency_key, status, timestamps, counts, cost_estimate, error_code. Estado queued/running/completed/partial/failed; clave única por org y ejecución lógica.
- Prospect: id, organization_id, normalized_domain, name, website, score, score_reasons, status, timestamps. Unicidad por org y dominio canónico; separar oportunidades si luego hay varias por empresa.
- Evidence: id, organization_id, prospect_id, source_url, observed_at, excerpt, signal_kind, confidence. No guardar páginas completas por defecto.
- Draft: id, organization_id, prospect_id, body, evidence_ids, status, created_at. Estado pending_review/approved/rejected; aprobación no dispara envío.

## Contratos de dominio propuestos
SearchProvider.search(input, limits) → SearchResult[]. ResearchProvider.analyze(result) → Evidence[]. score(prospect, evidence) → ScoreResult. DraftProvider.create(prospect, evidence, offer) → Draft. Validación de esquemas y tests con adaptadores fake. Scoring determinista para una misma entrada; IA propone señales con fuentes, no controla acciones privilegiadas.

## Seguridad y fiabilidad
Rechazo de URLs privadas y redirecciones inseguras; aislamiento de instrucciones de contenido web. Idempotencia y bloqueo de ejecuciones solapadas; reintentos acotados, deadline inferior al timeout Lambda, persistir progreso y errores parciales. Si se supera capacidad, evaluar SQS o Step Functions. Límite explícito por ejecución y día. Scheduler apagado hasta autorización. Roles y credenciales separados; ningún acceso anónimo a prospectos. Logs redactados. Verificar licencias y política de datos de las fuentes.

## Spike de mañana
Probar localmente auth + tabla + acceso de worker + prueba negativa de permisos; validar comandos y versiones actuales. Seleccionar proveedor de búsqueda según costo, licencia y relevancia, con fixtures primero. Proponer región, presupuesto y estrategia de deployment/rollback para aprobación. Decisión registrada como ADR antes de infraestructura real.

## Referencias oficiales (consultadas 2026-12-09)
- https://docs.aws.amazon.com/amplify/latest/userguide/deploy-backend.html
- https://docs.aws.amazon.com/amplify/latest/userguide/backend-lambda.html
- https://docs.aws.amazon.com/amplify/latest/userguide/backend-local.html
- https://docs.amplify.aws/nextjs/build-a-backend/functions/scheduling-functions/
- https://opencode.ai/docs/instructions
- https://opencode.ai/docs/agents
