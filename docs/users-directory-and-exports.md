# Users directory paging, lifetime member totals, and CSV progress

Admin user management (`/users` and `/users/$id`) reads Supabase tables through PostgREST in the browser using the signed-in admin's cookie session. Three caps previously truncated or zeroed member records once a dataset grew past its first page or exported CSV rows.

## 1. Full directory paging and search (`PROD-3128`)

`src/routes/users/index.tsx` previously requested `.limit(50)` ordered only by `created_at DESC` and ran search and status/tier filters in memory over those 50 rows, hiding older profiles from support searches and preventing navigation past row 50.

- **Deterministic batch paging:** `profiles` are paged in zero-based `.range(from, to)` batches ordered by `created_at DESC, id DESC` so rows with identical timestamps never shift or duplicate across range boundaries. `subscriptions` are paged with deterministic `id DESC` ordering so effective-tier resolution (`effectiveTier`) remains complete past PostgREST row caps.
- **Filter before table pagination:** Search (matching email, full name, first/last name, department, or location) and filters run across the full loaded directory before `UserTable` slices rows into 20-row pages (`TablePagination`). Changing outer search or filter criteria resets `UserTable` to page 1 so results are never stranded on a higher page index, while datasets of 20 or fewer profiles keep their identical single-page layout.

## 2. Member detail lifetime totals (`PROD-3129`)

`src/routes/users/$id.tsx` keeps recent-activity lists bounded (`50` `user_progress` rows and `20` `questions` rows) so initial rendering and timeline construction stay lightweight, while computing lifetime summary metrics across all of the member's records:

- When a member's recent `user_progress` slice is below 50 rows (or `questions` below 20 rows), the slice already holds every row and totals are derived directly without extra requests.
- When a slice hits its cap, lightweight projection batches (`id, completed, progress_percentage` on `user_progress`; `id, status` on `questions`) are paged with deterministic `id` ordering and `.range(from, to)` until exhausted.
- Overview and Progress summary cards (`Videos Watched`, `completed`, `Average Progress`, `Questions Asked`, and `answered`) read these lifetime aggregates rather than the truncated recent-list arrays; if an aggregate page fails, recent activity lists remain visible while the affected lifetime figures display `Unavailable` instead of truncated counts.

## 3. Real `user_progress` percentages in User CSV export (`PROD-3130`)

`handleBulkExport` in `src/routes/users/index.tsx` (invoked by `Export All`, `Export Data`, and `UserTable`'s selection `Export` action) loads per-member `user_progress` aggregates before writing CSV rows:

- Exported user IDs are queried in 100-ID `.in('user_id', chunk)` chunks and paged with `.range(from, to)` selecting `id, user_id, progress_percentage, completed`.
- Each member's `Progress` column reports mean `progress_percentage` (`0.0%`–`100.0%`) across watched videos (`0.0%` when confirmed empty), and `Completion Rate` reports `(completed / watched) * 100` (`0.0%`–`100.0%`).
- If any `user_progress` query fails, the export surfaces an error toast and writes `"unavailable"` in both progress columns rather than silently reporting `0.0%`.

## Verification

Run `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build && bun scripts/check-users-admin.mjs` to exercise `/users` (101 profiles, oldest-member email/name search, clear, and pagination past 50), `/users/$id` (51 completed videos and 21 answered questions across page boundaries), and User CSV export (`100.0%` / `100.0%` plus `"unavailable"` on progress read failure) in headless Chromium against a loopback Worker and stand-in Supabase server.

## Sources

Read 2026-12-15:

- Supabase JavaScript client: [`select()`](https://supabase.com/docs/reference/javascript/select), [`order()`](https://supabase.com/docs/reference/javascript/order), [`range()`](https://supabase.com/docs/reference/javascript/range), and [`in()`](https://supabase.com/docs/reference/javascript/in).
- PostgREST v12 reference: [Pagination and Count](https://docs.postgrest.org/en/v12/references/api/pagination_count.html) and [Tables and Views — Ordering](https://docs.postgrest.org/en/v12/references/api/tables_views.html).
