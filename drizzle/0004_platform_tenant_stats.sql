-- Platform tenant list needs, per tenant, the plan code and the number of ACTIVE members. Both
-- live in FORCE-RLS tenant tables (subscriptions, memberships) that cannot be read without a
-- tenant context. Same pattern as list_user_memberships (0003): a SECURITY DEFINER function owned
-- by bizos_migrator, EXECUTE granted to bizos_app only, returning aggregates only (never rows,
-- names or emails of members).
--
-- Trade-off: the owner is bound by FORCE RLS, so the definer needs SELECT policies. memberships
-- already has membership_lookup_definer (0003); subscriptions gets an equivalent SELECT-only,
-- migrator-scoped policy. These never apply to bizos_app/PUBLIC. Residual exposure: any code
-- running as bizos_app that can call this function learns another tenant's plan code and member
-- count, given its id (an unguessable UUIDv7); only the platform module calls it, behind platform
-- authorization. scripts/rls-check (findRlsProblems) allowlists exactly these two definer policies.
CREATE POLICY subscription_lookup_definer ON "subscriptions" AS PERMISSIVE FOR SELECT TO bizos_migrator USING (true);--> statement-breakpoint

CREATE FUNCTION platform_tenant_stats(p_tenant_ids uuid[])
RETURNS TABLE (tenant_id uuid, plan_code text, member_count integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Bounded: one page of tenants at a time (platform pageSize is clamped to 100).
  IF cardinality(p_tenant_ids) > 100 THEN
    RAISE EXCEPTION 'platform_tenant_stats: at most 100 tenant ids' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT t.id,
    (SELECT p.code
       FROM public.subscriptions s
       JOIN public.plans p ON p.id = s.plan_id
      WHERE s.tenant_id = t.id
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT 1),
    (SELECT count(*)::integer
       FROM public.memberships m
      WHERE m.tenant_id = t.id AND m.status = 'active')
  FROM public.tenants t
  WHERE t.id = ANY (p_tenant_ids);
END
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION platform_tenant_stats(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION platform_tenant_stats(uuid[]) TO bizos_app;
--> statement-breakpoint

-- platform_admins is written at runtime only by INSERT (first-admin creation). Role changes and
-- deactivation are deliberate operator actions done as bizos_migrator, never by the app role, so a
-- compromised app connection cannot promote itself or alter staff. (Cascade deletes from users run
-- as the table owner and are unaffected.)
REVOKE UPDATE, DELETE, TRUNCATE ON "platform_admins" FROM bizos_app;
