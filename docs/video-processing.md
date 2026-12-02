# Video processing: the hourly fill (2026-12-02)

Published videos need a length and a still before the phone app shows them properly. Both are filled from Cloudflare
Stream by **Sync Status** (`/dashboard/content/videos`, `POST /api/video-processing/sync-all`, behind
`content.write`) and, from this change, by a **Cron Trigger on the production Worker once an hour, at minute 17**.
Both run the same code (`syncVideos` in `src/server/video-processing/sync-all.ts`), with the same budgets and caps;
the hourly run skips only the status check (below). Sync Status stays for an at-once run and answers as before.

## What the hourly run fills

- **Stills:** published, ready rows with a valid Stream id and an empty `thumbnail_url` get their still, stored in
  Supabase Storage (README, Video thumbnails). At most 25 a run (`STILLS_PER_PRESS`), 5 at a time
  (`THUMBNAIL_CONCURRENCY`), inside 10 s (`THUMBNAIL_BUDGET_MS`).
- **Lengths:** ready rows with a Stream id whose `duration_seconds` is null or 0 get Stream's length. At most 20 rows a
  run, in id order from the first, inside 20 s (`FILL_BUDGET_MS`), each lookup at most 8 s.
- **Stream API calls:** at most 25 × 2 for stills plus 20 lookups, about 70 an hour, on the token that also signs
  playback. Cloudflare allows 1,200 per 5 minutes per user and blocks every call for 5 minutes after that
  ([API limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/), read 2026-11-29).

## What it never touches

- **A value a row already has.** Each write is conditional: a length is written only where `duration_seconds` is
  still null or 0, a still only where `thumbnail_url` is still null or empty, so a value set meanwhile (by the Stream
  webhook or a press) is kept.
- **Statuses.** The hourly run does not do the press's processing→ready check. Publishing needs an admin anyway, at the
  moment a video leaves processing, so an hourly check would save no one a step, and that check has no budget: one
  Stream lookup per processing row, with no deadline and no per-call timeout, every hour, for uploads that never
  finished as well. The Stream webhook, single-video sync and Sync Status keep doing it.
- **Publishing, ordering, titles** and everything else on the row.
- **Staging and preview.** Only the production block of `wrangler.jsonc` has the schedule; staging and preview set
  `"triggers": { "crons": [] }`, because Wrangler carries `triggers` into an `env` block when the block leaves it out
  (an inheritable key in [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/),
  read 2026-12-02), and their Stream account ids are placeholders.
- **HTTP.** No route starts the hourly fill; Sync Status stays the only HTTP way, behind its `content.write` check.

## Limits

- One run starts at the first row in id order. A row Stream cannot answer for (no length yet, a deleted video) keeps
  its place each hour. If more than 20 ready rows lack a length and Stream knows none of the first 20, later rows wait
  for Sync Status, which walks on with its cursor.
- A run that fails part way writes nothing for the rows it did not finish; the next run (or a press) retries them.
- A schedule change takes up to 15 minutes to reach Cloudflare's network, and runs can be missed meanwhile
  ([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), read 2026-12-02). Cron
  Triggers run on UTC. A scheduled invocation may use up to 15 minutes of wall time
  ([Limits](https://developers.cloudflare.com/workers/platform/limits/), read 2026-12-02); the budgets above end a run
  in about 30 s.

## How to see it ran

- **Trigger Events:** Workers & Pages, `evolution-combatives-admin`, Settings, Trigger Events, View events: the 100
  most recent runs and their outcome.
- **Request records:** each run writes one record with the route word `scheduled_fill`, method `OTHER`, status 200,
  or 500 with error tag `ServerError` when any row failed (`UnhandledError` when the run threw), to the console and to
  Analytics Engine (`evolution_combatives_requests`, index `scheduled_fill`). Never a row id, title, URL or error text.
- **Workers Issues:** a failed run logs one error-level line, the sanitized `Error` led by `scheduled_fill ServerError`
  (README, Errors and request records). Lines from inside the run print at warn level and carry no row id or title.

## How to turn it off

Set the production block's `"triggers": { "crons": [] }` in `wrangler.jsonc` and merge: an empty list removes every
Cron Trigger, while deleting or commenting out the key leaves the deployed one in place
([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), read 2026-12-02). Removing
it in the dashboard works at once, but the next deploy puts it back.

## How the Worker runs it

TanStack Start's `createServerEntry` returns only `{ fetch }` (`@tanstack/start-server-core` 1.169.45,
`createServerEntry` in `dist/esm/internal-request-response.js`, read 2026-12-02), so `src/server.ts` exports
`scheduled` beside it. The runtime waits for the promise `scheduled()` returns, up to 15 minutes
([Scheduled handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/), read 2026-12-02).

**The deploy key.** `wrangler deploy` sends the schedule with `PUT /accounts/{account}/workers/scripts/{name}/schedules`
only when the config has `triggers.crons` (Wrangler 4.167.0, `triggersDeploy`); until now it had none, and the
production log shows only custom domains under "Deployed evolution-combatives-admin triggers" (deploy run
46928840349, 2026-12-02). That endpoint accepts `Workers Scripts Write`, `Workers Admin`, `Workers Editor`,
`Individual Workers Admin` or `Individual Workers Editor`
([Update Cron Triggers](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/schedules/methods/update/),
read 2026-12-02), and the production deploy token holds account Workers Editor. If the call fails anyway, Wrangler
fails the deploy after the script upload ("Trigger configuration ... was only partially updated"): the new code is
live and the schedule is not.

## Proof

`bun run check:records` (section 6) runs the built Worker's scheduled handler in Miniflare against stand-ins for
Supabase and Stream answered inside the check, with every other host refused, and checks the config: one hourly
schedule at a fixed minute in production, an explicit empty list in staging and preview. With more rows missing a value
than one run may fill, and one row's length lookup and another's still failing, each run must fill only empty values
within the caps, never write a row that has its value, a processing row or an unpublished row's still, leave one record
and (when a row failed) one error-level line, and name no row id, Stream id or title in any line. It also checks that
only the scheduled handler and Sync Status (after its `content.write` check) call `syncVideos`, and that Sync Status
refuses a caller without a session and answers a signed-in admin with the same fields.
`CHECK_PRESS_OUT=<file>` writes Sync Status's answer on the seeded rows, for a paired run against an older build.
