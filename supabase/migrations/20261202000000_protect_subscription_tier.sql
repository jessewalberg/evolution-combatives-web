-- A member could set their own plan tier.
--
-- "Users can update own profile" (20260807000000) lets a signed-in member
-- update any column of their own row, and protect_profile_admin_role guarded
-- only admin_role and manual_tier (20261012100000). So a member could write
-- subscription_tier, stripe_reconcile_version and is_active with their own
-- session. Signed video URLs never read subscription_tier, but admin screens
-- show it as the plan.
--
-- subscription_tier and stripe_reconcile_version are written only by
-- reconcile_stripe_entitlement (20261012000000), a SECURITY DEFINER function
-- that only service_role may execute; inside it current_user is its owner.
-- is_active is an admin's suspension, set by super admins from the user page,
-- like admin_role and manual_tier.
--
-- RLS cannot compare OLD and NEW values (WITH CHECK sees only the new row),
-- and column privileges apply to the whole authenticated role, which admins
-- share with members. So the trigger compares them. README.md, Profile row
-- rules, has the sources.
--
-- A merge to main may apply this file to production through the Supabase
-- GitHub integration, which runs each file in one transaction. It fails
-- closed: any error below rolls the whole file back and the previous guard
-- stays (docs/GO-LIVE.md, How 20261202000000 fails closed; rollback there).

-- Wait at most 5 s for a lock, then roll back instead of queueing.
SET LOCAL lock_timeout = '5s';

-- Catalog reads only, no lock on profiles. The guard below lets the tier
-- change only for postgres, service_role and supabase_admin, and inside the
-- SECURITY DEFINER reconcile current_user is the function's owner: under any
-- other owner every Stripe webhook would be refused after this migration.
-- CREATE OR REPLACE TRIGGER needs PostgreSQL 14.
DO $$
DECLARE
    v_owner name;
BEGIN
    IF current_setting('server_version_num')::int < 140000 THEN
        RAISE EXCEPTION 'protect_subscription_tier needs PostgreSQL 14 or later, found %',
            current_setting('server_version');
    END IF;

    SELECT r.rolname
    INTO v_owner
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
    WHERE p.oid = 'public.reconcile_stripe_entitlement(uuid, bigint, text, bigint, text, text, text[], bigint, text, text, timestamptz, timestamptz, boolean, timestamptz)'::regprocedure;

    IF v_owner IS NULL OR v_owner NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'reconcile_stripe_entitlement is owned by %, not postgres or supabase_admin; the tier guard would refuse every Stripe webhook',
            coalesce(v_owner::text, '<none>');
    END IF;
END;
$$;

-- No lock on profiles; replaces the function body in this transaction.
CREATE OR REPLACE FUNCTION public.protect_profile_admin_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.admin_role IS DISTINCT FROM OLD.admin_role
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
        AND NOT public.current_user_has_admin_role(ARRAY['super_admin']) THEN
        RAISE EXCEPTION 'Only super admins can change admin roles'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.manual_tier IS DISTINCT FROM OLD.manual_tier
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
        AND NOT public.current_user_has_admin_role(ARRAY['super_admin']) THEN
        RAISE EXCEPTION 'Only super admins can change manual tier'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.is_active IS DISTINCT FROM OLD.is_active
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
        AND NOT public.current_user_has_admin_role(ARRAY['super_admin']) THEN
        RAISE EXCEPTION 'Only super admins can change account status'
            USING ERRCODE = '42501';
    END IF;

    IF (NEW.subscription_tier IS DISTINCT FROM OLD.subscription_tier
            OR NEW.stripe_reconcile_version IS DISTINCT FROM OLD.stripe_reconcile_version)
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin') THEN
        RAISE EXCEPTION 'Only the Stripe reconcile can change subscription tier'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_profile_admin_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.protect_profile_admin_role() TO authenticated, service_role;

-- SHARE ROW EXCLUSIVE on profiles: reads continue; waits at most 5 s for open
-- writes. DROP TRIGGER would take ACCESS EXCLUSIVE, which also blocks reads.
CREATE OR REPLACE TRIGGER protect_profile_admin_role
BEFORE UPDATE OF admin_role, manual_tier, is_active, subscription_tier, stripe_reconcile_version
ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.protect_profile_admin_role();
