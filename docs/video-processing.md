# Video processing: the hourly fill (2026-12-02)

Published videos need a length and a still before the phone app shows them properly. Both are filled from Cloudflare
Stream by **Sync Status** (`/dashboard/content/videos`, `POST /api/video-processing/sync-all`, behind
`content.write`) and by a **Cron Trigger on the production Worker once an hour, at minute 17**. Both run
`syncVideos` (`src/server/video-processing/sync-all.ts`) with the same still and length budgets; Sync Status checks
the status of every processing row, the hourly run a budgeted few (below). Sync Status stays for an at-once run.

## How a finished upload becomes ready (2026-12-12)

**No Stream webhook is registered.** Stream's webhook setting for the account answers Not Found, and production's
Worker has no `CLOUDFLARE_STREAM_WEBHOOK_SECRET`, so `/api/webhooks/cloudflare` answers 503 to any post (it fails
closed) and no notification ever arrives (both read 2026-12-12). The handler (`src/server/webhooks/cloudflare.ts`)
stays for the day one is registered. Today a row leaves `processing` only through these:

- **The preview page** (`/dashboard/content/videos/<id>/preview`), where the upload page sends the admin after each
  upload. While the row is uploading or processing and the page stays open, it calls single-video sync
  (`POST /api/video-processing/sync-single`) 10 s after it opens and every 30 s after
  (`src/routes/dashboard/content/videos/$id.preview.tsx`). The first call that finds Stream ready marks the row ready
  and makes its still.
- **Sync Status** on the videos page: every processing row, one Stream lookup each, no budget.
- **The hourly run:** at most 10 processing rows a run, newest first (What the hourly run fills, below).
- **By hand:** the videos list's "Mark ready" sets `ready` without asking Stream and makes no still.

Nothing else moves it. The upload page's own poller (`src/services/video-processing-service.ts`) runs only where
`window` is undefined, so never in the browser, and it is the only caller of `update-status`. The edit page reads the
status but never asks Stream, and it publishes whatever the status. The processing page reads statuses; its Retry
and Cancel buttons only write them.

**So the normal flow (upload, then publish) can leave a finished upload `processing`:** an admin who leaves the
preview page before Stream finishes, which takes minutes for a long video, and publishes from the edit page has a
published row that stays `processing`. Until 2026-12-12 nothing moved it until someone pressed Sync Status or
reopened its preview page, and the still and length fills skip it because they read ready rows only. The hourly
run's status check closes that gap within the hour.

**Instant statuses need the webhook:** register `https://evolutioncombatives.com/api/webhooks/cloudflare` with
Stream (`PUT /accounts/{account_id}/stream/webhook` with `notificationUrl`; one webhook per account; it sends every
ready and error event), store the `secret` that answer carries, and put it on the production Worker as
`CLOUDFLARE_STREAM_WEBHOOK_SECRET` ([Use webhooks](https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/),
modified 2026-12-10, read 2026-12-12; docs/GO-LIVE.md section 9). That is a production change of its own, not made
here.

## What the hourly run fills

- **Statuses:** processing rows with a valid Stream id, newest first, at most 10 a run (`STATUSES_PER_RUN`), inside
  5 s (`STATUS_BUDGET_MS`), each lookup at most 8 s. Stream's `ready` or `error` is written where the row is still
  `processing` with the same Stream id; any other state leaves the row as it is. This phase runs first, so a row it
  marks ready gets its still (if published) and its length later in the same run; the phase itself makes no still.
  **A video Stream does not have** (HTTP 404 with error code 10003, "not found") is written `error` the same guarded
  way, counted as an update, not a failure, and logged once. Any other lookup failure (a timeout, a 5xx, the network)
  counts as a failure, as before, a 5xx that carries 10003 included. A bare 404 without that code is a failure too: a
  wrong account or path answers 404 for every video, and must not mark them all `error`. Retry cannot bring back a
  video Stream no longer has: an admin deletes such a row from the videos list, or uploads the video again. Sync
  Status's own loop is unchanged.
- **Stills:** published, ready rows with a valid Stream id and an empty `thumbnail_url` get their still, stored in
  Supabase Storage (README, Video thumbnails). At most 25 a run, 5 at a time, inside 10 s (`THUMBNAIL_BUDGET_MS`).
- **Lengths:** ready rows with a Stream id whose `duration_seconds` is null or 0 get Stream's length. At most 20 rows a
  run less the status phase's lookups, in id order from the first, inside 20 s (`FILL_BUDGET_MS`) less the time the
  status phase took, each lookup at most 8 s.
- **Stream API calls:** at most 25 × 2 for stills plus 20 lookups shared by statuses and lengths, about 70 an hour, on
  the token that also signs playback (Cloudflare allows 1,200 per 5 minutes,
  [API limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/)).

## What it never touches

