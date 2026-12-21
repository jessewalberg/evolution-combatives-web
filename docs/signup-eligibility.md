**For Jesse:** `/sign-up` and `/login` now say who gets admin access: anyone can create an account, but a new account has none until a super admin gives it a role.<br>
**You:** Read "Gaps" below.<br>
**By:** The draft stays off production until release approval.

## PROD-3563 · Who may register, and how access is granted

The sign-up page said "Register for admin dashboard access" and "Authorized personnel only. All access is monitored and logged.", without saying what registering does. What the code does today:

1. Anyone can submit the form. There is no invite, allow-list or approval queue in the app (`src/routes/sign-up.tsx` calls `supabase.auth.signUp`; the only checks are the field rules).
2. The new account gets **no admin role**. `public.handle_new_user()` inserts the profile with `admin_role` NULL (`supabase/migrations/20261205000000_signup_keeps_full_name.sql`; a member who registers in the mobile app gets the same).
3. After a successful sign-up the page shows "Account created! Please check your email to confirm your account before signing in." and, two seconds later, goes to `/login`.
4. Signing in with an account that has no admin role is refused: the login page signs it out again and says "Access denied. This account does not have admin privileges.", and the auth guard in `src/start.ts` sends a signed-in account with no role away from every admin page.
5. An admin role is given only by a super admin, in the Admin Role field of the user's page (`src/routes/users/$id.tsx`). The database enforces it: `protect_profile_admin_role` (`20260807000000_align_admin_dashboard_schema.sql`) rejects any change to `admin_role` unless the caller is a `super_admin` or a database owner role.

The copy and its one-line `AuthSubtitle` live in `src/components/auth-access-note.tsx`, so the route functions do not grow (the repo's function-length ratchet). Added, and nothing else changed (existing lines, permissions and flows stay):

- `/sign-up`, under "Register for admin dashboard access": *Anyone can create an account, but a new account has no admin access. A super admin must give it an admin role before you can sign in to this dashboard.*
- `/login`, under "Access your admin dashboard": *A new account has no admin access until a super admin gives it an admin role.*

## Gaps

- The database function and trigger are read from `supabase/migrations/`. The live databases were not queried.
- Whether Supabase requires email confirmation is a project setting that is not in this repository, so the copy does not promise it; the existing toast and login messages stay as they were.
- There is no in-app way to ask for admin access, and the sign-in pages have no support contact.
- After sign-up the page goes to `/login?message=check_email`, but the login page does not read `message`, so it shows nothing about it. Not changed here.

## Verification

Build with the local Supabase stand-ins (`VITE_SUPABASE_URL=https://supabase.invalid VITE_POSTHOG_KEY='' bun run build`), then run `bun scripts/verify-signup-eligibility.mjs`. It opens the built routes in Chromium against loopback fixtures and checks: the copy on both pages; that a sign-up submit makes exactly one non-read or rpc request, `POST /auth/v1/signup` (any other write or rpc call from the page, to any host, fails the check and is listed) and goes to `/login`; that an account with no admin role is refused with "Access denied…" and signed out; that `/dashboard`, `/users` and `/qa` with no session still answer 302 to `/login`; and the console for errors and hydration warnings.

Visual baselines are Linux-only and are not regenerated here. The ones that change: `login-desktop`, `login-mobile`, `sign-up-desktop` and `sign-up-mobile` in `e2e/visual/public.spec.ts-snapshots/`.
