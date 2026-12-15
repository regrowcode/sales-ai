-- ============================================================================
-- REG-48 · Migración 4 — Contrato de escritura de run (historial append-only)
-- ----------------------------------------------------------------------------
-- Impide por base de datos, contra cualquier vía de escritura:
--  - insertar una ejecución en estado terminal o con timestamps/resultados;
--  - manipular identidad, timestamps o campos de resultado fuera del contrato;
--  - borrar ejecuciones (directa o en cascada desde la app).
--
-- La aplicación no usa rol privilegiado: las escrituras pasan por contratos
-- mínimos (RPC `create_run` / updates de estado) bajo el rol `authenticated`;
-- este trigger impone el contrato de forma invariante.
-- ============================================================================

-- Quitar el borrado directo para el rol de aplicación.
REVOKE DELETE ON public.run FROM authenticated;

-- Sustituir el trigger de transición por el contrato completo.
DROP TRIGGER IF EXISTS run_transition_trigger ON public.run;
DROP FUNCTION IF EXISTS public.enforce_run_transition();

CREATE OR REPLACE FUNCTION public.enforce_run_contract()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- INSERT: solo nacer como 'queued', sin timestamps ni resultados; id y
  -- timestamps los genera el sistema (el cliente NO puede elegirlos).
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'queued' THEN
      RAISE EXCEPTION 'a run must be created as queued' USING ERRCODE = '23000';
    END IF;
    IF NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL
       OR NEW.total_found IS NOT NULL OR NEW.total_scored IS NOT NULL
       OR NEW.cost_estimate IS NOT NULL OR NEW.error_code IS NOT NULL THEN
      RAISE EXCEPTION 'run timestamps and result fields are system-managed'
        USING ERRCODE = '23000';
    END IF;
    -- id y timestamps de alta, siempre del sistema (ignora lo que envíe el cliente).
    NEW.id := public.gen_random_uuid();
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  -- DELETE: prohibido (historial append-only).
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'runs are immutable and cannot be deleted' USING ERRCODE = '23000';
  END IF;

  -- UPDATE: identidad inmutable.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'run identity is immutable' USING ERRCODE = '23000';
  END IF;

  -- Timestamps gestionados por el sistema (no manipulables por el llamante).
  IF NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.finished_at IS DISTINCT FROM OLD.finished_at THEN
    RAISE EXCEPTION 'run timestamps are system-managed' USING ERRCODE = '23000';
  END IF;

  -- Máquina de estados (sin reabrir terminales).
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status IN ('completed', 'partial', 'failed') THEN
      RAISE EXCEPTION 'run is terminal and cannot transition' USING ERRCODE = '23000';
    END IF;
    IF OLD.status = 'queued' AND NEW.status NOT IN ('running', 'failed') THEN
      RAISE EXCEPTION 'invalid run transition queued -> %', NEW.status
        USING ERRCODE = '23000';
    END IF;
    IF OLD.status = 'running' AND NEW.status NOT IN ('completed', 'partial', 'failed') THEN
      RAISE EXCEPTION 'invalid run transition running -> %', NEW.status
        USING ERRCODE = '23000';
    END IF;
  END IF;

  -- Resultados solo en la transición running -> terminal.
  IF NOT (OLD.status = 'running' AND NEW.status IN ('completed', 'partial', 'failed')) THEN
    IF NEW.total_found IS DISTINCT FROM OLD.total_found
       OR NEW.total_scored IS DISTINCT FROM OLD.total_scored
       OR NEW.cost_estimate IS DISTINCT FROM OLD.cost_estimate
       OR NEW.error_code IS DISTINCT FROM OLD.error_code THEN
      RAISE EXCEPTION 'run result fields are only settable on completion'
        USING ERRCODE = '23000';
    END IF;
  END IF;

  -- Marcas de tiempo de transición (sistema).
  IF NEW.status = 'running' AND OLD.status = 'queued' THEN
    NEW.started_at := now();
  END IF;
  IF NEW.status IN ('completed', 'partial', 'failed') AND OLD.status <> NEW.status THEN
    NEW.finished_at := now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER run_contract_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.run
  FOR EACH ROW EXECUTE FUNCTION public.enforce_run_contract();

-- ---------------------------------------------------------------------------
-- create_run: idempotencia estricta. La misma clave en una campaña distinta es
-- conflicto (incluso en carrera), no un acierto idempotente.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_run(
  p_campaign_id     uuid,
  p_idempotency_key text
)
RETURNS public.run
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_org uuid;
  v_run public.run;
BEGIN
  SELECT c.organization_id INTO v_org
    FROM public.campaign c
   WHERE c.id = p_campaign_id;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'campaign not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_org_member(v_org) THEN
    RAISE EXCEPTION 'not a member of the campaign organization' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_run
    FROM public.run r
   WHERE r.organization_id = v_org
     AND r.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_run.campaign_id = p_campaign_id THEN
      RETURN v_run; -- idempotente (misma clave, misma campaña)
    END IF;
    RAISE EXCEPTION 'idempotency key already used for a different campaign'
      USING ERRCODE = '40900';
  END IF;

  BEGIN
    INSERT INTO public.run (organization_id, campaign_id, idempotency_key, status)
    VALUES (v_org, p_campaign_id, p_idempotency_key, 'queued')
    RETURNING * INTO v_run;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_run
      FROM public.run r
     WHERE r.organization_id = v_org
       AND r.idempotency_key = p_idempotency_key;
    IF FOUND THEN
      IF v_run.campaign_id = p_campaign_id THEN
        RETURN v_run;
      END IF;
      RAISE EXCEPTION 'idempotency key already used for a different campaign'
        USING ERRCODE = '40900';
    END IF;
    RAISE EXCEPTION 'another run is already active' USING ERRCODE = '40901';
  END;

  RETURN v_run;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_run(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Índices alineados con las listas paginadas (orden estable created_at+id).
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS campaign_org_created_idx
  ON public.campaign (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS run_org_created_idx
  ON public.run (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS prospect_org_created_idx
  ON public.prospect (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_org_created_idx
  ON public.evidence (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS draft_org_created_idx
  ON public.draft (organization_id, created_at DESC, id DESC);
