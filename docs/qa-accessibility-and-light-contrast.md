# Q&A accessibility and light-mode contrast (PROD-3196, PROD-3007, PROD-3082)

Both Q&A admin routes (`/qa` and `/qa/$id`) render outside `<AdminLayout>`, so each route owns its top-level `<main id="main-content">` landmark across loading, access-denied, empty, not-found, and populated states.

## Contrast and theme rules

In `src/styles/app.css`, unlayered element rules set colors on headings (`h1`–`h6`) and text containers (`p`, `span`, `div`), but form labels (`<label>`), `<select>`, and `<textarea>` elements inherit Tailwind `@layer utilities` classes directly.

- Form labels in the `/qa/$id` Answer Composer (`Your Answer`, `Send email notification`, `Send push notification`), the `/qa` Answer Modal, and the `/qa` filter drawer use layered theme-aware utilities (`text-neutral-700 dark:text-neutral-300`) so light mode exceeds 4.5:1 on white/light surfaces while dark mode keeps the exact `#cbd5e1` appearance.
- Inputs, `<select>` controls, `<textarea>` controls, and secondary drawers (`bg-white`/`bg-neutral-50` in light mode, `dark:bg-neutral-800`/`dark:bg-neutral-700` in dark mode) pair theme-aware backgrounds, borders, and foregrounds (`text-neutral-900 dark:text-neutral-50`) to maintain >= 4.5:1 contrast without changing dark-mode visual snapshots.

## Landmarks, headings, and control names

- Both `/qa` and `/qa/$id` wrap their root view in a single `<main id="main-content">` landmark.
- Non-interactive `<Avatar>` usages on Q&A routes pass `aria-label={undefined}` so the underlying roleless `<div>` does not trigger `aria-prohibited-attr` while the surrounding text and inner `<img>` `alt` preserve the user's name.
- Headings on `/qa` progress sequentially (`h1` -> `h2` on empty state and question rows; `h2` dialog title -> `h3` inside the quick-answer modal) with identical visual typography classes.
- Interactive controls on `/qa` and `/qa/$id` carry explicit accessible names: `<label htmlFor>` links the answer `<textarea>` fields and the Answer Status `<select>`, the sort `<select>` and sort-direction `<Button>` have `aria-label`s, the selection table header includes screen-reader text, and header/row checkboxes carry `aria-label` attributes.

## Local verification

Build with a stand-in Supabase origin and run both Q&A verification scripts:

```sh
bun run cf-typegen
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-qa-a11y-contrast.mjs
bun scripts/check-qa-admin.mjs
```

`scripts/check-qa-a11y-contrast.mjs` verifies `/qa` and `/qa/$id` against the built Worker in Playwright Chromium and WebKit across `375x812` and `1280x800` viewports in both light and dark themes.

References checked 2026-12-15:
- [WCAG 2.2 Understanding SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
- [WAI-ARIA APG Landmarks](https://www.w3.org/WAI/ARIA/apg/practices/landmark-regions/)
- [Deque axe-core rules (`landmark-one-main`, `aria-prohibited-attr`, `heading-order`, `select-name`, `label`)](https://dequeuniversity.com/rules/axe/)
