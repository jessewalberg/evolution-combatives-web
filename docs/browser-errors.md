# Browser errors (Sentry, browser only, 2026-12-01)

An error thrown in a browser on one of the app's pages reaches the Sentry project `evolution-combatives-web`
(organization `sevro`) as its class, the route pattern of the page, the release and the stage, and, from the content
admin's pages, a message of fixed text and the built file, line and column. Never a member's name or email, anything
typed, an id, a query, a fragment, a cookie, a header, a user or an IP address. Ported from along-195
[#81](https://github.com/theroomofrequirement/along-195/pull/81) at head `539ab8e` (its `stack/docs/browser-errors.md`,
after both of its reviews' privacy findings were fixed), itself from PTAK #77 and jessewalberg.com #137. Adapted to
this app: its own route patterns, the pages that show or take a member's data, the signed-in admin, and no source-map
upload yet. The plan is life-slack `docs/plans/2026-11-30-errors-reach-owner.md`, item 3 and "Order" step 4.

Server errors are not here: they go to Workers Issues (README, "Errors and request records"), and so do the phone
app's API routes (`/api/*`), which run on the server. What a visitor sees when something fails is
[visitor-errors.md](visitor-errors.md). PostHog is [analytics.md](analytics.md) and is unchanged: it still sends its
own fixed `$exception` from the three public pages.

## Every page, the signed-in admin included

[Decided 2026-12-01, the Projects and income thread] Errors are reported from every page of the app, the signed-in
admin included. Every field that leaves is fixed-shape, so nothing personal can leave any page: no user, no message
text, no function names, and a page's address only as its route pattern (`/users/:id`, never an id).

- **Pages where a member's data is typed or shown send only the error's class and the route pattern:** no message,
  not even fixed text, no stack frame and no mechanism. These are sign-in, sign-up, forgot-password and reset-password
  (an email, a name, a password typed; a reset link's tokens in the address), `/auth/confirm` (a confirmation token in
  the address), `/subscription-success` (a member's page after checkout, with Stripe's session id), the dashboard
  (recent sign-ups by email), analytics, users and a user's page, and Q&A and a question's page.
- **The content admin's pages send the whole fixed event** (below): the videos list, upload, a video's edit and
  preview pages, categories, disciplines and processing.
- **Everything else sends nothing:** `/api/*`, `/ingest`, `/errors`, a missing page, `/` (it only redirects) and any
  path that is not a page of the app.

| Page | Leaves as | What else |
| --- | --- | --- |
| `/login`, `/sign-up`, `/forgot-password`, `/reset-password`, `/auth/confirm`, `/subscription-success` | itself | class only |
| `/dashboard`, `/analytics`, `/users`, `/qa` | itself | class only |
| `/users/<id>`, `/qa/<id>` | `/users/:id`, `/qa/:id` | class only |
| `/dashboard/content/videos`, `/dashboard/content/videos/upload`, `/dashboard/content/categories`, `/dashboard/content/disciplines`, `/dashboard/content/processing` | itself | fixed message, frames |
| `/dashboard/content/videos/<id>/edit`, `/dashboard/content/videos/<id>/preview` | `/dashboard/content/videos/:id/edit`, `…/:id/preview` | fixed message, frames |
| a built file | one of this build's own client files (`/assets/<name>-<8-character hash>.js`), else `/:other` | |

Any other path on this site is `/:other`, another site is `:external`, and no query or fragment leaves: not
`redirectTo`, a reset link's `access_token`, `session_id`, nor a search.

## How the DSN reaches the Worker

- **Production only, from one variable, at the deploy step.** `.github/workflows/deploy.yml`'s "Deploy to Cloudflare
  Workers" step runs `wrangler deploy --var "SENTRY_DSN:${{ vars.SENTRY_DSN }}"`: the GitHub `production`
  environment's variable becomes a plain Worker variable of that deploy, and no other step or workflow names it.
  `src/server/sentry-dsn.ts` reads it at request time (`process.env.SENTRY_DSN`). Wrangler 4.160.0 splits each
  `--var` at its first colon and joins the rest (`collectPlainTextVars`), so the DSN's own colons are kept and an
  unset variable gives `SENTRY_DSN:`, an empty string: browser errors are off, and the deploy still succeeds.
  `wrangler-action`'s own `vars:` input is not used because it throws when a variable is empty ("Value for var … not
  found in environment.", `src/wranglerAction.ts`, `getEnvVar`, read 2026-12-01), which would stop every release
  until the variable is set. A DSN is public by design, but it is configuration: it is never written in this
  repository or in `wrangler.jsonc`. The projects thread sets the variable; its value is in 1Password, "Sentry DSN -
  evolutioncombatives.com".
- **Before this change nothing passed it.** On `origin/main` at `20c96e5` (#60) no file named `SENTRY_DSN`, and
  `git grep -i sentry` found only `docs/GO-LIVE.md` (its "PostHog & Sentry Configuration" heading and "Sentry (if
  used)" lines) and `docs/visitor-errors.md` (the phone app's own Sentry, which is not this). No code loaded Sentry.
- **The release turns it on.** The merge that adds these lines is the release. Setting the variable alone turns
  nothing on until a production deploy passes it; removing it turns errors off at the next deploy.
- **Other stages get none.** The preview workflow (`wrangler versions upload`), `deploy:staging` and every local build
  and check name no DSN. A stage reports only when the shell that deploys it sets it for that run (below, "Is it
  on?"), and its events then say its own `environment`. `check:sentry` binds a stand-in on the loopback
  (`http://<key>@127.0.0.1:<port>/<id>`), accepted only while `APP_ENV` is `local`.
- **Accepted shapes.** `https://<16-64 hex>@o<digits>.ingest[.us|.de].sentry.io/<digits>`, Sentry's ingest host; any
  other value is treated as unset. The root route's loader gives the page the DSN, the stage and the release, nothing
  else.

## One path: the tunnel `/errors`

The browser never contacts Sentry's host. The SDK sends to this site's `/errors` instead, with Sentry's documented
`tunnel` option: "Where the browser SDK sends captured events instead of the Sentry ingest URL. Use it to work around
ad blockers or to control which events reach Sentry" ([options, `tunnel`](https://docs.sentry.io/platforms/javascript/configuration/options/),
as quoted in along-195 #81, read there 2026-12-01). The page's Content Security Policy (`src/start.ts`) is unchanged,
the same string with or without a DSN.

PostHog already goes the same way, through `/ingest` ([analytics.md](analytics.md)). The two share one rule: the
browser talks to this site only, and the Worker forwards a rebuilt body and none of the visitor's headers. Both are
public paths in `src/start.ts` (`'/ingest*'`, `'/errors'`), so the session guard never answers them with a redirect.
They do not touch each other: `/ingest` answers only paths under `/ingest`, `/errors` only `/errors`, and the page's
PostHog transport gate (`src/lib/analytics.ts`) holds only requests under `/ingest` and passes `/errors` untouched.
One difference is on purpose: `/ingest` forwards nothing from a request with a Supabase session cookie, because
PostHog is silent on signed-in pages; `/errors` takes errors from signed-in pages too (above), and never forwards the
cookie.

Sentry states what such an endpoint must do: "Forward the request body to Sentry, without cookies or auth headers.
Accept only envelopes for your own DSNs, so it can't be used as an open proxy. Send the envelope only to the host of
that DSN" ([Tunneling](https://docs.sentry.io/platforms/javascript/configuration/tunneling/), as quoted in along-195
#81). An envelope is self-authenticated by its `dsn` header, and the endpoint is `POST /api/<project_id>/envelope/`
([Envelopes](https://develop.sentry.dev/sdk/foundations/envelopes/), same). `src/server/browser-errors.ts`, served by
`src/routes/errors.ts`:

- receives no cookie from the app's own pages: the SDK posts with `credentials: "omit"`
  (`transportOptions.fetchOptions`), so the browser does not attach the Supabase session; a request that carries one
  anyway (a forged one) has it dropped with every other header;
- answers `POST /errors` and nothing else (another method 405); a stage without a valid DSN answers 404, and its
  pages load no Sentry code;
- reads at most 64 KB, uncompressed (a `Content-Encoding` is 415, more is 413);
- forwards only when the envelope's `dsn` header is the stage's own DSN, key, host and project alike (else 400);
- **sends only to the bound DSN's host**, `https://<host>/api/<project>/envelope/`: the address is built from the
  Worker's variable, never from the body, so no envelope can make it call another host;
- keeps only `event` items and rebuilds each event with the same function the browser ran (below); an event that asks
  Sentry to infer an address (`sdk.settings.infer_ip` other than `"never"`) or comes from a page that sends nothing is
  dropped. The envelope header it sends is `event_id`, `sent_at`, the stage's DSN and the SDK's name and version, with
  `Content-Type: application/x-sentry-envelope` and no other header;
- answers 200 when Sentry took it or nothing was left to send, Sentry's own 429 with its rate-limit headers, and 502
  when Sentry could not be reached.

Request records name it `errors` (`src/server/observability.ts`). It has no abuse limit of its own: each request
makes at most one call, to Sentry, whose own quotas apply.

## What is sent, and what never is

- **Errors only.** `@sentry/browser` 11.17.0, loaded lazily after hydration on the first page that sends, in its own
  chunk (`/assets/sentry-*.js`); the Worker's bundle does not carry it. Global handlers, browser API errors, linked
  errors and dedupe; no replay, tracing, profiling, feedback, logs, sessions, client reports or breadcrumbs.
- **Uncaught errors, and what a route's boundary catches.** The global handlers see uncaught errors and rejections. An
  error a route's error boundary catches in the browser (a component that throws while drawing, a route chunk that did
  not load) never reaches them, so the router's `defaultOnCatch` reports it (`src/router.tsx`). The fixed
  `Error("Something went wrong")` that a failed server function or loader becomes in the browser
  ([visitor-errors.md](visitor-errors.md)) is not reported: the server reports its own failures to Workers Issues. It is
  told apart by being the one the serialization adapter made (`isServerFailure` in `src/lib/visitor-error.ts`), never
  by reading its text.
- **Every collection category off.** SDK v11 removed `sendDefaultPii`: "`sendDefaultPii` is replaced by
  `dataCollection`, which controls each category of collected data separately", and "In v11, an unset
  `dataCollection` collects everything by default" ([migration guide](https://docs.sentry.io/platforms/javascript/migration/v10-to-v11/),
  as quoted in along-195 #81; the option names were read in the installed package's
  `@sentry/core/build/types/types/datacollection.d.ts` and `options.d.ts`, 2026-12-01, both unchanged from 11.12.0 to
  11.17.0). Every category is off.
  `userInfo: false` is the old `sendDefaultPii: false`; with it the SDK marks each event `sdk.settings.infer_ip:
  "never"` (`@sentry/browser` `build/npm/esm/prod/client.js`), so Sentry stores no address, and the Worker refuses any
  event without that mark. `enhanceFetchErrorMessages` is off, so the SDK never rewrites a message with a request's
  host.
- **Messages are fixed text, or the class name.** An error's message can quote anything: a member's name, an email, a
  URL, a host, a file or a property name. So no part of a message is ever copied: a message that matches one of the
  shapes below is replaced by that shape's fixed text, written in `src/lib/browser-errors.ts`, and anything else
  becomes the error's class name (`TypeError`, `Error`). The browser and the Worker run the same rule, so a forged
  envelope cannot carry a message either. The class name is one of the built-in ones (`Error`, `TypeError`,
  `RangeError`, `ReferenceError`, `SyntaxError`, `EvalError`, `URIError`, `AggregateError`, `DOMException`,
  `AbortError`, `NetworkError`, `SecurityError`, `NotAllowedError`, `QuotaExceededError`, `UnhandledRejection`), else
  `Error`. The mechanism type is one of the SDK's own fixed names, else it is left out.

  | A message that… | leaves as |
  | --- | --- |
  | starts `Cannot read properties of undefined` or `of null` | `Cannot read properties of undefined or null` |
  | starts `Cannot set properties of undefined` or `of null` | `Cannot set properties of undefined or null` |
  | ends `is not a function` | `A value is not a function` |
  | ends `is not defined` | `A variable is not defined` |
  | ends `is not iterable` | `A value is not iterable` |
  | ends `is not a constructor` | `A value is not a constructor` |
  | is Safari's `… is not an object (evaluating …)` | `A value is undefined or null` |
  | starts `Failed to fetch dynamically imported module` or `error loading dynamically imported module` (any URL after it) | `Failed to fetch dynamically imported module` |
  | is `Importing a module script failed.`, `Maximum call stack size exceeded`, `Failed to fetch`, `Load failed`, `NetworkError when attempting to fetch resource.`, `ResizeObserver loop limit exceeded`, `ResizeObserver loop completed with undelivered notifications.`, `The operation was aborted.` or `The user aborted a request.` | itself |
  | starts `Minified React error #` with one of the codes 185, 300, 301, 310, 418, 419, 421, 422, 423, 425 | `Minified React error #<that code>`, one of ten constants |
  | starts `Minified React error #` with any other number | `Minified React error` |
  | anything else, a `ChunkLoadError`'s `Loading chunk … failed` among them | the class name |

  The dynamic-import shape copies nothing after its words (PTAK #77's review found it copying the URL).
- **Nothing else from the event.** It is rebuilt from a list: id, time, platform, level, release, environment, the
  `app` tag (`ec-web`), the route pattern, the SDK's name, version and `infer_ip` mark, and each exception's class,
  message, mechanism type and handled flag, and its frames' file, line, column and in-app flag (from the class-only
  pages, the class alone). No user, breadcrumbs, contexts, extra, other tags, transaction, module, frame function name,
  source, context lines or variables. Each kept string is fixed text or checked against a list; none is copied from
  the event:
  - **No function name.** A frame's `function` is the name the code gave a function, and code can give one any text: a
    method whose computed name is `203.0.113.9` arrived in Sentry as that name until the review of along-195 #81 found
    it. With no source maps a minified name says nothing that the file, line and column do not, so no frame carries
    one, in the browser or on the Worker.
  - **A frame's file** is a route pattern, `/:other`, `:external`, or a built file. In the browser that is any path of
    Vite's form; on the Worker it must also be one of this build's own client files. `vite.config.ts` collects their
    names as the client is built, which TanStack Start does before the Worker, and gives the Worker the list
    (`virtual:client-assets`); a Worker build that finds none fails.
  - **The SDK's name and version** are `sentry.javascript.browser` and `11.17.0`, the pinned SDK's, or left out.
  - **The release and the environment** are the stage's own on the Worker (the build's commit and `APP_ENV`), whatever
    an envelope says.
  - The id is 32 hexadecimal digits and the time a number, as the SDK makes them; the level, the mechanism type, the
    class and the message come from fixed lists.

## Privacy signals

Global Privacy Control and Do Not Track turn PostHog off ([analytics.md](analytics.md)). Browser errors stay on under
either signal, as on along195.com, jessewalberg.com and PTAK: an event carries no identifier, cookie or address.
`check:sentry` reports what is sent under each signal and does not assert it away.

## In Sentry

The project removes derived location (`$user.geo.**`) and scrubs IP addresses; the projects thread set this
[U: from the build brief; not read here, as this change makes no Sentry call].

## Release and environment

Each event's `release` is the build's commit (`__COMMIT_SHA__`, in production `github.sha` through `COMMIT_SHA`) and
its `environment` the stage's `APP_ENV` (`production`, `staging`, `preview`), both given to the page by the root
route's loader and set again by the Worker.

## Source maps

Not in this change. No client map is uploaded, so an event's frames name the minified bundle's file, line and column
(`/assets/<chunk>-<hash>.js:<line>:<column>`). An upload waits on a Sentry organization token (`SENTRY_AUTH_TOKEN`) and
adds a build-time dependency this change does not need.

## Proof

No unit tests (Jesse, 2026-10-09). `bun scripts/check-sentry.mjs` (`bun run check:sentry`, with `TMPDIR` on a disk
path) copies the working tree (`SENTRY_CHECK_ROOT=<dir>` copies another checkout, to measure a base), builds it with
Supabase at `supabase.invalid`, runs the built Worker in local workerd on a free port outside 47000–47999 with a
loopback DSN, answers the Worker's calls to that DSN's host with a stand-in Sentry ingest on `127.0.0.1` that records
each request (and a decoy listener no call may reach), answers Supabase and PostHog with stand-ins at `.invalid`
hosts, refuses every other call, and drives Chromium. The signed-in pages use `check-analytics.mjs`'s stand-in
sign-in (a stand-in Supabase session cookie and a `super_admin` profile). Nothing is sent to Sentry or PostHog. It
checks:

1. **A signed-in content page.** On `/dashboard/content/videos` opened with a planted query and fragment, signed in,
   with a planted cookie, a fake user in storage and text typed into the page's search, a click on a sidebar link makes
   the router's own code throw a `TypeError` (the event's `preventDefault` is made not a function). One event arrives
   at the stand-in with the build's release, `environment` `local`, the route, the message `A value is not a
   function`, and a top frame in a built `/assets/*.js` file with its line and column.
2. **Planted messages and the reviewers' probes, from the browser.** Errors whose messages hold a member's name, an
   email and an address arrive as the class name or a shape's fixed text. PTAK's reviewer's probes (a dynamic import
   of `https://example.com/assets/123-456-789.js`, one from a numbered host, a `ChunkLoadError` naming an email) arrive
   as fixed text or the class name. along-195's reviewer's probe, a throw from a method whose computed name is
   `203.0.113.9` (and the same with an email, a URL and a parcel number as the name), arrives with no function name.
3. **Route patterns.** `/users/<id>` is `/users/:id`, `/qa/<id>` is `/qa/:id`, a video's edit page is
   `/dashboard/content/videos/:id/edit`. A route chunk that fails to load, caught by the route's boundary, is reported
   through `defaultOnCatch` as the fixed `Failed to fetch dynamically imported module`, with no URL.
4. **The public pages and the member pages: class and route only.** Sign-in opened with a planted email in its query
   and a fragment, a member's email and password typed in; sign-up with a name and email typed; forgot-password; and,
   signed in, users and a user's page. Each error, the bundle's own `TypeError` and the planted messages among them,
   arrives as its class and the route, with the release and environment and no frame or mechanism.
5. **Pages that send nothing.** A missing page sends 0; with the SDK loaded, errors at a missing page, `/api/health`
   and `/dashboard/content` send 0 requests to `/errors` (a forged event from `/` is dropped too, in 6).
6. **The tunnel, forged.** The browser's own envelope replayed goes once, to the stage's host only, and the Supabase
   session cookie and visitor headers sent with it are not forwarded; an envelope for another host, key or project,
   Sentry's real host, a host outside Sentry, or none, is 400 and calls nothing; one asking Sentry to infer an address,
   one from a page that sends nothing and a session item alone are dropped; forged events with planted text in every
   field (from a content page and a member page), the reviewers' probes, forged frames (function names, variables,
   context lines, a module, file names that are not the build's), a forged SDK name, version and release are rebuilt
   and none of their text leaves; `GET`, a compressed and an oversized body are refused.
7. **Privacy signals.** What is sent under Global Privacy Control and Do Not Track is reported, not asserted.
8. **`/ingest` and `/errors` side by side.** With a stand-in PostHog token in the build, a public page sends its page
   view through `/ingest` to the PostHog stand-in and an error through `/errors` to the Sentry stand-in, and neither
   carries the other's. The page's policy matches with and without a DSN after normalizing the per-response nonce.
9. **No DSN.** 0 requests, no Sentry chunk, and `/errors` 404.

Then, over everything: no planted value (a member's name, an email, a query, a fragment, a cookie, an id in the path,
form text, a function named like an IP address) in any body, URL or header the browser sent to `/errors` or the Worker
sent on; no cookie header; every event marked `infer_ip: "never"`; and the Worker called the stand-ins only.

`SENTRY_CHECK_PLANT=message|function|userinfo|host` plants one regression in the copy, never committed, and the run
must fail: a message copied, a frame's function name kept, `dataCollection.userInfo: true`, and the tunnel sending to
the envelope's own host. It also fails on `origin/main` before this change.

## Is it on?

From outside, with no event: `curl -s -o /dev/null -w '%{http_code}\n' https://evolutioncombatives.com/errors` answers
`405` when the stage has a valid DSN and `404` when browser errors are off.

On the systems-only preview, a proof needs the shell that uploads it to set the DSN for that run:

```sh
CLOUDFLARE_ENV=preview bunx vite build
bunx wrangler versions upload --var "SENTRY_DSN:<dsn>" --message "Sentry proof"
```

Every request then carries the verifier service token's headers (`CF-Access-Client-Id`, `CF-Access-Client-Secret`):
the SDK posts to `/errors` without cookies, so Access's `CF_Authorization` cookie does not ride along. One synthetic
error needs no browser: `POST` an envelope to `<preview>/errors` whose header names that DSN and whose one event item
says `"request":{"url":"<preview>/login"}`, `"sdk":{"settings":{"infer_ip":"never"}}` and one exception,
`{"type":"Error"}`. It arrives in Sentry as `Error` on `/login` with `environment: preview`. In a browser
(Playwright's `extraHTTPHeaders`), an uncaught `throw new Error("synthetic")` on `/login` does the same once
`/assets/sentry-*.js` has loaded.
