-- ============================================================================
-- REG-48 · Migración 3 — draft_evidence (vínculo relacional con FK compuestas)
-- ----------------------------------------------------------------------------
-- Sustituye `draft.evidence_ids uuid[]` (sin integridad referencial) por una
-- tabla relacional `draft_evidence` con FK compuestas que garantizan, a nivel
-- de base, que el borrador y su evidencia comparten organización Y prospecto.
--
-- Migración COMPATIBLE y no destructiva:
--  1) INVENTARÍA todos los vínculos legacy (huérfanos, cruzados y duplicados) y
--     concilia conteos e identidades; si hay anomalía, ABORTA transaccionalmente
--     ANTES del DROP conservando los datos (la columna legacy se mantiene).
--  2) Si todo concilia, rellena la tabla nueva y, en la MISMA transacción,
--     retira la columna legacy (conciliación exacta antes de retirar columna).
--  El DDL previo (constraints/tabla) es re-entrante: un aborto de la
--  conciliación deja la base re-aplicable sin DDL a medias.
-- ============================================================================

-- Claves únicas ampliadas para habilitar las FK de 3 columnas
-- (organization_id, id, prospect_id). Re-entrante (solo si no existen).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'draft_org_id_prospect_key'
       AND conrelid = 'public.draft'::regclass
  ) THEN
    ALTER TABLE public.draft
      ADD CONSTRAINT draft_org_id_prospect_key UNIQUE (organization_id, id, prospect_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'evidence_org_id_prospect_key'
       AND conrelid = 'public.evidence'::regclass
  ) THEN
    ALTER TABLE public.evidence
      ADD CONSTRAINT evidence_org_id_prospect_key UNIQUE (organization_id, id, prospect_id);
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.draft_evidence (
  organization_id uuid        NOT NULL,
  draft_id        uuid        NOT NULL,
  evidence_id     uuid        NOT NULL,
  prospect_id     uuid        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, evidence_id),
  -- Mismo org + prospecto que el borrador.
  FOREIGN KEY (organization_id, draft_id, prospect_id)
    REFERENCES public.draft(organization_id, id, prospect_id) ON DELETE CASCADE,
  -- Mismo org + prospecto que la evidencia.
  FOREIGN KEY (organization_id, evidence_id, prospect_id)
    REFERENCES public.evidence(organization_id, id, prospect_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS draft_evidence_org_idx
  ON public.draft_evidence (organization_id);
CREATE INDEX IF NOT EXISTS draft_evidence_prospect_idx
  ON public.draft_evidence (organization_id, prospect_id);
CREATE INDEX IF NOT EXISTS draft_evidence_evidence_idx
  ON public.draft_evidence (organization_id, evidence_id);

-- ---------------------------------------------------------------------------
-- Inventario, conciliación, backfill y retirada de la columna legacy EN UNA
-- SOLA transacción. Aborta (rollback total del bloque) ante huérfanos,
-- cruzados o duplicados; la columna y los datos legacy quedan intactos.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_total    bigint;
  v_valid    bigint;
  v_distinct bigint;
BEGIN
  SELECT count(*) INTO v_total
    FROM public.draft d, unnest(d.evidence_ids) AS ev(id);

  SELECT count(*) INTO v_valid
    FROM public.draft d
    JOIN LATERAL unnest(d.evidence_ids) AS ev(id) ON true
    JOIN public.evidence e
      ON e.id = ev.id
     AND e.organization_id = d.organization_id
     AND e.prospect_id = d.prospect_id;

  SELECT count(DISTINCT (d.id, ev.id)) INTO v_distinct
    FROM public.draft d, unnest(d.evidence_ids) AS ev(id);

  IF v_valid <> v_total OR v_distinct <> v_total THEN
    RAISE EXCEPTION
      'draft_evidence migration aborted: legacy links do not reconcile (total %, valid %, distinct %)',
      v_total, v_valid, v_distinct
      USING ERRCODE = '23000';
  END IF;

  -- Backfill solo tras conciliar TODO (idempotente por PK).
  INSERT INTO public.draft_evidence (organization_id, draft_id, evidence_id, prospect_id)
  SELECT d.organization_id, d.id, e.id, d.prospect_id
    FROM public.draft d
    JOIN LATERAL unnest(d.evidence_ids) AS ev(id) ON true
    JOIN public.evidence e
      ON e.id = ev.id
     AND e.organization_id = d.organization_id
     AND e.prospect_id = d.prospect_id
  ON CONFLICT (draft_id, evidence_id) DO NOTHING;

  -- Retira la columna legacy en la MISMA transacción que la conciliación.
  EXECUTE 'ALTER TABLE public.draft DROP COLUMN IF EXISTS evidence_ids';
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS y grants para draft_evidence (mismo aislamiento que draft/evidence).
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, DELETE ON public.draft_evidence TO authenticated;

DROP POLICY IF EXISTS draft_evidence_select ON public.draft_evidence;
CREATE POLICY draft_evidence_select ON public.draft_evidence
  FOR SELECT TO authenticated
  USING (public.is_org_member(organization_id));

DROP POLICY IF EXISTS draft_evidence_insert ON public.draft_evidence;
CREATE POLICY draft_evidence_insert ON public.draft_evidence
  FOR INSERT TO authenticated
  WITH CHECK (public.is_org_member(organization_id));

DROP POLICY IF EXISTS draft_evidence_delete ON public.draft_evidence;
CREATE POLICY draft_evidence_delete ON public.draft_evidence
  FOR DELETE TO authenticated
  USING (public.is_org_member(organization_id));

-- ---------------------------------------------------------------------------
-- RPC create_draft: crea borrador + vínculos en UNA transacción. Inserta
-- EXACTAMENTE los IDs solicitados; la FK compuesta rechaza inexistentes,
-- cruzados o de otro prospecto y revierte TODO (sin segundo SELECT que pudiera
-- silenciar vínculos si la evidencia desaparece). Límite explícito de vínculos.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_draft(
  p_prospect_id  uuid,
  p_body         text,
  p_evidence_ids uuid[]
)
RETURNS public.draft
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_org   uuid;
  v_draft public.draft;
BEGIN
  IF cardinality(p_evidence_ids) > 50 THEN
    RAISE EXCEPTION 'too many evidence links (max 50)' USING ERRCODE = '22023';
  END IF;

  SELECT p.organization_id INTO v_org
    FROM public.prospect p
   WHERE p.id = p_prospect_id;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'prospect not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_org_member(v_org) THEN
    RAISE EXCEPTION 'not a member of the prospect organization' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.draft (organization_id, prospect_id, body, status)
  VALUES (v_org, p_prospect_id, p_body, 'pending_review')
  RETURNING * INTO v_draft;

  -- Inserta exactamente los IDs solicitados; la FK revierte ante cualquier
  -- inexistente/cruzado. Sin SELECT intermedio que silencie vínculos.
  INSERT INTO public.draft_evidence (organization_id, draft_id, evidence_id, prospect_id)
  SELECT v_org, v_draft.id, ev.id, p_prospect_id
    FROM unnest(p_evidence_ids) AS ev(id);

  RETURN v_draft;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_draft(uuid, text, uuid[]) TO authenticated;
