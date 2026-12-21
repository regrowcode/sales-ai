-- REG-50. Legacy rows are not promoted to trusted evidence: REG-49 did not
-- record which rows were written by its signed completion function.
ALTER TABLE public.run ADD UNIQUE (organization_id, id);
ALTER TABLE public.evidence ADD COLUMN hunter_run_id uuid,
  ADD FOREIGN KEY (organization_id, hunter_run_id) REFERENCES public.run (organization_id, id);
CREATE INDEX evidence_hunter_prospect_idx
  ON public.evidence (organization_id, prospect_id, id) WHERE hunter_run_id IS NOT NULL;

ALTER TABLE public.draft ADD COLUMN provenance text
  CHECK (provenance IS NULL OR provenance = 'synthetic');
-- Reserve the official presentation marker without backfilling/relabeling any
-- legacy rows. Official readers trust the analysis relation, never body text.
ALTER TABLE public.draft ADD CONSTRAINT draft_official_marker_reserved
  CHECK (provenance IS NOT NULL OR NOT starts_with(
    ltrim(body, E' \t\r\n'), '[BORRADOR SINTÉTICO · NO ENVIAR]')) NOT VALID;
ALTER TABLE public.prospect ADD COLUMN score_provenance text
  CHECK (score_provenance IS NULL OR (score_provenance = 'synthetic' AND score IS NOT NULL));

CREATE TABLE public.prospect_analysis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  prospect_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$'),
  claim_hash bytea NOT NULL CHECK (octet_length(claim_hash) = 32),
  lease_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  utc_day date NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','scored','insufficient_evidence','failed')),
  findings jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(findings) = 'array'),
  score smallint CHECK (score BETWEEN 0 AND 100),
  score_reasons jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(score_reasons) = 'array'),
  score_version text NOT NULL DEFAULT 'reg50-v1',
  provenance text NOT NULL DEFAULT 'synthetic' CHECK (provenance = 'synthetic'),
  draft_id uuid UNIQUE,
  error_code text CHECK (error_code IN (
    'ANALYSIS_TIMEOUT','ANALYSIS_INVALID_OUTPUT','ANALYSIS_PROVIDER_FAILED','ANALYSIS_PERSIST_FAILED')),
  UNIQUE (organization_id, idempotency_key),
  UNIQUE (organization_id, id, prospect_id),
  FOREIGN KEY (organization_id, prospect_id) REFERENCES public.prospect (organization_id, id),
  FOREIGN KEY (organization_id, draft_id, prospect_id) REFERENCES public.draft (organization_id, id, prospect_id),
  CHECK ((status = 'scored') = (score IS NOT NULL)),
  CHECK ((status = 'failed') = (error_code IS NOT NULL)),
  CHECK ((draft_id IS NOT NULL) = coalesce(score >= 70, false))
);
CREATE INDEX prospect_analysis_latest_idx
  ON public.prospect_analysis (organization_id, prospect_id, created_at DESC, id DESC);
CREATE INDEX prospect_analysis_day_idx ON public.prospect_analysis (utc_day);
CREATE INDEX prospect_analysis_lease_idx ON public.prospect_analysis (lease_expires_at) WHERE status = 'running';

CREATE TABLE public.prospect_analysis_evidence (
  organization_id uuid NOT NULL,
  prospect_id uuid NOT NULL,
  analysis_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (analysis_id, evidence_id),
  FOREIGN KEY (organization_id, analysis_id, prospect_id)
    REFERENCES public.prospect_analysis (organization_id, id, prospect_id),
  FOREIGN KEY (organization_id, evidence_id, prospect_id)
    REFERENCES public.evidence (organization_id, id, prospect_id)
);
CREATE INDEX prospect_analysis_evidence_source_idx
  ON public.prospect_analysis_evidence (organization_id, evidence_id, prospect_id);

ALTER TABLE public.prospect_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prospect_analysis_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prospect_analysis, public.prospect_analysis_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, organization_id, prospect_id, created_at, status, findings, score, score_reasons,
              score_version, provenance, draft_id, error_code)
  ON public.prospect_analysis TO authenticated;
GRANT SELECT ON public.prospect_analysis_evidence TO authenticated;
CREATE POLICY prospect_analysis_select ON public.prospect_analysis FOR SELECT TO authenticated
  USING (public.is_org_member(organization_id));
