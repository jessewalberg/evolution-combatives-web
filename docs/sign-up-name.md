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
| Mobile register | `signInWithOtp({ options: { data: { full_name }, shouldCreateUser: true } })`, ec-mobile `src/services/auth.ts` (`signUpWithOTP`), called from `RegisterScreen.tsx`, whose form requires the name | when the account is created |
| Mobile code entry | `updateUser({ password, data })`, ec-mobile `src/services/auth.ts` (`completeRegistration`) | again: the same name, after the account exists |

Mobile has sent the name at creation since its first commit (`f7e4274`, 2025-06-28). Neither app sends a name to auth
metadata any other way: `signInWithOAuth` and `adminUpdateUser` exist in both apps' auth services but nothing calls
them, and their other `updateUser` calls change only the password or the email (`git grep` on both repositories' main,
2026-12-05).

`public.handle_new_user()`, run `AFTER INSERT ON auth.users` (`20251019000000_fix_user_profile_trigger.sql`), creates the
profile. Before this migration it inserted `id`, `email`, `subscription_tier`, `admin_role` and `last_active`, never
`full_name`. Only that October 2025 migration's one-time backfill copied names, for accounts that had no profile then.

## The rule

The stored name is the metadata's `full_name` when it is a JSON string, with spaces, tabs and line breaks trimmed from
both ends and cut to 100 characters (the web sign-up schema's maximum, `src/lib/form-schemas/sign-up.ts`; the mobile
form has none). A blank, missing or non-string value stores nothing (NULL).

1. **New account.** `handle_new_user()` inserts the name with the rest of the profile, in the transaction that creates
   the account.
2. **Backfill, once.** The migration fills every NULL or blank `profiles.full_name` from its account's metadata by the
   same rule. Profiles that already have a name, and profiles whose account has no usable metadata name, are untouched.
   Running it twice in a row changes nothing more. The existing `set_updated_at` and `set_updated_at_profiles` triggers
   (both `BEFORE UPDATE` on `profiles`, `20251018162727_remote_schema.sql`) stamp `updated_at` on the rows it fills, as
   they do on every profile update.

Auth updates leave `profiles` alone, as before this change: a later `updateUser`, a password or email change, or a
sign-in never writes a profile. A name that reaches auth metadata only after the account exists is not copied; no path
sends one (above), and a member changes their name in Edit Profile.

### Why no trigger on auth updates

The first version of this change also filled a blank profile name from a later `updateUser`, with an `AFTER UPDATE`
trigger on `auth.users`. Its review showed the cost. The trigger wrote the profile row inside Supabase Auth's own
update, so a profile row locked by another transaction held that update: under a statement timeout the member's code
entry failed, and with the lock error caught the name was lost, while resending the same name never retried. It also
had nothing to do, because every path sends the name at creation and the code entry only resends it. Sign-up now
writes the name only into the profile row it is creating, which no other transaction can hold.

Everything else `handle_new_user()` does stays: the same columns and values, `SECURITY DEFINER`, its owner and grants
(`CREATE OR REPLACE FUNCTION` keeps both), and the `EXCEPTION WHEN OTHERS` handler that logs a warning instead of
failing the sign-up. Supabase warns that a failing trigger on `auth.users` blocks sign-ups
([User Management](https://supabase.com/docs/guides/auth/managing-user-data)).

Following Supabase's guidance for `SECURITY DEFINER` functions, the function now sets `search_path = ''` and names the
schema of every table it uses ([Database functions](https://supabase.com/docs/guides/database/functions), "Security
definer vs invoker"; [User Management](https://supabase.com/docs/guides/auth/managing-user-data), both read
2026-12-05).

A member can change their own user metadata with `updateUser`, and Auth does not check the values (User Management,
same page). That gives no new power here: metadata is read when the account is created and once by the backfill, only
into the member's own empty profile name, which the member can set directly in Edit Profile anyway. It never reaches a
protected column.

## How it reaches production

`.github/workflows/deploy.yml` says migrations go out by `supabase db push` in the release checklist, but the Supabase
GitHub integration is connected to the production project and may apply a merged migration to production at the
merge (`GO-LIVE.md`, Supabase migrations). **Treat the merge of this file as a production database change.** It runs
in one transaction with `lock_timeout` of 5 s: if it cannot lock the profiles it fills within 5 s, or any statement
fails, the whole file rolls back and sign-up behaves as before.

It does not hold sign-ups: replacing the function takes no lock a sign-up waits for, and the backfill reads
`auth.users` and updates only the blank profiles (`scripts/check-signup-name.mjs` signs up an account while the
migration's transaction is open). The backfill is one `UPDATE` of the blank profiles.

The hosted schema was not read for this change; it may differ from the checked-in migrations.

After it is applied: create a test account with a name and confirm its profile's `full_name`, and read
`SELECT count(*) FROM public.profiles WHERE full_name IS NULL OR btrim(full_name, E' \t\r\n') = ''` before and after.

## Rollback

A Git revert does not undo an applied migration. Roll back with a new migration that restores the previous insert and
keeps the empty `search_path`:

```sql
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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
```

The names already stored stay, the backfill's and those of accounts created since. That is safe: each one is the name
the member typed at sign-up, stored where the member's own Edit Profile would put it, readable only by the member,
admins and the service role under the checked-in profile policies (`20251018162727_remote_schema.sql`,
`20260807000000_align_admin_dashboard_schema.sql`), and the member can change it at any time. Removing them would erase
names members may have kept since.
