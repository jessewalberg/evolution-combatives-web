# Disciplines Admin Counts, Pricing, Contrast & Accessibility (`PROD-3242`, `PROD-3244`, `PROD-3236`)

Defines the data, RBAC, accessibility, and form-validation contract for `/dashboard/content/disciplines` (`src/routes/dashboard/content/disciplines.tsx`) and `contentQueries.fetchDisciplines` (`src/services/content.ts`).

- **Measured Video Counts (`PROD-3242`):** When `includeCategories` is `true`, `contentQueries.fetchDisciplines(true)` selects `*, categories(*, videos(id))` so `GET /api/content/disciplines` embeds each category's video rows without transferring full video columns. `/dashboard/content/disciplines` sums video counts across each discipline's categories (supporting both embedded `videos` arrays and PostgREST `[{ count }]` aggregates).
- **Canonical Monthly Tier Labels (`PROD-3242`):** Discipline tier badges and selector options display canonical Bushido monthly plan labels: `Free` (`none`), `Tier 1 ($19.99)` (`tier1`), `Tier 2 ($29.99)` (`tier2`), and `Tier 3 ($39.99)` (`tier3`).
- **Light & Dark Theme Contrast (`PROD-3242`):** Headings, KPI counts, empty/error states, table cells, and solid status/tier badges use theme-aware contrast tokens (`text-foreground`, `text-muted-foreground`, `text-primary-foreground`, and `bg-green-700` on solid green badges, preserving dark-mode baseline colors) so light mode achieves >= 4.5:1 contrast with zero `axe-core` `color-contrast` violations while dark mode remains visually unchanged.
- **Content Mutation RBAC (`PROD-3242`):** Create, Edit, and Delete discipline controls render only when `canManageContent` is true (`super_admin` or `content_admin`); `support_admin` receives a read-only table while Worker endpoints enforce `content.write`.
- **Heading Hierarchy (`PROD-3244`):** `Disciplines Management` renders as an `<h2>` (`CardTitle level="h2"`) beneath the `<h1>` page title (`Disciplines`), keeping the empty-state heading nested at `<h3>` (`No disciplines found`).
- **Whitespace Guard (`PROD-3236`, client slice):** `Name` and `Slug` are trimmed before slug generation, form validation, and mutation submission. Whitespace-only required values surface inline field feedback, keep submission disabled, and send zero `POST`/`PUT` requests; valid inputs submit trimmed strings.

## Verification

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-disciplines-admin.mjs
```

## References (consulted 2026-12-15)

- [PostgREST Resource Embedding](https://docs.postgrest.org/en/stable/references/api/resource_embedding.html) and [Supabase JavaScript `select()`](https://supabase.com/docs/reference/javascript/select)
- [WCAG 2.2 SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and [SC 1.3.1 Info and Relationships](https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships.html)
- [Cloudflare Workers Testing with Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/)
