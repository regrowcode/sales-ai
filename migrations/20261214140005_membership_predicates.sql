-- ============================================================================
-- REG-48 · Migración 6 — Predicados de acceso de membresía (SECURITY DEFINER)
-- ----------------------------------------------------------------------------
-- `is_org_member`/`is_org_owner` pasan a SECURITY DEFINER para poder leerse en
-- las políticas RLS de `organization_member` sin recursión infinita (leer la
-- propia tabla protegida desde su política). Son predicados acotados y de solo
-- lectura: usan `auth.uid()` del llamante, por lo que solo revelan la membresía
-- del usuario autenticado. NO son una vía de acceso privilegiado a datos.
--
-- Con esto, el owner puede listar todos los miembros de su organización
-- (administración), y cada usuario sigue viendo su propia membresía.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_org_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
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
SECURITY DEFINER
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

GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_org_owner(uuid) TO authenticated;

-- El owner ve todos los miembros de su organización; el resto ve su propia fila.
DROP POLICY IF EXISTS organization_member_select ON public.organization_member;
CREATE POLICY organization_member_select ON public.organization_member
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_org_owner(organization_id));
