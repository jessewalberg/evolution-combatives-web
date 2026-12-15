**For Jesse:** `/auth/confirm` now scrubs tokens from the URL and console, Supabase RLS restricts content writes to content/super admins while letting members read answers to their own questions, and content/processing APIs reject malformed JSON or IDs with HTTP 400.
**You:** Nothing right now.
**By:** No release date. This change stops at a draft PR.

## `/auth/confirm` Token Scrubbing and Main Landmark (`PROD-3180`, `PROD-3082`)

`/auth/confirm` (`src/routes/auth/confirm.tsx`) previously logged query parameters, hash fragments, and the full `window.location.href` to `console.log`, stored serialized `debugInfo` in React state on every error branch, and left verification/session tokens (`token_hash`, `code`, `access_token`, `refresh_token`, `error_description`) in the address bar and browser history.

- All `debugInfo` construction, console logging, React state storage, and DOM rendering are removed.
- Immediately after capturing `search` and `window.location.hash` values at the top of `useEffect` (before creating the browser client, awaiting Supabase verification, or returning on `error`), sensitive parameters are scrubbed via [`window.history.replaceState(null, '', '/auth/confirm')`](https://developer.mozilla.org/en-US/docs/Web/API/History/replaceState) while preserving `redirect_to` in local state for `already_verified` redirects.
- The outer page wrapper is a `<main id="main-content">` landmark so `/auth/confirm` satisfies WCAG 2.2 AA `landmark-one-main` with zero visual change.

## Supabase Content RLS and Member Q&A Answer Visibility (`PROD-3182`)

Migration `supabase/migrations/20261215143500_content_rls_and_member_answers.sql` aligns database [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security) with web RBAC (`src/lib/api-auth.ts`):

- Replaces `"Admins can manage categories"`, `"Admins can manage disciplines"`, `"Admins can manage instructors"`, and `"Admins can manage videos"` (`FOR ALL TO authenticated`) to require `public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])` in both `USING` and `WITH CHECK`, blocking `support_admin` from mutating content tables via PostgREST while keeping existing public `SELECT` policies intact.
- Adds idempotent `SELECT` policy `"Users can view answers to own questions"` on `public.answers` (`FOR SELECT TO authenticated`) allowing members to read answers where `EXISTS (SELECT 1 FROM public.questions q WHERE q.id = answers.question_id AND q.user_id = auth.uid())`.

## Bearer CSRF Exemption and API Request Validation (`PROD-3183`)

- `src/lib/csrf-protection.ts` (`needsCSRFProtection`) exempts `pathname === '/api/video/signed-url'` because `src/server/video/signed-url.ts` authenticates solely via `Authorization: Bearer <token>` and never reads session cookies (matching `/api/mobile/*`). Cookie-authenticated routes remain protected.
- Content, upload, and video-processing endpoints (`categories.ts`, `categories-id.ts`, `categories-merge.ts`, `categories-reorder.ts`, `disciplines.ts`, `disciplines-id.ts`, `cloudflare/upload.ts`, `video-processing/sync-single.ts`, `video-processing/update-status.ts`):
  - Authenticate via `validateApiAuthWithSession(...)` before validating IDs or parsing request bodies.
  - Parse JSON safely and require a plain JSON object body, returning HTTP `400` (`{ success: false, error: 'Invalid JSON body' }`) on syntax errors or non-object payloads instead of `500`.
  - Validate UUID path/body identifiers (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`) and Cloudflare Stream video IDs (`isValidStreamVideoId`, 32 lowercase hex characters) before calling Supabase or Cloudflare Stream, returning HTTP `400`.

## Local Proof

Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`, then run `bun scripts/check-auth-confirm-rls-api.mjs`. The check verifies:

1. Playwright Chromium and WebKit against the built Worker preview: `/auth/confirm` scrubs `?token_hash=...`, `?code=...`, and `#access_token=...&refresh_token=...`, emits zero console or DOM occurrences of those tokens, and passes `axe-core` `landmark-one-main`.
2. Direct CSRF and built-Worker API requests: Bearer `POST /api/video/signed-url` bypasses CSRF while cookie-authed `POST /api/content/categories` still requires CSRF (`403`); unauthenticated calls return `401`; malformed JSON, non-UUIDs, and invalid Stream IDs return `400` before reaching Supabase/Cloudflare.
3. Ordered SQL migration audit confirming final active policies on `videos`, `categories`, `disciplines`, `instructors`, and `answers`.