- **A value a row already has.** Each write is conditional on the column still being null, 0 or empty.
  **Each conditional write returns the column it tests** (`select('id, duration_seconds')`,
  `select('id, thumbnail_url')`): production's PostgREST answers an update that has an `or=` filter but returns only
  `id` with 42703 "column videos.duration_seconds does not exist" (read 2026-12-03 with the public key on a row id that
  does not exist; the same filter with `select=id, duration_seconds` answers 200). Every hourly run from 2026-12-03
  12:17Z failed this way until the fix. The stand-in in `check:records` does not model it.
- **Stills need no signing key.** Each still's token comes from Stream's `/token` endpoint (docs/GO-LIVE.md section 4).
  Until 2026-12-12 a check refused every still because production has no `CLOUDFLARE_STREAM_SIGNING_KEY_ID` or
  `CLOUDFLARE_STREAM_SIGNING_KEY`; each failed still counted as an error without a log line, so the hourly record
  stayed 500 and nobody could say which step failed. Each failed still now logs its reason (How to see it ran).
- **A status other than processing.** The status check reads only `processing` rows and never moves a row back.
- **Publishing, ordering, titles** and everything else on the row.
- **Staging and preview.** They set `"triggers": { "crons": [] }`: `triggers` is inheritable into `env` blocks
  ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), read 2026-12-02), and
  their Stream account ids are placeholders.
- **HTTP.** No route starts the hourly fill; Sync Status stays the only HTTP way, behind its `content.write` check.

## Limits and stalls

- **A run ends within about 30 s whatever Storage or Stream does.** The status phase stops at 5 s, each lookup and
  write carrying its deadline. Each still (signing, settings, token, image, upload, row update) is raced against the
  still phase's 10 s deadline, so a stalled call is abandoned and its row stays empty; the length phase then runs with
  its own 20 s less the status phase's time, each lookup cut at 8 s. The bucket is created only when an upload fails,
  so a normal run makes no bucket call.
- A processing row whose Stream video is gone turns `error` in its first run (Statuses, above), so it does not keep the
  record at 500. More than 10 processing rows wait for later runs, newest first, or for Sync Status.
- A cut-short or failed row writes nothing; the next run (or a press) retries it.
- One run starts at the first row in id order. If more than 20 ready rows lack a length and Stream knows none of the
  first 20, later rows wait for Sync Status, which walks on with its cursor.
- Schedules run on UTC; a change takes up to 15 minutes to reach Cloudflare, and runs can be missed meanwhile
  ([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), read 2026-12-02).

## How to see it ran

- **Trigger Events:** Workers & Pages, `evolution-combatives-admin`, Settings, Trigger Events: the last 100 runs.
- **Request records:** one record a run, route word `scheduled_fill`, method `OTHER`, in the console and Analytics
  Engine (`evolution_combatives_requests`, index `scheduled_fill`). Status 200, or **500 `ServerError` when any row
  failed or any phase was cut short by its budget** (a stalled vendor), so a stall shows in Issues rather than as a
  quiet success; `UnhandledError` when the run threw. Never a row id, title, URL or error text.
- **Workers Issues:** a failed run logs one error-level line, the sanitized `Error` led by `scheduled_fill ServerError`.
  Lines from inside the run print at warn level. In Sync Status's answer, a still phase cut short adds one error.
- **Why a row failed:** each failed still logs one warn line, `Still not made for video <row id> <reason>`. The reason
  is the fixed text the failing step threw in `src/lib/video-thumbnail.ts` (`Stream still could not be fetched`,
  `Stream still has the wrong size`, `Still could not be stored`, `Thumbnail bucket could not be created`,
  `thumbnail_url could not be saved`), or `Still could not be made` for anything else; never Stream's or Storage's own
  text, a token or a URL. A still phase cut short by its budget says so once, `Video stills cut short by their
  budget`; a still query that fails logs `Failed to fill video stills` with the error's class only. A status lookup or
  write that fails logs `Status not checked for video <row id>`, a video Stream does not have logs `Status set to error
  for video <row id> Stream has no such video`, and a status phase cut short logs `Video statuses cut short by their
  budget` once. Row ids are the only values in these lines.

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
record per run, no title, Stream id or vendor text in any line and a row id only in the fixed lines above, one warn
line with its reason for each failed still, a finished upload that was published while processing becoming ready with
its still and length in one run, the status check's 10-row cap, a video Stream does not have (404, code 10003)
turning `error` in a 200 run while a 503, with or without code 10003, stays a failure, and slow vendors (a stalled bucket check, upload,
Stream signing call, length lookup and status lookups; each run ends within 12 s with the other phases complete and a
500 record). It also checks that only
the scheduled handler and Sync Status (after `content.write`) call `syncVideos`. `CHECK_PRESS_OUT=<file>` writes Sync
Status's answer for a paired run against an older build.
