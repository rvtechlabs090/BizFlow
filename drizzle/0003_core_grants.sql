-- Privileges and definer functions for the core schema.

-- Audit tables are insert-only for the runtime role [03 §5.2, ruling R1].
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs" FROM bizos_app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "platform_audit_logs" FROM bizos_app;--> statement-breakpoint

-- Ruling R2: login runs with no tenant context, yet must list the user's memberships across
-- tenants. This SECURITY DEFINER function (owned by bizos_migrator) is the only cross-tenant read
-- path. Because memberships has FORCE ROW LEVEL SECURITY, the owner is bound by RLS too, so it
-- gets a SELECT-only policy scoped to bizos_migrator (never bizos_app/PUBLIC; the RLS coverage
-- test asserts no other permissive policy reaches those roles).
CREATE POLICY membership_lookup_definer ON "memberships" AS PERMISSIVE FOR SELECT TO bizos_migrator USING (true);--> statement-breakpoint

CREATE FUNCTION list_user_memberships(p_user_id uuid)
RETURNS TABLE (membership_id uuid, tenant_id uuid, tenant_name text, tenant_status text, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT m.id, m.tenant_id, t.name, t.status, m.status
  FROM public.memberships m
  JOIN public.tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id AND m.status <> 'disabled'
  ORDER BY t.name, m.id
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION list_user_memberships(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION list_user_memberships(uuid) TO bizos_app;