CREATE POLICY prospect_analysis_evidence_select ON public.prospect_analysis_evidence FOR SELECT TO authenticated
  USING (public.is_org_member(organization_id));

CREATE VIEW public.official_analysis_draft WITH (security_invoker = true) AS
  SELECT d.* FROM public.draft d
  JOIN public.prospect_analysis a ON a.organization_id = d.organization_id
    AND a.prospect_id = d.prospect_id AND a.draft_id = d.id
  WHERE d.provenance = 'synthetic' AND a.status = 'scored';
REVOKE ALL ON public.official_analysis_draft FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.official_analysis_draft TO authenticated;

-- Do not remove REG-48's legacy permissions. Guard the new trusted fields
-- and rows even when a caller uses the legacy RPCs or table API.
CREATE POLICY hunter_evidence_insert_guard ON public.evidence AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (hunter_run_id IS NULL);
CREATE POLICY hunter_evidence_update_guard ON public.evidence AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (hunter_run_id IS NULL) WITH CHECK (hunter_run_id IS NULL);
CREATE POLICY hunter_evidence_delete_guard ON public.evidence AS RESTRICTIVE FOR DELETE TO authenticated
  USING (hunter_run_id IS NULL);
-- FK cascades are not constrained by the caller's RLS policies.
CREATE FUNCTION hunter_private.guard_hunter_evidence_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.hunter_run_id IS NOT NULL THEN
    RAISE EXCEPTION 'Hunter evidence is immutable' USING ERRCODE = '23000';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.guard_hunter_evidence_delete() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER hunter_evidence_delete_guard BEFORE DELETE ON public.evidence
  FOR EACH ROW EXECUTE FUNCTION hunter_private.guard_hunter_evidence_delete();

CREATE POLICY synthetic_draft_insert_guard ON public.draft AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (provenance IS NULL);
CREATE POLICY synthetic_draft_update_guard ON public.draft AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (provenance IS NULL) WITH CHECK (provenance IS NULL);
CREATE POLICY synthetic_draft_delete_guard ON public.draft AS RESTRICTIVE FOR DELETE TO authenticated
  USING (provenance IS NULL);

CREATE POLICY synthetic_draft_link_insert_guard ON public.draft_evidence AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.draft d WHERE d.id = draft_id
    AND d.organization_id = draft_evidence.organization_id AND d.provenance IS NULL));
CREATE POLICY synthetic_draft_link_update_guard ON public.draft_evidence AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.draft d WHERE d.id = draft_id
    AND d.organization_id = draft_evidence.organization_id AND d.provenance IS NULL))
  WITH CHECK (EXISTS (SELECT 1 FROM public.draft d WHERE d.id = draft_id
    AND d.organization_id = draft_evidence.organization_id AND d.provenance IS NULL));
CREATE POLICY synthetic_draft_link_delete_guard ON public.draft_evidence AS RESTRICTIVE FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.draft d WHERE d.id = draft_id
    AND d.organization_id = draft_evidence.organization_id AND d.provenance IS NULL));

CREATE FUNCTION hunter_private.guard_analysis_projection() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.score_provenance IS NOT NULL OR (NEW.normalized_domain ~ '\.hunter\.example$'
       AND (NEW.score IS NOT NULL OR NEW.score_reasons IS NOT NULL OR NEW.status <> 'new')) THEN
      RAISE EXCEPTION 'analysis projection is system managed' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.score_provenance IS DISTINCT FROM OLD.score_provenance THEN
    RAISE EXCEPTION 'analysis projection is system managed' USING ERRCODE = '42501';
  ELSIF OLD.normalized_domain ~ '\.hunter\.example$' OR NEW.normalized_domain ~ '\.hunter\.example$'
      OR EXISTS (SELECT 1 FROM public.prospect_analysis a
                  WHERE a.organization_id = OLD.organization_id AND a.prospect_id = OLD.id) THEN
    IF NEW.score IS DISTINCT FROM OLD.score OR NEW.score_reasons IS DISTINCT FROM OLD.score_reasons
       OR NEW.status IS DISTINCT FROM OLD.status OR NEW.normalized_domain IS DISTINCT FROM OLD.normalized_domain THEN
      RAISE EXCEPTION 'analysis projection is system managed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.guard_analysis_projection() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER analysis_projection_guard BEFORE INSERT OR UPDATE ON public.prospect
  FOR EACH ROW EXECUTE FUNCTION hunter_private.guard_analysis_projection();

