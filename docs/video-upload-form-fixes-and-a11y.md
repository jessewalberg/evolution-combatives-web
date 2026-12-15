**For Jesse:** Admins can choose a video by keyboard and open the saved record after upload.<br>
**You:** Nothing right now.<br>
**By:** The draft stays off production until release approval.

## Upload contract

- Keep the empty drop zone's layout. A native button covers its existing click area, with a visible focus outline. Tab reaches it and Enter or Space opens the existing file input. Keep drag and drop on the container.
- Use the page H1, H2 for each section and H3 for queued filenames. Clear a category when the new discipline excludes it or the discipline is cleared.
- Keep the tier IDs. Match the monthly amounts in `src/server/dashboard/metrics.ts` (free, $19.99, $29.99, $39.99). This changes labels only.
- Send the Stream UID when creating the record. Preview the returned database UUID, falling back to the UID only if the response lacks an ID.
- Importing the form or processing service must schedule no polling. Skip origin-relative initialization on the server. The browser's former queue call was a no-op.

## Local verification

Run `bun install --frozen-lockfile`, `bun run cf-typegen`, then
`VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`.
Run `bun scripts/check-video-upload-form.mjs` against that build with Chromium and WebKit installed.
The check uses synthetic admin, catalog, upload and record responses on loopback. Rebuild after any form edit.
Compare the empty dark drop zone at 1440×900 and 390×844 against the original build before release.

References checked December 15, 2026 — [Workers request context](https://developers.cloudflare.com/workers/runtime-apis/fetch/),
[Workers updates](https://developers.cloudflare.com/changelog/?product=workers),
[Playwright file chooser](https://playwright.dev/docs/input#upload-files) and [release notes](https://playwright.dev/docs/release-notes).
