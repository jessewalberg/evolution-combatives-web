# The name typed at sign-up

Every sign-up form asks for a full name, but until `20261205000000_signup_keeps_full_name.sql` the name never reached
`profiles.full_name`. The mobile app greets members by that column and its Profile screen shows "Set Your Name" when it
is empty, so every member who signed up after October 2025 saw no name unless they typed it again in Edit Profile.

## Where each sign-up path puts the name

No sign-up path writes `profiles` itself. Each one sends the name to Supabase Auth as user metadata, which Auth stores
in `auth.users.raw_user_meta_data` ([User Management](https://supabase.com/docs/guides/auth/managing-user-data),
"Adding and retrieving user metadata"):

| Path | Call | When the name arrives |
|---|---|---|
| Web sign-up page | `supabase.auth.signUp({ options: { data: { full_name } } })`, `src/routes/sign-up.tsx` | when the account is created |
| Web sign-up API | the same call, `src/server/auth/sign-up.ts` | when the account is created |
| Mobile register | `signInWithOtp({ options: { data: { full_name }, shouldCreateUser: true } })`, ec-mobile `src/services/auth.ts` (`signUpWithOTP`), called from `RegisterScreen.tsx` | when the account is created |
| Mobile code entry | `updateUser({ password, data })`, ec-mobile `src/services/auth.ts` (`completeRegistration`) | after the account exists |

`public.handle_new_user()`, run `AFTER INSERT ON auth.users` (`20251019000000_fix_user_profile_trigger.sql`), creates the
profile. Before this migration it inserted `id`, `email`, `subscription_tier`, `admin_role` and `last_active`, never
`full_name`. Only that October 2025 migration's one-time backfill copied names, for accounts that had no profile then.

## The rule

The stored name is the metadata's `full_name` when it is a JSON string, with spaces, tabs and line breaks trimmed from
both ends and cut to 100 characters (the web sign-up schema's maximum, `src/lib/form-schemas/sign-up.ts`; the mobile
form has none). A blank, missing or non-string value stores nothing (NULL).

1. **New account.** `handle_new_user()` inserts the name with the rest of the profile.
2. **Name after creation.** A new trigger, `on_auth_user_name_updated`, runs `public.fill_profile_name_from_auth()`
   after an update to `auth.users` that changes the metadata's `full_name`. It fills the profile's name
   only while that name is NULL or blank. A name already in `profiles` is never overwritten: what a member saves in
   Edit Profile wins over anything in auth metadata.
3. **Backfill, once.** The migration fills every NULL or blank `profiles.full_name` from its account's metadata by the
   same rule. Profiles that already have a name, and profiles whose account has no usable metadata name, are untouched.
   Running it again changes nothing. The existing `set_updated_at` trigger also stamps `updated_at` on the rows it fills,
   as it does for every profile update.

Everything else `handle_new_user()` does stays: the same columns and values, `SECURITY DEFINER`, its owner and grants
(`CREATE OR REPLACE FUNCTION` keeps both), and the `EXCEPTION WHEN OTHERS` handler that logs a warning instead of
failing the sign-up. The new trigger function has the same handler, so a profile error never blocks `updateUser`.
Supabase warns that a failing trigger on `auth.users` blocks sign-ups
([User Management](https://supabase.com/docs/guides/auth/managing-user-data)).

Following Supabase's guidance for `SECURITY DEFINER` functions, both functions now set `search_path = ''` and name the
schema of every table they use ([Database functions](https://supabase.com/docs/guides/database/functions), "Security
definer vs invoker"; [User Management](https://supabase.com/docs/guides/auth/managing-user-data), both read
2026-12-05). The new function's execute right is revoked from `PUBLIC`, `anon` and `authenticated` (same page,
"Function privileges"); a trigger runs without it.

A member can already change their own user metadata with `updateUser`, and Auth does not check the values (User
Management, same page). That gives no new power here: the metadata name only fills an empty profile name, which the
member can set directly through Edit Profile anyway, and it never reaches a protected column.

## How it reaches production

`.github/workflows/deploy.yml` says migrations go out by `supabase db push` in the release checklist, but the Supabase
GitHub integration is connected to the production project and may apply a merged migration to production at the
merge (`GO-LIVE.md`, Supabase migrations). **Treat the merge of this file as a production database change.** It runs
in one transaction with `lock_timeout` of 5 s: if it cannot lock `auth.users` or the profiles it fills within 5 s, or
any statement fails, the whole file rolls back and sign-up behaves as before.

`CREATE OR REPLACE TRIGGER` on `auth.users` takes a SHARE ROW EXCLUSIVE lock until the transaction ends, which holds
new sign-ups and auth updates for that time; reads continue. The backfill is one `UPDATE` of the blank profiles.

The hosted schema was not read for this change; it may differ from the checked-in migrations.

After it is applied: create a test account with a name and confirm its profile's `full_name`, and read
`SELECT count(*) FROM public.profiles WHERE full_name IS NULL OR btrim(full_name) = ''` before and after.

## Rollback

A Git revert does not undo an applied migration. Roll back with a new migration that restores the previous function
and drops the new trigger and function:

```sql
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS on_auth_user_name_updated ON auth.users;
DROP FUNCTION IF EXISTS public.fill_profile_name_from_auth();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, subscription_tier, admin_role, last_active)
  VALUES (NEW.id, NEW.email, 'none', NULL, NOW());
  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'Failed to create profile for user %: %', NEW.id, SQLERRM;
    RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user() RESET search_path;
```

`DROP TRIGGER` takes an ACCESS EXCLUSIVE lock on `auth.users` for that transaction, so keep the lock timeout.

The names the backfill filled stay. That is safe: each one is the name the member typed at sign-up, stored where the
member's own Edit Profile would put it, readable only by the member, admins and the service role under the checked-in
profile policies (`20251018162727_remote_schema.sql`, `20260807000000_align_admin_dashboard_schema.sql`), and
the member can change it at any time. Removing them would erase names members may have kept since.
