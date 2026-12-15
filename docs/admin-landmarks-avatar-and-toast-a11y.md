**For Jesse:** Keyboard users can skip the admin menu, and initials, shortcuts and notifications are easier to read.
**You:** Nothing right now.
**By:** These changes stay in review until release.

## Admin accessibility checks

PROD-3197 and PROD-3138 cover initials, Quick Actions and notifications. This part of PROD-3082 covers admin navigation, breadcrumb lists and password recovery.

- The [skip link](https://www.w3.org/WAI/WCAG22/Techniques/general/G1) should be the first tab stop and move focus to the main landmark. Each navigation region needs a distinct name. Each breadcrumb, including the expansion control, belongs in a list item.
- Keep default initials above 7:1 in light mode and normal text at [4.5:1 or higher](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) in both themes. Use [Sonner toast options](https://sonner.emilkowal.ski/toaster) to keep notifications readable and their dismiss buttons at least [24 CSS pixels square](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).
- Run the [Playwright accessibility checks](https://playwright.dev/docs/accessibility-testing) against the built Worker with stand-in records. Check keyboard focus and computed colors alongside axe in Chromium and WebKit at 375×812 and 1280×800.

```sh
bun run cf-typegen
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-landmarks-avatar-toast.mjs
```

See [Worker types](https://developers.cloudflare.com/workers/languages/typescript/), [Playwright release notes](https://playwright.dev/docs/release-notes) and [Sonner releases](https://github.com/emilkowalski/sonner/releases) for tooling changes.
