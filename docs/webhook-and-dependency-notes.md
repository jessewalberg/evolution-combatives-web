# Stream Webhook Hardening & Dependency Refresh Notes (`PROD-3095`, `PROD-2774`)

## Cloudflare Stream webhook hardening (`PROD-3095`)

- **Payload size cap (`src/server/webhooks/cloudflare.ts`):** Inbound `POST /api/webhooks/cloudflare` requests are capped at **256 KiB (`262144` bytes)** before HMAC verification, JSON parsing, or database calls. Both an oversized `Content-Length` header and a streamed/chunked body crossing 262,144 bytes cancel the body reader and return HTTP `413` (`Payload too large`), avoiding unbounded `request.arrayBuffer()` allocation in Workers.
- **Multi-isolate replay deduplication (`supabase/migrations/20261215111500_stream_webhook_indexes_dedupe.sql`, `src/server/webhooks/cloudflare.ts`):** After two-sided `±300s` timestamp validation and constant-time HMAC-SHA256 verification of `<time>.<body>`, the handler derives `delivery_key = SHA-256(<time> + "." + rawBody)` and checks/records it in `public.webhook_logs.delivery_key` (no module-level mutable state). A partial unique index (`webhook_logs_delivery_key_success_idx` on `(delivery_key) where delivery_key is not null and success = true`) guarantees that sequential or concurrent signed retries return HTTP `200` idempotently without inserting duplicate `webhook_logs`, `notifications`, or `system_logs` rows, while failed deliveries (`success = false`) remain retryable. If the optional tables or column are not yet migrated (`42P01`, `PGRST205`, `42703`, `PGRST204`), the handler degrades cleanly.
- **Secondary indexes:** The additive migration adds `notifications_user_id_created_at_idx` on `public.notifications (user_id, created_at desc)` and `webhook_logs_cloudflare_video_id_created_at_idx` on `public.webhook_logs (cloudflare_video_id, created_at desc)`.
- **Type & allowlist cleanup:** `Database['public']['Tables']['notifications']` in `src/lib/shared/types/database.ts` matches `20261215090000_stream_webhook_tables.sql` (`id`, `user_id`, `title`, `message`, `type`, `category`, `metadata`, `read`, `created_at`), and the obsolete `STORED` allowlist entry in `scripts/check-visitor-errors.mjs` is removed.
- **Verification:** `bun scripts/check-stream-webhook.mjs` verifies `413` rejection on both `Content-Length` and chunked `> 256 KiB` payloads before HMAC/DB work, idempotent `200` deduplication for identical signed retries (sequential and concurrent) without duplicate rows, and all three indexes in `20261215111500_stream_webhook_indexes_dedupe.sql`.
- **Sources (checked 2026-12-15):**
  - [Cloudflare Stream — Using webhooks](https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/)
  - [Cloudflare Workers — Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/)
  - [PostgreSQL — Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html)

## December 2026 dependency refresh leftovers (`PROD-2774`)

- **Lint & comment cleanup:** Removed all six `@typescript-eslint/no-explicit-any` warnings in `src/lib/shared/services/database.ts` using typed query-row interfaces (`eslint --max-warnings=0 src/lib/shared/services/database.ts`) and updated the `@tanstack/start-server-core` version comment in `src/server.ts` to `1.169.46` to match `bun.lock`.
- **Deferred major upgrades (each requires its own verification pass):**
  - `@hookform/resolvers` 7: Zod input/output type checks and form submission coverage.
  - `react-dropzone` 20: file acceptance, rejection, and drag-and-drop upload checks.
  - `stripe` 23: API-version review plus test-mode checkout and webhook checks.
  - `eslint` 10 & `@eslint/js` 10: flat-config, local rule, and recommended-rule compatibility review.
  - `typescript` 7: compiler config and Vite/Workers type compatibility checks.
  - `@cloudflare/vite-plugin` 2: separate Worker build, Miniflare, and preview validation.
  - `dotenv` 18: environment loading and precedence checks for Playwright.
  - `@types/node` 26: alignment with the supported Node runtime and Worker declarations.
- **`seroval` scoped overrides:** `package.json` holds TanStack Router/Start packages on `seroval` `~1.8.6` (`seroval-plugins` `~1.8.1`) because `solid-js` (pulled in by `@tanstack/react-router-devtools`) declares `~1.6.11` and Bun otherwise merges both onto `1.6.12`. Remove these overrides once `solid-js` widens its range or devtools leave production dependencies, and move to the newest 1.8/1.9 release at the next refresh (1.8.7 and 1.8.8 settle decoded promises later and trim typed-array subclasses).
