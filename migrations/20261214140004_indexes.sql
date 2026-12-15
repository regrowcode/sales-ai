-- ============================================================================
-- REG-48 · Migración 5 — Índices de cobertura de FK compuestas y de listados
-- ----------------------------------------------------------------------------
-- Índices alineados con las FK de 3 columnas y con las consultas por
-- organización (cascadas y joins borrador/evidencia), más los índices de las
-- listas paginadas con orden estable (created_at DESC, id DESC), incluidas las
-- listas por prospecto (evidence/draft).
-- ============================================================================

CREATE INDEX IF NOT EXISTS draft_evidence_draft_fk_idx
  ON public.draft_evidence (organization_id, draft_id, prospect_id);

CREATE INDEX IF NOT EXISTS draft_evidence_evidence_fk_idx
  ON public.draft_evidence (organization_id, evidence_id, prospect_id);

-- Listas por (org, prospecto) con orden estable: evidence y draft.
CREATE INDEX IF NOT EXISTS evidence_org_prospect_created_idx
  ON public.evidence (organization_id, prospect_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS draft_org_prospect_created_idx
  ON public.draft (organization_id, prospect_id, created_at DESC, id DESC);
