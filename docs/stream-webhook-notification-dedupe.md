# Atomic Concurrent Stream Webhook Notification Deduplication (`PROD-3163`)

## Problem

In `src/server/webhooks/cloudflare.ts`, `sendAdminNotification` reads `public.notifications` for `(user_id, metadata->>'delivery_key')` and inserts missing rows before `logWebhookEvent` commits `webhook_logs.success = true` (keeping transient notification failures retryable). Under simultaneous cross-isolate Cloudflare Stream webhook deliveries for the same event, two isolates can both pass the initial `webhook_logs` and `notifications` `SELECT` checks before either writes `webhook_logs`, inserting duplicate `public.notifications` rows per admin.

## Design

1. **Additive unique partial expression index (`supabase/migrations/20261215211500_notifications_delivery_key_unique.sql`):**
   - Deduplicates any pre-existing `(user_id, (metadata->>'delivery_key'))` duplicates (keeping earliest `created_at, id`) before creating the index so `supabase db push` is safe and idempotent.
   - Adds `notifications_user_id_delivery_key_idx` as a partial unique expression index on `public.notifications (user_id, (metadata->>'delivery_key')) where metadata is not null and (metadata->>'delivery_key') is not null`.
   - Non-webhook notifications (which have no `metadata.delivery_key`) remain unconstrained.
2. **Concurrent `23505` handling (`src/server/webhooks/cloudflare.ts`):**
   - PostgREST `on_conflict` only accepts plain column names and cannot pass the expression target and `WHERE` predicate PostgreSQL requires for `ON CONFLICT` inference on a partial expression unique index.
   - `sendAdminNotification` therefore keeps a standard batch `INSERT` for missing admin rows and treats PostgreSQL `23505` (`unique_violation`) as an idempotent conflict:
     - Single-admin batch `23505` returns `'duplicate'` immediately (skipping duplicate `system_logs`).
     - Multi-admin batch `23505` re-queries `public.notifications` for that `delivery_key` and inserts any still-missing admin rows individually (ignoring per-row `23505`), so a partial prior or concurrent insert for admin A never drops admin B.
   - Non-`23505` errors (e.g., PostgREST `500`/`503`, `42501`, or network failures) still fail closed (`503`, preserving `#96`'s retryable failure contract) and record `webhook_logs.success = false` so Cloudflare Stream retries still deliver notifications.
   - Concurrent `webhook_logs` writes hitting `webhook_logs_delivery_key_success_idx` (`23505`) continue to return HTTP `200` (`deduplicated: true, updated: false`).

## Verification

- `bun scripts/check-stream-webhook-notification-dedupe.mjs` parses and executes the migration's partial unique index against SQLite, runs the built Worker on loopback against a stateful stand-in Supabase REST server with a barrier synchronizing two concurrent `Promise.all([POST, POST])` signed deliveries past `SELECT` before either `INSERT`s, and verifies:
  1. Concurrent race across multiple admins returns HTTP `200` for both deliveries, creates exactly 1 notification per admin, 1 `system_logs` row, and `webhook_logs.success = true`.
  2. Partial pre-existing state (admin 1 already notified, admin 2 not yet notified) and partial concurrent conflicts notify admin 2 without duplicating admin 1 and return HTTP `200`.
  3. Non-`23505` notification failures (PostgREST `500` / `42501`) fail closed (`503`) without setting `webhook_logs.success = true`, and a subsequent re-signed retry succeeds `200` with 1 notification per admin.
- Existing `bun scripts/check-stream-webhook.mjs` remains green.

## Sources (checked 2026-12-15)

- [PostgreSQL — Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html)
- [PostgreSQL — Indexes on Expressions](https://www.postgresql.org/docs/current/indexes-expressional.html)
- [PostgreSQL — Appendix A. PostgreSQL Error Codes (`23505` `unique_violation`)](https://www.postgresql.org/docs/current/errcodes-appendix.html)
- [PostgreSQL — `INSERT ... ON CONFLICT`](https://www.postgresql.org/docs/current/sql-insert.html)
- [PostgREST — Upsert (`on_conflict`)](https://docs.postgrest.org/en/v12/references/api/tables_views.html#upsert)
- [Cloudflare Stream — Using webhooks](https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/)
