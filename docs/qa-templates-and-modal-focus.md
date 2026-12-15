# Q&A answers (PROD-3067, PROD-3122)

Apply `20261215124500_qa_templates_metrics.sql` after the dashboard schema migration
through the separate database release process. Check any existing tables for compatible
columns and policies first. The migration seeds no templates. Only authenticated admins
can read templates and record their own timing. An insert increments the selected
template's usage in the same transaction. If recording fails, the answer stays posted.

Each detail editor belongs to one question, including its pending status retry and
notification feedback. The repository has no `supabase/functions` implementation.
Treat an SDK error, explicit failure or string error as failed delivery. Accept empty
success responses. Retry delivery without posting the answer again.

The quick editor uses the shared dialog. Escape and Cancel discard that draft.
Run `bun scripts/check-qa-admin.mjs` for the local Chromium flow. Set
`QA_PG_BIN` to a PostgreSQL bin directory with `psql` on PATH to replay the metric
against a fresh socket-only cluster under `/var/tmp` with fixture profiles and questions.
Run `bun run cf-typegen`
before the build. Roll back the UI independently and retain the tables and records.

References consulted 2026-12-15
- [Supabase row security](https://supabase.com/docs/guides/database/postgres/row-level-security), [function invocation](https://supabase.com/docs/reference/javascript/functions-invoke) and [changes](https://supabase.com/changelog)
- [Radix Dialog](https://www.radix-ui.com/primitives/docs/components/dialog) and [React state resets](https://react.dev/learn/preserving-and-resetting-state)
- [Workers types](https://developers.cloudflare.com/workers/languages/typescript/) and [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/)
