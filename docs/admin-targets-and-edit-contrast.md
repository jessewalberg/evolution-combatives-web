# Admin contrast and pointer targets

**For Jesse:** Video editing and processing should be readable in light mode, and small admin controls should be easier to tap.
**You:** Nothing right now.
**By:** This stays in draft pending review.

## Acceptance checks

- PROD-3195 and PROD-3135 follow [WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Check normal text at 4.5:1 or higher and large text at 3:1 or higher. Cover the edit header, navigation and form, plus the processing monitor. PR #110 covers shared status badges separately.
- PROD-3199 uses [WCAG 2.2 SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). Aim for a full 24 × 24 CSS pixel area on each breadcrumb link and checkbox label. Click beyond the native checkbox square and verify a single toggle. Keep existing glyph sizes, row positions and dark screenshots unchanged.

## Local verification

Use synthetic visual fixtures with the built Worker on loopback. Run Chromium and WebKit at 375 × 812 and 1280 × 800 in both themes. Pair [Playwright accessibility scans](https://playwright.dev/docs/accessibility-testing) with measured boxes and pointer interaction. See [Playwright release notes](https://playwright.dev/docs/release-notes) for browser revisions.

```sh
bun install --frozen-lockfile
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-admin-targets-and-edit-contrast.mjs
```

Compare full-page dark captures against the same fixtures on the base commit. Do not update snapshots. To check the detector, temporarily restore the fixed dark edit background, rebuild, confirm a failure in light mode, then restore and rebuild.