-- Use REG-49's transaction lock, including the legacy run INSERT path.
-- REG-48's unique run index still enforces run-vs-run. No advisory or row
-- locks are held while an adapter executes.
CREATE FUNCTION hunter_private.guard_run_against_analysis() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(490049, 1);
  IF EXISTS (
    SELECT 1 FROM public.prospect_analysis a WHERE a.status = 'running' AND a.lease_expires_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'another operation is active' USING ERRCODE = '40901';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.guard_run_against_analysis() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER run_analysis_guard BEFORE INSERT ON public.run
  FOR EACH ROW EXECUTE FUNCTION hunter_private.guard_run_against_analysis();

CREATE FUNCTION hunter_private.analysis_result(a public.prospect_analysis) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'analysisId', a.id, 'prospectId', a.prospect_id, 'status', a.status, 'findings', a.findings,
    'score', a.score, 'scoreReasons', a.score_reasons, 'draftId', a.draft_id,
    'provenance', a.provenance, 'scoreVersion', a.score_version, 'errorCode', a.error_code);
$$;
REVOKE ALL ON FUNCTION hunter_private.analysis_result(public.prospect_analysis) FROM PUBLIC, anon, authenticated;

-- Refresh before each potentially waiting SQL step; a fixed lock_timeout
-- would reset the full wait for every lock even after the claim has expired.
CREATE FUNCTION hunter_private.analysis_time_left(p_deadline timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_ms numeric := floor(extract(epoch FROM (p_deadline - clock_timestamp())) * 1000);
BEGIN
  IF v_ms IS NULL OR v_ms < 1 OR v_ms > 15000 THEN
    RAISE EXCEPTION 'analysis deadline exceeded' USING ERRCODE = '57014';
  END IF;
  PERFORM set_config('lock_timeout', least(v_ms, 2000)::text || 'ms', true);
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.analysis_time_left(timestamptz) FROM PUBLIC, anon, authenticated;

-- Shared DB input for start and finish. While the lease is valid, no Hunter
-- job can write another observation and stamped rows cannot be edited/deleted.
-- JSONB wire size (including spaces) is a conservative input prefilter for
-- the fake; reserve the largest Draft input in addition to the Research input.
CREATE FUNCTION hunter_private.analysis_input(p_org uuid, p_prospect uuid, p_domain text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_sources jsonb;
  v_input jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', chosen.id, 'sourceUrl', chosen.source_url, 'excerpt', chosen.excerpt,
    'observedAt', to_char(chosen.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ) ORDER BY chosen.id), '[]') INTO v_sources
  FROM (
    SELECT e.id, e.source_url, e.observed_at, e.excerpt
      FROM public.evidence e
      JOIN public.run r ON r.organization_id = e.organization_id AND r.id = e.hunter_run_id
      JOIN public.hunter_reservation h ON h.run_id = r.id
     WHERE e.organization_id = p_org AND e.prospect_id = p_prospect
       AND r.status IN ('completed', 'partial') AND e.signal_kind = 'fact'
     ORDER BY e.id LIMIT 21
  ) chosen;
  v_input := jsonb_build_object('domain', p_domain, 'sources', v_sources);
  IF jsonb_array_length(v_sources) > 20 OR octet_length(v_input::text)
    + octet_length('{"signals": ["intent", "fit", "contact"]}') > 3000 THEN
    RETURN jsonb_build_object('domain', p_domain, 'sources', '[]'::jsonb);
  END IF;
  RETURN v_input;
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.analysis_input(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- Independent reg50-v1 verification at the write boundary. A valid MAC
-- authenticates the signer, not the facts, points or draft it proposes.
CREATE FUNCTION hunter_private.canonical_analysis(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_domain text := p_input->>'domain';
  v_findings jsonb;
  v_intent jsonb;
  v_fit jsonb;
  v_contact jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_score integer;
  v_body text;
BEGIN
  WITH rules(signal, claim, excerpt, ord) AS (VALUES
    ('intent', 'Búsqueda explícita de socio white-label de desarrollo web.',
      'Ficha sintética: buscamos un socio white-label para desarrollo web.', 1),
    ('fit', 'Agencia digital en España: encaje con el segmento experimental.',
      'Ficha sintética: somos una agencia digital en España.', 2),
    ('contact', 'Formulario público de contacto comercial en el dominio propio.',
      'Ficha sintética: nuestro formulario público de contacto comercial es https://' || v_domain || '/contacto.', 3)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'fact', 'signal', r.signal, 'claim', r.claim,
    'evidence', (w.source - 'excerpt') || jsonb_build_object('quote', r.excerpt)) ORDER BY r.ord), '[]')
  INTO v_findings
  FROM rules r JOIN LATERAL (
    SELECT source FROM jsonb_array_elements(p_input->'sources') AS s(source)
    WHERE v_domain ~ '^[a-z0-9-]+\.hunter\.example$' AND source->>'excerpt' = r.excerpt
      AND source->>'sourceUrl' ~ '^https?://[a-z0-9.-]+/[^[:space:]#?]*$'
      AND split_part(split_part(source->>'sourceUrl', '://', 2), '/', 1) IN (v_domain, 'www.' || v_domain)
    ORDER BY (source->>'id')::uuid LIMIT 1
  ) w ON true;
  SELECT value->'evidence' INTO v_intent FROM jsonb_array_elements(v_findings) WHERE value->>'signal' = 'intent';
  SELECT value->'evidence' INTO v_fit FROM jsonb_array_elements(v_findings) WHERE value->>'signal' = 'fit';
  SELECT value->'evidence' INTO v_contact FROM jsonb_array_elements(v_findings) WHERE value->>'signal' = 'contact';
  IF v_intent IS NOT NULL OR v_fit IS NOT NULL THEN
    SELECT sum(r.points), jsonb_agg(jsonb_build_object(
      'signal', r.signal, 'reason', r.reason, 'points', r.points, 'evidenceId', r.witness->>'id'
    ) ORDER BY r.ord) INTO v_score, v_reasons
    FROM (VALUES
      ('intent', 'Búsqueda explícita de socio white-label de desarrollo web.', 40, v_intent, 1),
      ('fit', 'Agencia digital en España: encaje con el segmento experimental.', 30, v_fit, 2),
      ('evidence', 'Al menos un hecho con cita, URL y fecha de Hunter.', 20, coalesce(v_intent, v_fit), 3),
      ('contact', 'Formulario público de contacto comercial en el dominio propio.', 10, v_contact, 4)
    ) r(signal, reason, points, witness, ord) WHERE r.witness IS NOT NULL;
  END IF;
  IF v_fit IS NOT NULL AND v_intent IS NULL THEN
    v_findings := v_findings || jsonb_build_array(jsonb_build_object('kind', 'hypothesis',
      'claim', 'La agencia podría evaluar un socio externo; no hay intención acreditada.', 'evidence', v_fit));
  END IF;
  IF v_score >= 70 THEN
    v_body := '[BORRADOR SINTÉTICO · NO ENVIAR]' || chr(10)
      || 'Hola, vimos vuestra búsqueda de un socio white-label de desarrollo web'
      || CASE WHEN v_fit IS NOT NULL THEN ' para vuestra agencia digital' ELSE '' END
      || '. ¿Os interesaría una conversación para evaluar si Regrowcode puede colaborar?';
  END IF;
  RETURN jsonb_build_object('findings', v_findings, 'score', v_score, 'scoreReasons', v_reasons, 'body', v_body);
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.canonical_analysis(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.start_prospect_analysis(
  p_organization_id uuid, p_prospect_id uuid, p_idempotency_key text, p_claim_token uuid,
  p_deadline_ms bigint, p_expires bigint, p_mac text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  a public.prospect_analysis;
  v_domain text;
  v_research jsonb;
  v_now timestamptz;
  v_deadline timestamptz := to_timestamp(p_deadline_ms / 1000.0);
  v_day date;
BEGIN
  PERFORM hunter_private.analysis_time_left(v_deadline);
  IF NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'membership required' USING ERRCODE = '42501';
  END IF;
  PERFORM hunter_private.require_authority(p_expires, p_mac, ARRAY['analysis-start',
    p_organization_id::text, p_prospect_id::text, p_claim_token::text, p_idempotency_key, p_deadline_ms::text]);
  IF p_idempotency_key !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;

  PERFORM hunter_private.analysis_time_left(v_deadline);
  PERFORM pg_catalog.pg_advisory_xact_lock(490049, 1);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  LOCK TABLE public.prospect, public.prospect_analysis IN ROW SHARE MODE NOWAIT;
  SELECT normalized_domain INTO v_domain FROM public.prospect
    WHERE organization_id = p_organization_id AND id = p_prospect_id
      AND public.is_org_member(organization_id) FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'prospect not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  SELECT * INTO a FROM public.prospect_analysis
    WHERE organization_id = p_organization_id AND idempotency_key = p_idempotency_key;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  IF a.id IS NOT NULL AND a.prospect_id <> p_prospect_id THEN
    RAISE EXCEPTION 'idempotency conflict' USING ERRCODE = '40900';
  END IF;
  v_now := clock_timestamp();
  -- Do not make another org's terminal history accessible through recovery.
  -- Expiration can be reclaimed within this transaction; no job or session
  -- token is retained, and the old operation is never reopened.
  UPDATE public.prospect_analysis SET status = 'failed', error_code = 'ANALYSIS_TIMEOUT'
    WHERE status = 'running' AND lease_expires_at <= v_now
      AND (a.id IS NULL OR id = a.id);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  IF a.id IS NOT NULL THEN
    SELECT * INTO STRICT a FROM public.prospect_analysis WHERE id = a.id;
    PERFORM hunter_private.analysis_time_left(v_deadline);
    RETURN jsonb_build_object('result', hunter_private.analysis_result(a));
  END IF;

  LOCK TABLE public.run, public.hunter_reservation IN ACCESS SHARE MODE NOWAIT;
  IF EXISTS (
    SELECT 1 FROM public.run r LEFT JOIN public.hunter_reservation h ON h.run_id = r.id
    WHERE r.status = 'queued' OR (r.status = 'running'
      AND (h.run_id IS NULL OR r.started_at + interval '30 seconds' > v_now))
  )
     OR EXISTS (SELECT 1 FROM public.prospect_analysis WHERE status = 'running') THEN
    PERFORM hunter_private.analysis_time_left(v_deadline);
    RAISE EXCEPTION 'another operation is active' USING ERRCODE = '40901';
  END IF;
  PERFORM hunter_private.analysis_time_left(v_deadline);

  -- Hunter reserves queries, Research issues none. This row is also the
  -- durable UTC reservation for at most 20 analysis results per day, charged
  -- before adapters (even on failure). No duplicate query ledger.
  v_day := (v_now AT TIME ZONE 'UTC')::date;
  IF (SELECT count(*) FROM public.prospect_analysis WHERE utc_day = v_day) >= 20 THEN
    PERFORM hunter_private.analysis_time_left(v_deadline);
    RETURN jsonb_build_object('quotaExhausted', true);
  END IF;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  INSERT INTO public.prospect_analysis
    (organization_id, prospect_id, idempotency_key, claim_hash, lease_expires_at, utc_day)
  VALUES (p_organization_id, p_prospect_id, p_idempotency_key, public.digest(p_claim_token::text, 'sha256'), v_deadline, v_day)
  RETURNING * INTO a;

  PERFORM hunter_private.analysis_time_left(v_deadline);
  LOCK TABLE public.evidence IN ACCESS SHARE MODE NOWAIT;
  v_research := hunter_private.analysis_input(p_organization_id, p_prospect_id, v_domain);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  RETURN jsonb_build_object('result', hunter_private.analysis_result(a), 'research', v_research);
END;
$$;
REVOKE ALL ON FUNCTION public.start_prospect_analysis(uuid, uuid, text, uuid, bigint, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_prospect_analysis(uuid, uuid, text, uuid, bigint, bigint, text) TO authenticated;

CREATE FUNCTION public.finish_prospect_analysis(
  p_organization_id uuid, p_analysis_id uuid, p_claim_token uuid, p_payload text,
  p_error_code text, p_deadline_ms bigint, p_expires bigint, p_mac text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  a public.prospect_analysis;
  v_payload jsonb;
  v_domain text;
  v_research jsonb;
  v_deadline timestamptz := to_timestamp(p_deadline_ms / 1000.0);
  v_findings jsonb;
  v_reasons jsonb;
  v_score smallint;
  v_body text;
  v_draft uuid;
BEGIN
  PERFORM hunter_private.analysis_time_left(v_deadline);
  IF NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'membership required' USING ERRCODE = '42501';
  END IF;
  IF p_payload IS NULL OR octet_length(p_payload) > 8192 THEN
    RAISE EXCEPTION 'invalid analysis result' USING ERRCODE = '22023';
  END IF;
  PERFORM hunter_private.require_authority(p_expires, p_mac, ARRAY['analysis-finish',
    p_organization_id::text, p_analysis_id::text, p_claim_token::text, p_deadline_ms::text,
    coalesce(p_error_code, '-'), p_payload]);

  PERFORM hunter_private.analysis_time_left(v_deadline);
  PERFORM pg_catalog.pg_advisory_xact_lock(490049, 1);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  LOCK TABLE public.prospect_analysis IN ROW SHARE MODE NOWAIT;
  SELECT * INTO a FROM public.prospect_analysis
    WHERE organization_id = p_organization_id AND id = p_analysis_id
      AND claim_hash = public.digest(p_claim_token::text, 'sha256')
      AND public.is_org_member(organization_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'analysis not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  IF a.status <> 'running' THEN RETURN hunter_private.analysis_result(a); END IF;
  IF p_error_code IS NOT NULL THEN
    IF p_payload <> 'null' OR p_error_code NOT IN (
      'ANALYSIS_TIMEOUT', 'ANALYSIS_INVALID_OUTPUT', 'ANALYSIS_PROVIDER_FAILED', 'ANALYSIS_PERSIST_FAILED'
    ) THEN
      RAISE EXCEPTION 'invalid analysis result' USING ERRCODE = '22023';
    END IF;
    UPDATE public.prospect_analysis SET status = 'failed',
      error_code = CASE WHEN lease_expires_at <= clock_timestamp() THEN 'ANALYSIS_TIMEOUT' ELSE p_error_code END
      WHERE id = a.id RETURNING * INTO a;
    PERFORM hunter_private.analysis_time_left(v_deadline);
    RETURN hunter_private.analysis_result(a);
  END IF;

  v_deadline := least(v_deadline, a.lease_expires_at);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  LOCK TABLE public.prospect IN ROW EXCLUSIVE MODE NOWAIT;
  SELECT normalized_domain INTO STRICT v_domain FROM public.prospect
    WHERE organization_id = p_organization_id AND id = a.prospect_id FOR NO KEY UPDATE;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  LOCK TABLE public.evidence, public.run, public.hunter_reservation IN ACCESS SHARE MODE NOWAIT;
  v_research := hunter_private.analysis_input(p_organization_id, a.prospect_id, v_domain);
  PERFORM hunter_private.analysis_time_left(v_deadline);
  v_payload := hunter_private.canonical_analysis(v_research);
  IF p_payload::jsonb IS DISTINCT FROM v_payload THEN
    RAISE EXCEPTION 'invalid analysis result' USING ERRCODE = '22023';
  END IF;
  v_findings := v_payload->'findings';
  v_reasons := v_payload->'scoreReasons';
  v_score := (v_payload->>'score')::smallint;
  v_body := v_payload->>'body';
  PERFORM hunter_private.analysis_time_left(v_deadline);
  -- Secure all referenced rows without accumulating one wait per FK.
  PERFORM 1 FROM public.evidence e
    WHERE e.organization_id = p_organization_id AND e.prospect_id = a.prospect_id
      AND e.id IN (SELECT (f#>>'{evidence,id}')::uuid FROM jsonb_array_elements(v_findings) f)
    FOR KEY SHARE NOWAIT;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  INSERT INTO public.prospect_analysis_evidence (organization_id, prospect_id, analysis_id, evidence_id)
    SELECT DISTINCT p_organization_id, a.prospect_id, a.id, (f#>>'{evidence,id}')::uuid
      FROM jsonb_array_elements(v_findings) AS f;

  IF v_body IS NOT NULL THEN
    PERFORM hunter_private.analysis_time_left(v_deadline);
    LOCK TABLE public.draft IN ROW EXCLUSIVE MODE;
    PERFORM hunter_private.analysis_time_left(v_deadline);
    INSERT INTO public.draft (organization_id, prospect_id, body, provenance)
      VALUES (p_organization_id, a.prospect_id, v_body, 'synthetic') RETURNING id INTO v_draft;
    PERFORM hunter_private.analysis_time_left(v_deadline);
    INSERT INTO public.draft_evidence (organization_id, prospect_id, draft_id, evidence_id)
      SELECT DISTINCT p_organization_id, a.prospect_id, v_draft, (f#>>'{evidence,id}')::uuid
        FROM jsonb_array_elements(v_findings) AS f
        WHERE f->>'kind' = 'fact' AND f->>'signal' IN ('intent', 'fit');
  END IF;

  PERFORM hunter_private.analysis_time_left(v_deadline);
  UPDATE public.prospect SET score = v_score, score_reasons = v_reasons,
    score_provenance = CASE WHEN v_score IS NOT NULL THEN 'synthetic' END,
    status = CASE WHEN status = 'dismissed' THEN status WHEN v_draft IS NOT NULL THEN 'pending_review'
                  WHEN v_score IS NOT NULL THEN 'scored' ELSE 'new' END
    WHERE organization_id = p_organization_id AND id = a.prospect_id;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  UPDATE public.prospect_analysis SET findings = v_findings, score = v_score, score_reasons = v_reasons,
    status = CASE WHEN v_score IS NULL THEN 'insufficient_evidence' ELSE 'scored' END, draft_id = v_draft
    WHERE id = a.id RETURNING * INTO a;
  PERFORM hunter_private.analysis_time_left(v_deadline);
  RETURN hunter_private.analysis_result(a);
END;
$$;
REVOKE ALL ON FUNCTION public.finish_prospect_analysis(uuid, uuid, uuid, text, text, bigint, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_prospect_analysis(uuid, uuid, uuid, text, text, bigint, bigint, text) TO authenticated;

CREATE FUNCTION public.review_analysis_draft(
  p_organization_id uuid, p_draft_id uuid, p_decision text, p_expires bigint, p_mac text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
BEGIN
  IF NOT public.is_org_owner(p_organization_id) THEN
    RAISE EXCEPTION 'owner required' USING ERRCODE = '42501';
  END IF;
  PERFORM hunter_private.require_authority(p_expires, p_mac,
    ARRAY['analysis-review', p_organization_id::text, p_draft_id::text, p_decision]);
  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid review' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.official_analysis_draft WHERE organization_id = p_organization_id AND id = p_draft_id) THEN
    RAISE EXCEPTION 'draft not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.draft SET status = p_decision WHERE organization_id = p_organization_id AND id = p_draft_id
    AND provenance = 'synthetic' AND status = 'pending_review' AND public.is_org_owner(organization_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'draft already reviewed' USING ERRCODE = '23000'; END IF;
  RETURN jsonb_build_object('draftId', p_draft_id, 'status', p_decision, 'provenance', 'synthetic');
END;
$$;
REVOKE ALL ON FUNCTION public.review_analysis_draft(uuid, uuid, text, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_analysis_draft(uuid, uuid, text, bigint, text) TO authenticated;

-- Same REG-49 completion contract, now stamping the evidence it writes and
-- deduplicating only against previously stamped rows. Also serialize its
-- terminal DB write with claim/recovery; never touch a terminal Hunter run.
CREATE OR REPLACE FUNCTION public.finish_hunter(
  p_organization_id uuid, p_run_id uuid, p_claim_token uuid, p_results text, p_error_code text,
  p_expires bigint, p_mac text
) RETURNS public.run
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_run public.run;
  v_count integer;
  v_max_results integer;
  v_results jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'membership required' USING ERRCODE = '42501';
  END IF;
  IF p_results IS NULL OR octet_length(p_results) > 49152 OR (p_error_code IS NOT NULL AND p_error_code NOT IN
       ('SEARCH_PROVIDER_FAILED', 'SEARCH_TIMEOUT', 'SEARCH_INVALID_RESULTS', 'SEARCH_PERSIST_FAILED'))
  THEN
    RAISE EXCEPTION 'invalid Hunter result limits' USING ERRCODE = '22023';
  END IF;
  PERFORM hunter_private.require_authority(p_expires, p_mac,
    ARRAY['finish', p_organization_id::text, p_run_id::text, p_claim_token::text, coalesce(p_error_code, '-'), p_results]);
  PERFORM pg_catalog.pg_advisory_xact_lock(490049, 1);
  SELECT r.* INTO v_run FROM public.run r
    JOIN public.hunter_reservation h ON h.run_id = r.id
   WHERE r.id = p_run_id AND r.organization_id = p_organization_id
     AND h.claim_token = p_claim_token FOR UPDATE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'run not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_run.status IN ('completed', 'partial', 'failed') THEN
    RETURN v_run;
  END IF;
  IF v_run.status <> 'running' THEN
    RAISE EXCEPTION 'run not running' USING ERRCODE = '23000';
  END IF;
  SELECT max_results INTO STRICT v_max_results FROM public.hunter_reservation WHERE run_id = p_run_id;
  v_results := p_results::jsonb;
  IF jsonb_typeof(v_results) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid Hunter results' USING ERRCODE = '22023';
  END IF;
  v_count := jsonb_array_length(v_results);
  IF v_count > v_max_results OR (v_count > 0 AND p_error_code IS NOT NULL
      AND p_error_code <> 'SEARCH_INVALID_RESULTS') THEN
    RAISE EXCEPTION 'invalid Hunter result limits' USING ERRCODE = '22023';
  END IF;
  IF v_run.started_at + interval '30 seconds' <= clock_timestamp() THEN
    p_error_code := 'SEARCH_EXPIRED';
    v_count := 0;
  END IF;

  IF v_count > 0 THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_results) AS t(row_value)
       WHERE jsonb_typeof(t.row_value -> 'domain') IS DISTINCT FROM 'string'
          OR jsonb_typeof(t.row_value -> 'source') IS DISTINCT FROM 'string'
          OR jsonb_typeof(t.row_value -> 'website') IS DISTINCT FROM 'string'
          OR jsonb_typeof(t.row_value -> 'title') IS DISTINCT FROM 'string'
          OR jsonb_typeof(t.row_value -> 'excerpt') IS DISTINCT FROM 'string'
          OR jsonb_typeof(t.row_value -> 'observed_at') IS DISTINCT FROM 'string'
    ) THEN
      RAISE EXCEPTION 'invalid Hunter result fields' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(v_results)
        AS x(domain text, source text, website text, title text, excerpt text, observed_at text)
       WHERE (x.domain ~ '^[a-z0-9-]+\.hunter\.example$'
         AND x.source ~ '^https?://(www\.)?[a-z0-9-]+\.hunter\.example/[^[:space:]#?]*$'
         AND x.website ~ ('^https?://(www\.)?' || replace(x.domain, '.', '\.') || '$')
         AND char_length(btrim(x.title)) BETWEEN 1 AND 300
         AND char_length(btrim(x.excerpt)) BETWEEN 1 AND 4000
         AND x.title !~ '[[:cntrl:]]' AND x.excerpt !~ '[[:cntrl:]]'
         AND x.observed_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\.[0-9]{3}Z$') IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'synthetic Hunter evidence required' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(v_results) AS x(observed_at timestamptz)
       WHERE x.observed_at > v_run.started_at
    ) THEN
      RAISE EXCEPTION 'future Hunter observation' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.prospect (organization_id, campaign_id, normalized_domain, name, website)
    SELECT DISTINCT ON (x.domain) p_organization_id, v_run.campaign_id, x.domain, x.title, x.website
      FROM ROWS FROM (jsonb_to_recordset(v_results) AS (domain text, title text, website text))
        WITH ORDINALITY AS x
      ORDER BY x.domain, x.ordinality
    ON CONFLICT (organization_id, normalized_domain) DO NOTHING;

    INSERT INTO public.evidence (organization_id, prospect_id, source_url, observed_at, excerpt, signal_kind, hunter_run_id)
    SELECT DISTINCT p_organization_id, p.id, x.source, x.observed_at, x.excerpt, 'fact', p_run_id
      FROM jsonb_to_recordset(v_results) AS x(domain text, source text, observed_at timestamptz, excerpt text)
      JOIN public.prospect p ON p.organization_id = p_organization_id AND p.normalized_domain = x.domain
     WHERE NOT EXISTS (
       SELECT 1 FROM public.evidence e WHERE e.organization_id = p_organization_id AND e.prospect_id = p.id
         AND e.source_url = x.source AND e.observed_at = x.observed_at AND e.excerpt = x.excerpt
         AND e.signal_kind = 'fact' AND e.hunter_run_id IS NOT NULL
     );
  END IF;

  UPDATE public.run SET
    status = CASE WHEN p_error_code IS NULL THEN 'completed' WHEN v_count > 0 THEN 'partial' ELSE 'failed' END,
    total_found = (SELECT count(DISTINCT x.domain) FROM jsonb_to_recordset(
      CASE WHEN v_count = 0 THEN '[]'::jsonb ELSE v_results END) AS x(domain text)),
    cost_estimate = 0, error_code = p_error_code
   WHERE id = p_run_id AND organization_id = p_organization_id RETURNING * INTO v_run;
  RETURN v_run;
END;
$$;
