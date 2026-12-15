-- ============================================================================
-- REG-48 · Seed ficticio repetible (datos de prueba, NO oportunidades reales)
-- ----------------------------------------------------------------------------
-- Idempotente: claves fijas + ON CONFLICT DO NOTHING. Re-ejecutable sin duplicar.
-- Las membresías se vinculan por email (auth."user"); ejecuta el seed DESPUÉS de
-- crear los usuarios de prueba (credenciales efímeras, ver db-integration-setup).
-- No crea ejecuciones: el historial de run lo construyen los tests vía el
-- contrato de escritura (una única ejecución activa GLOBAL).
-- ============================================================================

-- Organizaciones ficticias
INSERT INTO public.organization (id, name) VALUES
  ('11111111-1111-1111-1111-111111111111', 'Acme Digital (ficticia)'),
  ('22222222-2222-2222-2222-222222222222', 'Beta Studio (ficticia)')
ON CONFLICT (id) DO NOTHING;

-- Membresías (por email; usuario debe existir en auth antes del seed)
INSERT INTO public.organization_member (organization_id, user_id, role)
SELECT '11111111-1111-1111-1111-111111111111'::uuid, u.id, 'owner'
  FROM auth."user" u WHERE u.email = 'owner-a@example.test'
ON CONFLICT (organization_id, user_id) DO NOTHING;

INSERT INTO public.organization_member (organization_id, user_id, role)
SELECT '11111111-1111-1111-1111-111111111111'::uuid, u.id, 'member'
  FROM auth."user" u WHERE u.email = 'member-a@example.test'
ON CONFLICT (organization_id, user_id) DO NOTHING;

INSERT INTO public.organization_member (organization_id, user_id, role)
SELECT '22222222-2222-2222-2222-222222222222'::uuid, u.id, 'owner'
  FROM auth."user" u WHERE u.email = 'owner-b@example.test'
ON CONFLICT (organization_id, user_id) DO NOTHING;

INSERT INTO public.organization_member (organization_id, user_id, role)
SELECT '22222222-2222-2222-2222-222222222222'::uuid, u.id, 'member'
  FROM auth."user" u WHERE u.email = 'member-b@example.test'
ON CONFLICT (organization_id, user_id) DO NOTHING;

-- Campañas
INSERT INTO public.campaign (id, organization_id, name, sector, market, query, max_results, enabled) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'Agencias digitales ES', 'desarrollo-web', 'ES', 'agencias digitales white-label', 20, true),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222',
   'Startups LATAM', 'software', 'LATAM', 'startups que subcontratan desarrollo', 10, false)
ON CONFLICT (id) DO NOTHING;

-- Prospectos ficticios
INSERT INTO public.prospect (id, organization_id, campaign_id, normalized_domain, name, website, score, score_reasons, status) VALUES
  ('eeeeeeee-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'aaaaaaaa-0000-0000-0000-000000000001', 'acme-demo.es', 'Acme Demo SL (ficticia)',
   'https://acme-demo.example', 42, '[{"signal":"fact","reason":"dominio normalizado"}]', 'scored'),
  ('eeeeeeee-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111',
   'aaaaaaaa-0000-0000-0000-000000000001', 'otra-agenciadigital.es', 'Otra Agencia (ficticia)',
   'https://otra-agenciadigital.example', null, null, 'new'),
  ('eeeeeeee-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222',
   'bbbbbbbb-0000-0000-0000-000000000001', 'startup-uno.dev', 'Startup Uno (ficticia)',
   'https://startup-uno.example', 55, '[{"signal":"fact","reason":"semilla factual"}]', 'scored')
ON CONFLICT (id) DO NOTHING;

-- Evidencias ficticias
INSERT INTO public.evidence (id, organization_id, prospect_id, source_url, observed_at, excerpt, signal_kind, confidence) VALUES
  ('ffffffff-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'eeeeeeee-0000-0000-0000-000000000001', 'https://example.com/acme-demo/about',
   now() - interval '1 hour', 'Sitio corporativo de la empresa ficticia.', 'fact', 95),
  ('ffffffff-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222',
   'eeeeeeee-0000-0000-0000-000000000003', 'https://example.com/startup-uno/about',
   now() - interval '1 hour', 'Sitio corporativo de la empresa ficticia.', 'fact', 90)
ON CONFLICT (id) DO NOTHING;

-- Borradores ficticios (pendientes de revisión humana; sin envío)
INSERT INTO public.draft (id, organization_id, prospect_id, body, status) VALUES
  ('99999999-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'eeeeeeee-0000-0000-0000-000000000001',
   'Borrador de ejemplo (ficticio) para revisión humana.',
   'pending_review'),
  ('99999999-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222',
   'eeeeeeee-0000-0000-0000-000000000003',
   'Borrador de ejemplo (ficticio) para revisión humana.',
   'pending_review')
ON CONFLICT (id) DO NOTHING;

-- Vínculos borrador <-> evidencia (FK compuestas, mismo org+prospecto)
INSERT INTO public.draft_evidence (organization_id, draft_id, evidence_id, prospect_id) VALUES
  ('11111111-1111-1111-1111-111111111111',
   '99999999-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001'),
  ('22222222-2222-2222-2222-222222222222',
   '99999999-0000-0000-0000-000000000002',
   'ffffffff-0000-0000-0000-000000000002',
   'eeeeeeee-0000-0000-0000-000000000003')
ON CONFLICT (draft_id, evidence_id) DO NOTHING;
