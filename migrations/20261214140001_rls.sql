-- ============================================================================
-- REG-48 · Migración 2 — RLS, permisos y operaciones de ejecución
-- ----------------------------------------------------------------------------
-- Principio: la identidad se deriva de la sesión verificada (auth.uid()) y la
-- organización de la membresía autorizada; nunca de datos enviados por el
-- cliente. El acceso de la aplicación usa el token del usuario (rol
-- `authenticated`) y RLS; service_role solo se usa para migraciones/seed/admin.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Helpers de membresía (SECURITY INVOKER: corren con el rol del llamante y
-- respetan RLS; auth.uid() lee las claims del JWT de la petición).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_org_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_member om
     WHERE om.organization_id = p_org
       AND om.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_owner(p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_member om
     WHERE om.organization_id = p_org
       AND om.user_id = auth.uid()
       AND om.role = 'owner'
  );
$$;

-- ---------------------------------------------------------------------------
-- Privilegios de tabla para el rol `authenticated` (PostgREST con JWT de
-- usuario). `anon` no recibe nada: acceso privado, sin lectura anónima.
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.organization,
  public.organization_member,
  public.campaign,
  public.run,
  public.prospect,
  public.evidence,
  public.draft
  TO authenticated;

GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_org_owner(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Políticas RLS — organization
-- Lectura solo para miembros; creación/edición reservada al seed/admin.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS organization_select ON public.organization;
CREATE POLICY organization_select ON public.organization
  FOR SELECT TO authenticated
  USING (public.is_org_member(id));

-- ---------------------------------------------------------------------------
-- Políticas RLS — organization_member
-- Cada usuario lee su propia membresía; solo un owner gestiona miembros.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS organization_member_select ON public.organization_member;
CREATE POLICY organization_member_select ON public.organization_member
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS organization_member_insert ON public.organization_member;
CREATE POLICY organization_member_insert ON public.organization_member
  FOR INSERT TO authenticated
  WITH CHECK (public.is_org_owner(organization_id));

DROP POLICY IF EXISTS organization_member_update ON public.organization_member;
CREATE POLICY organization_member_update ON public.organization_member
  FOR UPDATE TO authenticated
  USING (public.is_org_owner(organization_id))
  WITH CHECK (public.is_org_owner(organization_id));

DROP POLICY IF EXISTS organization_member_delete ON public.organization_member;
CREATE POLICY organization_member_delete ON public.organization_member
  FOR DELETE TO authenticated
  USING (public.is_org_owner(organization_id));

-- ---------------------------------------------------------------------------
-- Políticas RLS — tablas de dominio: acceso solo para miembros de la org.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['campaign', 'run', 'prospect', 'evidence', 'draft']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_select ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_select ON public.%I FOR SELECT TO authenticated USING (public.is_org_member(organization_id))',
      t, t);

    EXECUTE format('DROP POLICY IF EXISTS %I_insert ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_org_member(organization_id))',
      t, t);

    EXECUTE format('DROP POLICY IF EXISTS %I_update ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_update ON public.%I FOR UPDATE TO authenticated USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id))',
      t, t);

    EXECUTE format('DROP POLICY IF EXISTS %I_delete ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I_delete ON public.%I FOR DELETE TO authenticated USING (public.is_org_member(organization_id))',
      t, t);
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- RPC create_run: creación idempotente y con una sola ejecución activa GLOBAL.
-- La organización se deriva de la campaña + membresía (nunca del cliente).
-- Concurrencia segura: la restricción única parcial global (y la única de
-- idempotencia) resuelven las carreras; unique_violation distingue idempotencia
-- de conflicto de ejecución activa.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_run(
  p_campaign_id    uuid,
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
  -- 1. Organización desde la campaña (visible solo si el llamante es miembro).
  SELECT c.organization_id INTO v_org
    FROM public.campaign c
   WHERE c.id = p_campaign_id;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'campaign not found or not accessible'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_org_member(v_org) THEN
    RAISE EXCEPTION 'not a member of the campaign organization'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Idempotencia: devolver la ejecución ya existente, si la hay.
  SELECT * INTO v_run
    FROM public.run r
   WHERE r.organization_id = v_org
     AND r.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN v_run;
  END IF;

  -- 3. Insertar; si hay carrera, resolver por restricción única.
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
      RETURN v_run; -- idempotente: misma ejecución lógica
    END IF;
    RAISE EXCEPTION 'another run is already active (single active run enforced)'
      USING ERRCODE = '40901';
  END;

  RETURN v_run;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_run(uuid, text) TO authenticated;
