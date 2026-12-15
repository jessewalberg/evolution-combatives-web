**For Jesse:** Filtering the video library by instructor now works across both legacy direct assignments and multi-instructor links, including alongside search.
**You:** Nothing right now.
**By:** No release date. This change stops at a draft PR.

## Instructor filter on `/api/content/videos` (`PROD-3165`)

Production Supabase stores instructor-to-video links in two places:

- `public.videos.instructor_id` (`supabase/migrations/20251018162727_remote_schema.sql`), written by `contentMutations.createVideo`.
- `public.video_instructors` (`supabase/migrations/20260808000002_add_video_instructors_parity.sql`), the many-to-many join table (`video_id`, `instructor_id`, `is_primary`).

`GET /api/content/videos` (`src/server/content/videos.ts`) already enforces auth (401/403) and strict UUID validation (400 `Invalid video filter ID`) on `instructorId` before any data query. It now forwards `instructorId` in `ContentFilters` to `contentQueries.fetchVideos` (`src/services/content.ts`). Because `instructorId` is part of `filters`, `filtered` evaluates `true` and the route attaches the unfiltered `summary` counts (`total`, `published`, `processing`, `error`).

## Query composition and PostgREST `.or()` behavior

`contentQueries.fetchVideos` validates `filters.instructorId` against the strict 8-4-4-4-12 UUID regex (returning an empty page for direct callers passing a malformed value) and queries `public.video_instructors` for matching `video_id` rows, filtering and deduplicating returned IDs to valid UUIDs.

- When `video_instructors` returns one or more linked video IDs, `fetchVideos` applies `.or('instructor_id.eq.<uuid>,id.in.(<ids>)')`.
- When `video_instructors` returns no rows, `fetchVideos` applies `.eq('instructor_id', instructorId)` so legacy direct assignments still match without an empty `in.()` list.

Per the [Supabase JS `.or()` reference](https://supabase.com/docs/reference/javascript/or) and [PostgREST Horizontal Filtering — Logical Operators](https://docs.postgrest.org/en/v12/references/api/tables_views.html#logical-operators) documentation, top-level query parameters in PostgREST are evaluated with logical `AND`. Verified directly in installed `@supabase/postgrest-js` (`2.120.0`, `PostgrestFilterBuilder.prototype.or`), calling `.or()` invokes `this.url.searchParams.append(key, '(' + filters + ')')` rather than `.set()`. Combining `search` (`.or(title.ilike...,description.ilike...)`) with `instructorId` (`.or(instructor_id.eq...,id.in.(...))`) therefore emits two distinct `or=(...)` query parameters that PostgREST evaluates as `(search match) AND (instructor match)` without clobbering either clause.

## Local proof

Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build` and run `bun scripts/check-video-stats-uuid.mjs`. The check exercises the built Worker against a local stand-in Supabase REST server for auth/400 rejection, direct and join-table instructor filtering, unfiltered `summary` totals, and combined `instructorId` + `search` requests asserting both `or=(...)` query parameters on the outbound PostgREST URL.
