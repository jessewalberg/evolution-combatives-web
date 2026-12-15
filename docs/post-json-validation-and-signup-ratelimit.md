**For Jesse:** Five `POST` API endpoints now return HTTP `400` on malformed or non-object JSON instead of `500`, and sign-up rate-limit headers never go negative.
**You:** Nothing right now.
**By:** No release date. This change stops at a draft PR.

## JSON Object Validation (`PROD-3240`)

[MDN `Request.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Request/json) rejects with a `SyntaxError` on empty or malformed JSON and resolves to any valid JSON value, including `null`, arrays, or primitives. Under [RFC 9110 §15.5.1 (`400 Bad Request`)](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.1), malformed or structurally invalid client payloads are `400` client errors rather than `500` server errors.

Five `POST` handlers are updated to wrap `request.json()` in a dedicated `try/catch` and require a non-null plain object (`parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)`):

- `src/server/auth/login.ts` (`POST /api/auth/login`)
- `src/server/auth/sign-up.ts` (`POST /api/auth/sign-up`)
- `src/server/mobile/subscriptions-create-checkout.ts` (`POST /api/mobile/subscriptions/create-checkout`)
- `src/server/mobile/video-signed-url.ts` (`POST /api/mobile/video/signed-url`)
- `src/server/video/signed-url.ts` (`POST /api/video/signed-url`)

Each returns HTTP `400` with a fixed client-error JSON body (`{ success: false, error: ... }`) and never exposes raw `SyntaxError` text. Existing authentication (`validateMobileAppAuth`, `validateBearerAuth`, profile checks) and rate-limit checks continue to run before body parsing so unauthenticated callers still receive `401` and rate-limited callers still receive `429`.

## Sign-Up `X-RateLimit-Remaining` Header (`PROD-3240`)

In `src/server/auth/sign-up.ts`, `checkRateLimit()` already computes `remaining` as `MAX_ATTEMPTS - attempts.count` after incrementing `attempts.count`. On a refused Supabase Auth sign-up, the handler now emits `Math.max(0, rateLimit.remaining).toString()` instead of `(rateLimit.remaining - 1).toString()`, so the 5th failed attempt reports `'0'` (never `'-1'`) and the 6th returns `429`.

## Local Proof

Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build` and run `bun scripts/check-post-json-validation.mjs`, which runs the built Worker in Miniflare against a local Supabase stand-in.
