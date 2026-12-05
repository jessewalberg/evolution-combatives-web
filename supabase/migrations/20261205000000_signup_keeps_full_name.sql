-- The name typed at sign-up never reached profiles.full_name.
--
-- Every sign-up (web signUp, mobile signInWithOtp) sends the name only as
-- auth metadata, raw_user_meta_data->>'full_name', and mobile's code entry
-- sends it again with updateUser({ data }). handle_new_user() inserted the
-- profile without it, so members had no stored name unless they typed it
-- again in Edit Profile. docs/sign-up-name.md has the paths and sources.
--
-- The stored name: the metadata's full_name when it is a JSON string, with
-- spaces, tabs and line breaks trimmed from both ends, cut to 100 characters
-- (the web sign-up schema's maximum); blank, missing or not a string: NULL.
-- The same expression is written four times below (insert, update, and
-- twice in the backfill); keep them identical.
--
-- A merge to main may apply this file to production through the Supabase
-- GitHub integration, which runs each file in one transaction. Any error
-- below rolls the whole file back and sign-up behaves as before. Rollback
-- after it is applied: docs/sign-up-name.md, Rollback.

-- Wait at most 5 s for a lock, then roll back instead of queueing.
SET LOCAL lock_timeout = '5s';

-- CREATE OR REPLACE TRIGGER needs PostgreSQL 14.
DO $$
BEGIN
    IF current_setting('server_version_num')::int < 140000 THEN
        RAISE EXCEPTION 'signup_keeps_full_name needs PostgreSQL 14 or later, found %',
            current_setting('server_version');
    END IF;
END;
$$;

-- 1. New accounts. The same columns and values as before, plus full_name.
-- CREATE OR REPLACE keeps the function's owner and grants; the EXCEPTION
-- handler still logs instead of failing the sign-up. search_path is now
-- empty, as Supabase advises for SECURITY DEFINER functions, so every
-- table is named with its schema.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (
    id,
    email,
    subscription_tier,
    admin_role,
    last_active,
    full_name
  )
  VALUES (
    NEW.id,
    NEW.email,
    'none', -- Default subscription tier
    NULL,   -- Not an admin by default
    NOW(),  -- Set last_active to now
    CASE WHEN jsonb_typeof(NEW.raw_user_meta_data -> 'full_name') = 'string'
      THEN NULLIF(rtrim(left(btrim(NEW.raw_user_meta_data ->> 'full_name', E' \t\r\n'), 100), E' \t\r\n'), '')
    END
  );
  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    -- Log the error but don't fail user creation
    RAISE WARNING 'Failed to create profile for user %: %', NEW.id, SQLERRM;
    RETURN NEW;
END;
$$;

-- 2. A name that arrives after the account exists (mobile code entry's
-- updateUser({ data })). It fills the profile's name only while that name
-- is NULL or blank: a name already in profiles, such as one saved in Edit
-- Profile, is never overwritten. Errors are logged, never raised, so a
-- profile problem cannot block an auth update.
CREATE OR REPLACE FUNCTION public.fill_profile_name_from_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
BEGIN
  v_name := CASE WHEN jsonb_typeof(NEW.raw_user_meta_data -> 'full_name') = 'string'
    THEN NULLIF(rtrim(left(btrim(NEW.raw_user_meta_data ->> 'full_name', E' \t\r\n'), 100), E' \t\r\n'), '')
  END;

  IF v_name IS NOT NULL THEN
    UPDATE public.profiles
    SET full_name = v_name
    WHERE id = NEW.id
      AND (full_name IS NULL OR btrim(full_name, E' \t\r\n') = '');
  END IF;

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'Failed to fill profile name for user %: %', NEW.id, SQLERRM;
    RETURN NEW;
END;
$$;

-- A trigger runs without EXECUTE; no API role needs to call it.
REVOKE ALL ON FUNCTION public.fill_profile_name_from_auth() FROM PUBLIC, anon, authenticated;

-- SHARE ROW EXCLUSIVE on auth.users until commit: reads continue; sign-ups
-- and auth updates wait, at most 5 s for open writes.
CREATE OR REPLACE TRIGGER on_auth_user_name_updated
AFTER UPDATE ON auth.users
FOR EACH ROW
WHEN (NEW.raw_user_meta_data -> 'full_name' IS DISTINCT FROM OLD.raw_user_meta_data -> 'full_name')
EXECUTE FUNCTION public.fill_profile_name_from_auth();

-- 3. Backfill, once: fill only NULL or blank names from the same rule.
-- Named profiles and accounts without a usable metadata name are untouched;
-- running it again changes nothing. set_updated_at stamps updated_at on the
-- rows it fills, as on every profile update.
UPDATE public.profiles AS p
SET full_name = CASE WHEN jsonb_typeof(u.raw_user_meta_data -> 'full_name') = 'string'
    THEN NULLIF(rtrim(left(btrim(u.raw_user_meta_data ->> 'full_name', E' \t\r\n'), 100), E' \t\r\n'), '')
  END
FROM auth.users AS u
WHERE u.id = p.id
  AND (p.full_name IS NULL OR btrim(p.full_name, E' \t\r\n') = '')
  AND CASE WHEN jsonb_typeof(u.raw_user_meta_data -> 'full_name') = 'string'
    THEN NULLIF(rtrim(left(btrim(u.raw_user_meta_data ->> 'full_name', E' \t\r\n'), 100), E' \t\r\n'), '')
  END IS NOT NULL;
