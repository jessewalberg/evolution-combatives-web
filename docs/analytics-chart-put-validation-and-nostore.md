# Analytics chart layout, content PUT validation, and API no-store caching

## Top Video Performance bar chart

In [Recharts](https://recharts.org/en-US/api/BarChart), a horizontal bar chart with a numeric `XAxis` and categorical `YAxis` requires `layout="vertical"`. `src/routes/analytics.tsx` renders the Top Video Performance `<BarChart>` with `layout="vertical"` so bars and Y-axis video titles display instead of collapsing.

## Content PUT payload validation

`PUT /api/content/categories/:id` (`src/server/content/categories-id.ts`) and `PUT /api/content/disciplines/:id` (`src/server/content/disciplines-id.ts`) validate all provided fields before calling `contentMutations`:

- `name` and `slug`: non-empty strings, stored trimmed.
- `subscription_tier_required`: one of `none`, `tier1`, `tier2`, `tier3`.
- `sort_order`: finite number.
- `is_active`: boolean.
- `description`, `color`, `icon`: `string` or `null`.
- `discipline_id` (categories): valid UUID.
- Empty update objects with no valid fields return HTTP `400` (`No valid fields provided for update`).

The Categories management form (`src/routes/dashboard/content/categories.tsx`) trims `name` and `slug` before submit to match discipline forms.

## Default `Cache-Control: no-store` for JSON responses

`json()` in `src/lib/http.ts` defaults `Cache-Control` to `no-store` whenever the caller does not pass a `Cache-Control` header, ensuring authenticated API routes (including `/api/cloudflare/upload`, `/api/dashboard/metrics`, `/api/content/*`, `/api/admin/content`, and auth JSON error responses) are not cached while honoring explicit caller headers.

## Verification

Run `bun scripts/verify-analytics-put-and-nostore.mjs` after building to verify `json()` header behavior, Worker `PUT` validation and `Cache-Control: no-store` responses via Miniflare, and Chromium rendering of the Top Video Performance bar chart.
