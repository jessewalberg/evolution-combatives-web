# Video processing: the hourly fill (2026-12-02)

Published videos need a length and a still before the phone app shows them properly. Both are filled from Cloudflare
Stream by **Sync Status** (`/dashboard/content/videos`, `POST /api/video-processing/sync-all`, behind
`content.write`) and by a **Cron Trigger on the production Worker once an hour, at minute 17**. Both run
`syncVideos` (`src/server/video-processing/sync-all.ts`) with the same budgets and caps; the hourly run skips only the
status check. Sync Status stays for an at-once run.

## What the hourly run fills

- **Stills:** published, ready rows with a valid Stream id and an empty `thumbnail_url` get their still, stored in
  Supabase Storage (README, Video thumbnails). At most 25 a run, 5 at a time, inside 10 s (`THUMBNAIL_BUDGET_MS`).
- **Lengths:** ready rows with a Stream id whose `duration_seconds` is null or 0 get Stream's length. At most 20 rows a
  run, in id order from the first, inside 20 s (`FILL_BUDGET_MS`), each lookup at most 8 s.
- **Stream API calls:** at most 25 × 2 for stills plus 20 lookups, about 70 an hour, on the token that also signs
  playback (Cloudflare allows 1,200 per 5 minutes, [API limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/)).

## What it never touches

- **A value a row already has.** Each write is conditional on the column still being null, 0 or empty.
  **Each conditional write returns the column it tests** (`select('id, duration_seconds')`,
  `select('id, thumbnail_url')`): production's PostgREST answers an update that has an `or=` filter but returns only
  `id` with 42703 "column videos.duration_seconds does not exist" (read 2026-12-03 with the public key on a row id that
  does not exist; the same filter with `select=id, duration_seconds` answers 200). Every hourly run from 2026-12-03
  12:17Z failed this way until the fix. The stand-in in `check:records` does not model it.
- **Stills need no signing key.** Each still's token comes from Stream's `/token` endpoint (docs/GO-LIVE.md section 4).
  Until 2026-12-12 a check refused every still because production has no `CLOUDFLARE_STREAM_SIGNING_KEY_ID` or
  `CLOUDFLARE_STREAM_SIGNING_KEY`; each failed still counts as an error without a log line, so the hourly record stayed 500.
- **Statuses.** No processing→ready check: publishing needs an admin anyway when a video leaves processing, and that
  check has no budget (one Stream lookup per processing row, no deadline, every hour). The Stream webhook,
  single-video sync and Sync Status keep doing it.
- **Publishing, ordering, titles** and everything else on the row.
- **Staging and preview.** They set `"triggers": { "crons": [] }`: `triggers` is inheritable into `env` blocks
  ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), read 2026-12-02), and
  their Stream account ids are placeholders.
- **HTTP.** No route starts the hourly fill; Sync Status stays the only HTTP way, behind its `content.write` check.

## Limits and stalls

- **A run ends within about 30 s whatever Storage or Stream does.** Each still (signing, settings, token, image,
  upload, row update) is raced against the still phase's 10 s deadline, so a stalled call is abandoned and its row stays
  empty; the length phase then runs with its own 20 s, each lookup cut at 8 s. The bucket is created only when an upload
  fails, so a normal run makes no bucket call.
- A cut-short or failed row writes nothing; the next run (or a press) retries it.
- One run starts at the first row in id order. If more than 20 ready rows lack a length and Stream knows none of the
  first 20, later rows wait for Sync Status, which walks on with its cursor.
- Schedules run on UTC; a change takes up to 15 minutes to reach Cloudflare, and runs can be missed meanwhile
  ([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), read 2026-12-02).

## How to see it ran

- **Trigger Events:** Workers & Pages, `evolution-combatives-admin`, Settings, Trigger Events: the last 100 runs.
- **Request records:** one record a run, route word `scheduled_fill`, method `OTHER`, in the console and Analytics
  Engine (`evolution_combatives_requests`, index `scheduled_fill`). Status 200, or **500 `ServerError` when any row
  failed or either phase was cut short by its budget** (a stalled vendor), so a stall shows in Issues rather than as a
  quiet success; `UnhandledError` when the run threw. Never a row id, title, URL or error text.
- **Workers Issues:** a failed run logs one error-level line, the sanitized `Error` led by `scheduled_fill ServerError`.
  Lines from inside the run print at warn level. In Sync Status's answer, a still phase cut short adds one error.

## How to turn it off

Set the production block's `"triggers": { "crons": [] }` and merge; deleting the key leaves the deployed schedule in
place (Cron Triggers, above). Removing it in the dashboard works until the next deploy puts it back.

## How the Worker runs it

`createServerEntry` returns only `{ fetch }` (`@tanstack/start-server-core` 1.169.45, read 2026-12-02), so
`src/server.ts` exports `scheduled` beside it; the runtime awaits its promise
([Scheduled handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)).
**The deploy key:** with `triggers.crons` set, `wrangler deploy` (4.167.0) also sends
`PUT /accounts/{account}/workers/scripts/{name}/schedules`, which accepts account Workers Editor
([Update Cron Triggers](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/schedules/methods/update/),
read 2026-12-02). If it is refused, the deploy fails after the script upload: new code live, no schedule.

## Proof

`bun run check:records` section 6 runs the built Worker's scheduled handler in Miniflare against in-process stand-ins
for Supabase and Stream (every other host refused): the schedule config, caps, conditional writes, failing rows, one
record per run, no row id or title in any line, and slow vendors (a stalled bucket check, upload, Stream signing call
and length lookup; each run ends within 12 s with the other phase complete and a 500 record). It also checks that only
the scheduled handler and Sync Status (after `content.write`) call `syncVideos`. `CHECK_PRESS_OUT=<file>` writes Sync
Status's answer for a paired run against an older build.
