-- ============================================================================
-- REG-48 · Migración 1 — Esquema relacional del MVP (persistencia y aislamiento)
-- ----------------------------------------------------------------------------
-- Ámbito: organization, organization_member, campaign, run, prospect,
--         evidence, draft. Claves compuestas para aislamiento por organización,
-- restricciones únicas para idempotencia/dedup y una única ejecución activa
-- GLOBAL (ADR 0001). RLS se añade en la migración siguiente; RLS queda
-- auto-habilitado por el backend sobre toda tabla nueva (sin política = sin
-- acceso a anon/authenticated).
--
-- Sin operaciones destructivas: solo CREATE/ALTER aditivos. La recuperación
-- local es `aws amplifygen3 local reset` (replay de migraciones + seed).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Extensiones
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- organization
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organization (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- organization_member (vínculo identidad <-> organización)
-- user_id es text: coincide con auth.user.id (identidad BetterAuth).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organization_member (
  organization_id uuid        NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id         text        NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
  role            text        NOT NULL CHECK (role IN ('owner', 'member')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

CREATE INDEX IF NOT EXISTS organization_member_user_idx
  ON organization_member (user_id);

-- ---------------------------------------------------------------------------
-- campaign
-- UNIQUE (organization_id, id) habilita la FK compuesta de run/prospect.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS campaign (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name            text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  sector          text        NOT NULL CHECK (length(btrim(sector)) BETWEEN 1 AND 200),
  market          text        NOT NULL CHECK (length(btrim(market)) BETWEEN 1 AND 200),
  query           text        NOT NULL CHECK (length(btrim(query)) BETWEEN 1 AND 2000),
  max_results     integer     NOT NULL CHECK (max_results BETWEEN 1 AND 1000),
  enabled         boolean     NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE INDEX IF NOT EXISTS campaign_org_idx ON campaign (organization_id);

-- ---------------------------------------------------------------------------
-- run
-- Estados: queued/running/completed/partial/failed. Terminológicos: no pueden
-- reabrirse (trigger en esta misma migración).
--  - UNIQUE (organization_id, idempotency_key): idempotencia por org.
--  - Índice único parcial `run_one_active_global_idx`: a lo sumo UNA ejecución
--    activa (queued|running) en TODA la base (concurrencia global del ADR).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS run (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid          NOT NULL,
  campaign_id      uuid          NOT NULL,
  idempotency_key  text          NOT NULL
                    CHECK (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$'),
  status           text          NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
  started_at       timestamptz,
  finished_at      timestamptz,
  total_found      integer       CHECK (total_found IS NULL OR total_found >= 0),
  total_scored     integer       CHECK (total_scored IS NULL OR total_scored >= 0),
  cost_estimate    numeric(12,4) CHECK (cost_estimate IS NULL OR cost_estimate >= 0),
  error_code       text,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, campaign_id)
    REFERENCES campaign(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS run_org_idx ON run (organization_id);
CREATE INDEX IF NOT EXISTS run_campaign_idx ON run (organization_id, campaign_id);
CREATE INDEX IF NOT EXISTS run_status_idx
  ON run (status) WHERE status IN ('queued', 'running');

-- Una única ejecución activa GLOBAL (ADR 0001: "una ejecución a la vez").
CREATE UNIQUE INDEX IF NOT EXISTS run_one_active_global_idx
  ON run ((1)) WHERE status IN ('queued', 'running');

-- ---------------------------------------------------------------------------
-- prospect
-- UNIQUE (organization_id, normalized_domain): deduplicación por org.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prospect (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid        NOT NULL,
  campaign_id       uuid,
  normalized_domain text        NOT NULL
                      CHECK (length(btrim(normalized_domain)) BETWEEN 1 AND 512),
  name              text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  website           text,
  score             integer     CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  score_reasons     jsonb,
  status            text        NOT NULL DEFAULT 'new'
                      CHECK (status IN ('new', 'scored', 'pending_review', 'dismissed')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id) REFERENCES organization(id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, campaign_id)
    REFERENCES campaign(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, normalized_domain)
);

CREATE INDEX IF NOT EXISTS prospect_org_idx ON prospect (organization_id);
CREATE INDEX IF NOT EXISTS prospect_campaign_idx
  ON prospect (organization_id, campaign_id) WHERE campaign_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- evidence
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS evidence (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL,
  prospect_id     uuid        NOT NULL,
  source_url      text        NOT NULL CHECK (length(source_url) BETWEEN 1 AND 2048),
  observed_at     timestamptz NOT NULL,
  excerpt         text        CHECK (excerpt IS NULL OR length(excerpt) <= 4000),
  signal_kind     text        NOT NULL CHECK (signal_kind IN ('intent', 'fact')),
  confidence      integer     CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, prospect_id)
    REFERENCES prospect(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, id)
);

CREATE INDEX IF NOT EXISTS evidence_prospect_idx
  ON evidence (organization_id, prospect_id);

-- ---------------------------------------------------------------------------
-- draft (borrador para revisión humana; sin envío automático)
-- evidence_ids es una lista soft de referencias a evidence (validada en dominio).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS draft (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL,
  prospect_id     uuid        NOT NULL,
  body            text        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 20000),
  evidence_ids    uuid[]      NOT NULL DEFAULT '{}',
  status          text        NOT NULL DEFAULT 'pending_review'
                    CHECK (status IN ('pending_review', 'approved', 'rejected')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, prospect_id)
    REFERENCES prospect(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, id)
);

CREATE INDEX IF NOT EXISTS draft_prospect_idx
  ON draft (organization_id, prospect_id);

-- ---------------------------------------------------------------------------
-- Disparador genérico updated_at
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization', 'campaign', 'run', 'prospect', 'draft']
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I_touch_updated_at ON %I;
       CREATE TRIGGER %I_touch_updated_at
         BEFORE UPDATE ON %I
         FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at()',
      t, t, t, t
    );
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Máquina de estados de run: transiciones atómicas y sin reabrir terminales.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_run_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  -- Estados terminales no se reabren.
  IF OLD.status IN ('completed', 'partial', 'failed') THEN
    RAISE EXCEPTION 'run % is terminal (%) and cannot transition to %',
      OLD.id, OLD.status, NEW.status
      USING ERRCODE = '23000'; -- integrity_constraint_violation
  END IF;

  IF OLD.status = 'queued' AND NEW.status NOT IN ('running', 'failed') THEN
    RAISE EXCEPTION 'invalid run transition queued -> %', NEW.status
      USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'running' AND NEW.status NOT IN ('completed', 'partial', 'failed') THEN
    RAISE EXCEPTION 'invalid run transition running -> %', NEW.status
      USING ERRCODE = '23000';
  END IF;

  IF NEW.status = 'running' AND OLD.status = 'queued' AND NEW.started_at IS NULL THEN
    NEW.started_at := now();
  END IF;

  IF NEW.status IN ('completed', 'partial', 'failed') THEN
    NEW.finished_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS run_transition_trigger ON run;
CREATE TRIGGER run_transition_trigger
  BEFORE UPDATE ON run
  FOR EACH ROW EXECUTE FUNCTION public.enforce_run_transition();
