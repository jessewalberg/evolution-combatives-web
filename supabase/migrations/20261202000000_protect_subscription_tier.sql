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
-- owned by postgres that only service_role may execute; inside it
-- current_user is postgres. is_active is an admin's suspension, set by super
-- admins from the user page, like admin_role and manual_tier.
--
-- RLS cannot compare OLD and NEW values (WITH CHECK sees only the new row),
-- and column privileges apply to the whole authenticated role, which admins
-- share with members. So the trigger compares them. README.md, Profile row
-- rules, has the sources.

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

DROP TRIGGER IF EXISTS protect_profile_admin_role ON public.profiles;
CREATE TRIGGER protect_profile_admin_role
BEFORE UPDATE OF admin_role, manual_tier, is_active, subscription_tier, stripe_reconcile_version
ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.protect_profile_admin_role();
