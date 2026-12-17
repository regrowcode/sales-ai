-- REG-49: append-only quota reservations, one per Hunter execution. The
-- existing run record/unique indexes remain the authority on active state
-- and idempotency. No table access to the accounting ledger from the Data API.
CREATE TABLE public.hunter_reservation (
  run_id uuid PRIMARY KEY REFERENCES public.run(id),
  utc_day date NOT NULL,
  queries smallint NOT NULL CHECK (queries = 2),
  max_results smallint NOT NULL CHECK (max_results BETWEEN 1 AND 20),
  claim_token uuid NOT NULL
);
ALTER TABLE public.hunter_reservation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hunter_reservation FROM PUBLIC, anon, authenticated;
CREATE INDEX hunter_reservation_day_idx ON public.hunter_reservation (utc_day);

-- Empty on installation: only an authorized DB operator may provision the
-- per-stack server key. No user/session or Data API role can read or set it.
CREATE SCHEMA hunter_private;
REVOKE ALL ON SCHEMA hunter_private FROM PUBLIC, anon, authenticated;
CREATE TABLE hunter_private.authority (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mac_key bytea NOT NULL CHECK (octet_length(mac_key) = 32)
);
REVOKE ALL ON hunter_private.authority FROM PUBLIC, anon, authenticated;

CREATE FUNCTION hunter_private.require_authority(p_expires bigint, p_mac text, p_fields text[])
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_key bytea;
  v_expected bytea;
  v_provided bytea;
  v_user text := auth.uid();
  v_now bigint := floor(extract(epoch FROM clock_timestamp()));
  v_diff integer := 0;
