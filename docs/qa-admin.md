# Q&A moderation

Both editors remember a confirmed answer insert until its question update succeeds. Retry the same trimmed text in the same editor to finish the status change. A different question, author, text or official flag identifies a different reply. Reloading loses this in-memory record. If the insert itself times out, check the thread before posting again.

On the detail page, **Retry notification** repeats only the requested email and push call for the saved answer. The dashboard requires an explicit success response. It cannot verify receipt or rule out duplicate delivery if the function sent a message before failing.

The default list still shows the first 100 rows. Search, tier and answer filters read ordered pages before filtering locally. Search includes answer text and reuses those pages as you type. The count, confirmation and bulk update include only visible selections. Closing the list editor discards the draft.

Run `bun scripts/check-qa-admin.mjs` with Playwright Chromium installed. It exercises both route components against a loopback Supabase stand-in without sending messages.

References checked 2026-12-15 — Supabase [ranges](https://supabase.com/docs/reference/javascript/range), [function responses](https://supabase.com/docs/reference/javascript/functions-invoke) and [changelog](https://supabase.com/changelog), [Bun bundler](https://bun.sh/docs/bundler), [Playwright releases](https://playwright.dev/docs/release-notes) and [Worker types](https://developers.cloudflare.com/workers/languages/typescript/).
