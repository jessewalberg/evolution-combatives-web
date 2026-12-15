**For Jesse:** Filtering the video library by instructor now works across both legacy direct assignments and multi-instructor links in one database query, regardless of library size.
**You:** Nothing right now.
**By:** No release date. This change stops at a draft PR.

## Instructor filter on `/api/content/videos` (`PROD-3165`)

Production Supabase stores instructor-to-video links in two places:

- `public.videos.instructor_id` (`supabase/migrations/20251018162727_remote_schema.sql`), written by `contentMutations.createVideo`.
- `public.video_instructors` (`supabase/migrations/20260808000002_add_video_instructors_parity.sql`), the many-to-many join table (`video_id`, `instructor_id`, `is_primary`, foreign key `video_instructors_video_id_fkey` -> `public.videos(id)`).

`GET /api/content/videos` (`src/server/content/videos.ts`) enforces auth (401/403) and strict UUID validation (400 `Invalid video filter ID`) on `instructorId` before any data query, and forwards `instructorId` in `ContentFilters` to `contentQueries.fetchVideos` (`src/services/content.ts`). Because `instructorId` is part of `filters`, `filtered` evaluates `true` and the route attaches the unfiltered `summary` counts (`total`, `published`, `processing`, `error`).

## Single-query database relationship filter and PostgREST `.or()` composition

`contentQueries.fetchVideos` validates `filters.instructorId` against the strict 8-4-4-4-12 UUID regex (returning an empty page for direct callers passing a malformed value) and performs the combined direct + join-table filter inside a single PostgREST `videos` query instead of fetching join rows client-side or embedding UUID lists in the URL:

1. When `filters.instructorId` is set, the `videos` `select` clause appends the empty existence-only embed `video_instructors!video_instructors_video_id_fkey()`, which joins `public.video_instructors` for filtering while emitting zero extra fields in the returned JSON rows ([PostgREST Resource Embedding — Empty Embeds and OR Filtering across Embedded Resources](https://docs.postgrest.org/en/v12/references/api/resource_embedding.html)).
2. The query chains `.eq('video_instructors.instructor_id', filters.instructorId)` and `.or(\`instructor_id.eq.${filters.instructorId},video_instructors.not.is.null\`)`, matching any video whose direct `videos.instructor_id` equals the UUID or that has at least one matching `video_instructors` row, with `O(1)` URL length and database-side `count: 'exact'` and `.range(from, to)` pagination unaffected by `db-max-rows` caps or large instructor catalogs.
3. Per the [Supabase JS `.or()` reference](https://supabase.com/docs/reference/javascript/or) and [PostgREST Logical Operators](https://docs.postgrest.org/en/v12/references/api/tables_views.html#logical-operators) documentation, top-level query parameters in PostgREST are evaluated with logical `AND`. Verified directly in `@supabase/postgrest-js@2.120.0`, `.or()` appends a distinct `or=(...)` query parameter via `URLSearchParams.prototype.append`, so combining `search` with `instructorId` evaluates `(search match) AND (instructor match)` without clobbering either clause.

## Local proof

Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build` and run `bun scripts/check-video-stats-uuid.mjs`. The check verifies auth/400 ordering, direct and join-table matching, unfiltered `summary` totals, combined `instructorId` + `search`, and a 500-linked-video catalog under a 100-row PostgREST page cap with bounded outbound URL length.