BEGIN
  IF v_user IS NULL OR p_expires IS NULL OR p_expires <= v_now OR p_expires > v_now + 60
     OR p_mac IS NULL OR p_mac !~ '^[0-9a-f]{64}$'
     OR array_position(p_fields, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Hunter authority required' USING ERRCODE = '42501';
  END IF;
  SELECT mac_key INTO v_key FROM hunter_private.authority WHERE singleton;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hunter authority required' USING ERRCODE = '42501';
  END IF;
  v_expected := public.hmac(convert_to(array_to_string(
    ARRAY['hunter-v1', encode(convert_to(v_user, 'UTF8'), 'hex'), p_expires::text] || p_fields,
    chr(10)
  ), 'UTF8'), v_key, 'sha256');
  v_provided := decode(p_mac, 'hex');
  FOR i IN 0..31 LOOP
    v_diff := v_diff | (get_byte(v_expected, i) # get_byte(v_provided, i));
  END LOOP;
  IF v_diff <> 0 THEN
    RAISE EXCEPTION 'Hunter authority required' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION hunter_private.require_authority(bigint, text, text[]) FROM PUBLIC, anon, authenticated;

-- Legacy RLS updates still work on REG-48 runs but cannot end a Hunter run
-- while its provider is in flight. Users cannot read the claim token.
CREATE FUNCTION public.is_hunter_claimed(p_run_id uuid, p_org uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_org_member(p_org) AND EXISTS (
    SELECT 1 FROM public.hunter_reservation h JOIN public.run r ON r.id = h.run_id
     WHERE h.run_id = p_run_id AND r.organization_id = p_org
  );
$$;
REVOKE ALL ON FUNCTION public.is_hunter_claimed(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_hunter_claimed(uuid, uuid) TO authenticated;

CREATE POLICY hunter_run_update_guard ON public.run AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (NOT public.is_hunter_claimed(id, organization_id));

CREATE FUNCTION public.start_hunter(
  p_organization_id uuid, p_campaign_id uuid, p_idempotency_key text, p_claim_token uuid,
  p_expires bigint, p_mac text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
AS $$
DECLARE
  v_campaign public.campaign;
  v_run public.run;
  v_day date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'membership required' USING ERRCODE = '42501';
  END IF;
  PERFORM hunter_private.require_authority(p_expires, p_mac,
    ARRAY['start', p_organization_id::text, p_campaign_id::text, p_claim_token::text, p_idempotency_key]);
  IF p_claim_token IS NULL OR p_idempotency_key IS NULL
     OR p_idempotency_key !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN
    RAISE EXCEPTION 'invalid idempotency key' USING ERRCODE = '22023';
  END IF;

  -- Only Hunter claims take this transaction lock. REG-48 writers are still
  -- serialized by the global unique active-run index and org/key constraint.
  PERFORM pg_catalog.pg_advisory_xact_lock(490049, 1);
  SELECT * INTO v_campaign FROM public.campaign
   WHERE id = p_campaign_id AND organization_id = p_organization_id
     AND public.is_org_member(organization_id)
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'campaign not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_run FROM public.run
   WHERE organization_id = p_organization_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.hunter_reservation h WHERE h.run_id = v_run.id) THEN
      RETURN jsonb_build_object('legacyKeyConflict', true);
    END IF;
    IF v_run.campaign_id <> p_campaign_id THEN
      RAISE EXCEPTION 'idempotency conflict' USING ERRCODE = '40900';
    END IF;
  END IF;

  -- Only Hunter reservations have a lease. A replay can recover its own
  -- expired claim, but cannot write to other runs. Never alter a legacy run.
  IF v_run.id IS NULL OR (v_run.status = 'running'
       AND v_run.started_at + interval '30 seconds' <= clock_timestamp()) THEN
    UPDATE public.run r SET status = 'failed', error_code = 'SEARCH_EXPIRED',
      total_found = 0, cost_estimate = 0
     WHERE r.status = 'running' AND r.started_at + interval '30 seconds' <= clock_timestamp()
       AND (v_run.id IS NULL OR r.id = v_run.id)
       AND EXISTS (SELECT 1 FROM public.hunter_reservation h WHERE h.run_id = r.id);
  END IF;
  IF v_run.id IS NOT NULL THEN
    SELECT * INTO v_run FROM public.run WHERE id = v_run.id AND organization_id = p_organization_id;
    RETURN jsonb_build_object('run', to_jsonb(v_run), 'query', NULL, 'maxResults', NULL);
  END IF;
  IF NOT v_campaign.enabled OR char_length(btrim(v_campaign.query)) NOT BETWEEN 1 AND 2000
     OR v_campaign.query ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'disabled or invalid campaign' USING ERRCODE = '22023';
  END IF;

  v_day := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  IF (SELECT coalesce(sum(queries), 0) FROM public.hunter_reservation WHERE utc_day = v_day) + 2 > 10 THEN
    IF EXISTS (SELECT 1 FROM public.run WHERE status IN ('queued', 'running')) THEN
      RAISE EXCEPTION 'another run is already active' USING ERRCODE = '40901';
    END IF;
    -- Return rather than raise so recovery of an expired run still commits.
    RETURN jsonb_build_object('quotaExhausted', true);
  END IF;

  BEGIN
    INSERT INTO public.run (organization_id, campaign_id, idempotency_key)
    VALUES (p_organization_id, p_campaign_id, p_idempotency_key)
    RETURNING * INTO v_run;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_run FROM public.run
     WHERE organization_id = p_organization_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      IF NOT EXISTS (SELECT 1 FROM public.hunter_reservation h WHERE h.run_id = v_run.id) THEN
        RETURN jsonb_build_object('legacyKeyConflict', true);
      END IF;
      IF v_run.campaign_id <> p_campaign_id THEN
        RAISE EXCEPTION 'idempotency conflict' USING ERRCODE = '40900';
      END IF;
      RETURN jsonb_build_object('run', to_jsonb(v_run), 'query', NULL, 'maxResults', NULL);
    END IF;
    RAISE EXCEPTION 'another run is already active' USING ERRCODE = '40901';
  END;
  INSERT INTO public.hunter_reservation (run_id, utc_day, queries, max_results, claim_token)
    VALUES (v_run.id, v_day, 2, least(v_campaign.max_results, 20), p_claim_token);
  UPDATE public.run SET status = 'running' WHERE id = v_run.id RETURNING * INTO v_run;
  RETURN jsonb_build_object('run', to_jsonb(v_run), 'query', v_campaign.query,
                            'maxResults', least(v_campaign.max_results, 20));
END;
$$;

REVOKE ALL ON FUNCTION public.start_hunter(uuid, uuid, text, uuid, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_hunter(uuid, uuid, text, uuid, bigint, text) TO authenticated;

-- Batch persist prospects and evidence with terminal transition in one
-- scoped transaction. Definer access is restricted to a member holding the
-- opaque claim, including the run/org join. Lock before writing so stale
-- completions cannot persist after expiration; no lock during provider I/O.
CREATE FUNCTION public.finish_hunter(
  p_organization_id uuid, p_run_id uuid, p_claim_token uuid, p_results text, p_error_code text,
  p_expires bigint, p_mac text
)
RETURNS public.run
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
AS $$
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

    INSERT INTO public.evidence (organization_id, prospect_id, source_url, observed_at, excerpt, signal_kind)
    SELECT DISTINCT p_organization_id, p.id, x.source, x.observed_at, x.excerpt, 'fact'
      FROM jsonb_to_recordset(v_results) AS x(domain text, source text, observed_at timestamptz, excerpt text)
      JOIN public.prospect p ON p.organization_id = p_organization_id AND p.normalized_domain = x.domain
     WHERE NOT EXISTS (
       SELECT 1 FROM public.evidence e WHERE e.organization_id = p_organization_id AND e.prospect_id = p.id
         AND e.source_url = x.source AND e.observed_at = x.observed_at AND e.excerpt = x.excerpt
         AND e.signal_kind = 'fact'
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

REVOKE ALL ON FUNCTION public.finish_hunter(uuid, uuid, uuid, text, text, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_hunter(uuid, uuid, uuid, text, text, bigint, text) TO authenticated;
