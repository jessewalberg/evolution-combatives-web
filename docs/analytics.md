# Product analytics (PostHog)

PostHog project 207631 measures the public pages only: sign-in, sign-up and the forgot-password page. Nothing is
sent from a signed-in page: the dashboard, analytics, Q&A, users, content and every other admin route stay silent.
This is the portfolio rule (life-slack `docs/plans/2026-11-30-errors-reach-owner.md`, item 4; the template is
jessewalberg.com `src/lib/telemetry/analytics.ts`), adapted to this app.

## The consent setting

One setting: the build variable **`VITE_ANALYTICS_CONSENT`** in `wrangler.jsonc` (production `vars`; the app's
name for the rule's `ANALYTICS_CONSENT`). Vite inlines it at build time like the other `VITE_*` values
(`vite.config.ts`).

| Value | Behavior |
| --- | --- |
| `on` (the default, and any value other than `opt-in`) | On a public page the SDK loads after paint and sends the fixed events without asking. The small control in the page footer ("Analytics on · turn off") is how a visitor turns it off; that choice is stored in `localStorage` (`ec-analytics-consent`) and wins. |
| `opt-in` | Nothing loads or sends until the visitor turns analytics on with the same control ("Analytics off · turn on"). |

[J 2026-11-30, Jesse's Claude Code session, recorded in life-slack #887, "Turn it on it’s our full analytics solutions so you know how to grow our projects isn’t that in the initial instructions for our whole system if not add it"]

[Decided 2026-11-30, the Projects and income thread, carrying out the line above] So `on` is the default. Either
way a browser privacy signal (Global Privacy Control, or Do Not Track `1`) keeps it off, and the control says so.
Changing the setting is a one-line change to `wrangler.jsonc` and a release.

### The control never holds up a page (2026-12-12)

`/login`, `/sign-up` and `/forgot-password` load the control's own file after the page mounts
(`src/components/FooterControl.tsx`), and render nothing in its place when that file cannot load. Until 2026-12-12 they
imported it statically, so a browser that blocked only `/assets/AnalyticsControl-*.js` showed "Something went wrong.
This page could not load." instead of the sign-in or sign-up form (found 2026-12-11 with Chromium; no common filter list
blocks that file today). The control renders nothing on the server either way, so with nothing blocked the pages, the
control and what PostHog receives are as before. With the file blocked the footer has no control: under `opt-in`
nothing is ever sent, and under `on` a browser privacy signal still keeps analytics off.

### Turning it off stops every send at once

After the visitor turns analytics off, nothing more leaves the page: not an event captured a moment earlier and
still waiting in the SDK's batch, not a retry of a failed send, and not the batch the SDK sends with
`navigator.sendBeacon` when the page unloads.

posthog-js has no documented call that empties its queues. In the installed 1.415.1, `opt_out_capturing()`
("Opts the user out of data capturing and persistence", its JSDoc in `lib/src/posthog-core.d.ts`) only
records the choice, and by default in `localStorage` (`opt_out_capturing_persistence_type`, default `'localStorage'`).
Its batch queue and retry queue (`lib/src/request-queue.js`, `lib/src/retry-queue.js`) never check consent, and its
unload handler sends both by beacon. Read 2026-11-30. So the app gates the transport itself
(`src/lib/analytics.ts`, `installTransportGate`):

- Before posthog-js loads, the page's `fetch` and `navigator.sendBeacon` are wrapped, for `/ingest` URLs on the
  app's own origin only; every other request passes through untouched. The SDK sends with `fetch` (`api_transport:
  'fetch'`, its documented default) and with `sendBeacon` on unload.
- A request to `/ingest` leaves only while the visitor's choice is `granted` and only from the current SDK
  instance. Otherwise it is answered inside the page with a 200, so the SDK counts it delivered and never retries.
- Each time analytics starts, it is a new named instance (`posthog.init(token, config, name)`, the documented way
  to run more than one instance, `lib/src/posthog-core.d.ts`) whose `api_host` is `/ingest/g<n>`. Turning
  analytics off moves to the next number, so requests the old instance still holds can never leave, even after
  the visitor turns it on again. The new instance starts with a new anonymous id, in memory only: posthog-js keeps
  its memory store per page and keys it by `persistence_name` ("The name for the super properties persistent
  store", `@posthog/types` `dist/posthog-config.d.ts`), so each instance gets its own, `ec_analytics_g<n>`. The
  proxy accepts `/ingest/g<n>/` in front of the event paths.

## The rule

1. **Public pages only, never signed in.** The SDK loads only on `/login`, `/sign-up` or `/forgot-password`
   (`PUBLIC_ANALYTICS_PATHS` in `src/lib/analytics.ts`), and every event is dropped at send time unless the page is
   still one of them and the browser holds no Supabase session cookie (`sb-…-auth-token`). A first page that is
   signed in never loads it. `/reset-password` (reached with a recovery session), `/auth/confirm` (its query carries
   the confirmation token) and `/subscription-success` (a member's page after checkout, with Stripe's session id)
   are not analytics pages.
2. **Fixed events, allowlisted properties.** The events:

   | Event | Sent when | Its own fields |
   | --- | --- | --- |
   | `$pageview` | A public page is shown (first load or a client navigation) | `page` (`login`, `sign_up` or `forgot_password`) and `$pathname`, that page's fixed path. No `$current_url`, `$host` or `$referrer` |
   | `signup` | Supabase accepted a sign-up | none |
   | `$exception` | An uncaught error or unhandled rejection on a public page | `$exception_list`: one entry, `type` a class label from a fixed list (any other name reads `Error`), `value` the fixed text `Something went wrong`, `mechanism` `{ type: "onerror" or "onunhandledrejection", handled: false }` |

   Every event also carries `app` (`ec-web`), `environment` (`production` or `local`) and `release` (a 40-hex
   commit or `unknown`). One allowlist, `sanitizeEvent` in `src/lib/analytics-events.ts`, rebuilds each event: the
   browser's `before_send` runs it, and the `/ingest` proxy runs it again on every body it forwards (point 3). It
   copies nothing from the incoming event except values in an exact machine format or from a fixed set:

   | Field | What leaves |
   | --- | --- |
   | `token` | Only the build's own key; another value drops the event |
   | `distinct_id`, the event's `uuid` | Only in the format posthog-js 1.415.1 generates, UUIDv7 (lowercase hex `8-4-4-4-12`, version `7`, variant `8`, `9`, `a` or `b`); anything else drops the event |
   | `$insert_id` | Never. The SDK makes it from two random base36 chunks (`[0-9a-z]{2,16}`), which can spell a name or a street; PostHog deduplicates on `uuid` |
   | `$lib`, `$lib_version` | Set, never copied: `web` and the installed posthog-js version (`__POSTHOG_JS_VERSION__`, `vite.config.ts`) |
   | `$process_person_profile` | Set to `false` |
   | `$geoip_disable` | Set to `true`, whatever the incoming event said: PostHog skips its GeoIP lookup ("Location data", below) |
   | `$time`, `offset` | Numbers in range only |
   | anything else | Dropped, and an event with a URL-shaped value left in any field is dropped whole |

   No autocapture, page-leave, replay, heatmaps,
   dead clicks, surveys, product tours, conversations, web experiments, flags, console or log capture, web vitals or
   performance capture; no person profiles (`person_profiles: "never"`) and no persistent identity
   (`persistence: "memory"`: a new anonymous id each page load, nothing written to cookies or storage by the SDK);
   no referrer or campaign properties. Never a URL query, referrer, address, name, email, owner or free text, and
   never an error's message or stack: the SDK's own exception capture is off (`capture_exceptions: false`), and
   `$exception` is only the sanitized form above.
3. **Production only.** Only production's `vars` carry `VITE_POSTHOG_KEY`; staging and preview have none. The
   end-to-end build (`playwright.config.ts`, `.github/workflows/e2e.yml`) and the proof harnesses build with an
   empty key. As a second stop, the SDK starts only when the page's host is the app's own (`VITE_APP_URL`, or its
   `www.` name), so a local build with the production token never sends. Events go to `/ingest`, the app's proxy
   (`src/routes/ingest.$.ts`) to `us.i.posthog.com`. It never forwards a body as it came: it accepts only `POST` to
   the SDK's event paths (`/e/`, `/i/v0/e/`, `/batch/`), reads at most 64 KB (256 KB unpacked) of gzip, base64 form
   data or JSON, rebuilds each event with `sanitizeEvent`, drops what does not fit and posts the rest as JSON. It
   forwards nothing from a request carrying a Supabase session cookie (an old cached bundle on an admin page),
   answers 204 and forwards nothing when the request says `Sec-GPC: 1` or `DNT: 1` (the server's backstop for the
   browser's privacy signal, should a page ever send anyway),
   forwards none of the visitor's headers (no cookie, `Referer`, user agent or address), refuses flags, config,
   script and recording paths (404), and forwards nothing from a build without a key. Every browser proof intercepts `*.posthog.com` and `/ingest` (the end-to-end fixture in `e2e/test.ts`
   aborts them and fails a test that requested them).
4. **Proof without unit tests** (Jesse, 2026-10-09): `bun scripts/check-analytics.mjs`, below.

The SDK option names and defaults were read in the installed `posthog-js` 1.415.1 (`@posthog/types`
`dist/posthog-config.d.ts`, 2026-11-30); PostHog's own reference is
[JavaScript configuration](https://posthog.com/docs/libraries/js/config) and
[amending or sampling events with `before_send`](https://posthog.com/docs/libraries/js/features#amending-or-sampling-events).

## Location data

PostHog discards the visitor's address on this project, but its GeoIP step runs before the discard, so an event can
still get a country and often a city. PostHog's "Controlling data collection"
([data collection](https://posthog.com/docs/privacy/data-collection), "Location data when IPs are discarded", read
2026-12-04) says "Transformations run before PostHog discards the IP", that "The GeoIP enrichment transformation still
adds location properties such as `$geoip_country_name` and `$geoip_city_name`", and names the per-event switch: "To
skip it for a single event, set the `$geoip_disable` property to `true` on that event." A city is personal enough to
leave out, so every event says no.

`sanitizeEvent` writes `$geoip_disable: true` into every event it rebuilds, `$pageview`, `signup` and `$exception`
alike. It runs in the browser's `before_send` and again in the `/ingest` proxy, so the property is set whichever way
an event came, and a forged `$geoip_disable: false` leaves as `true`. The installed posthog-js (1.454.2) names
`$geoip_disable` among its own event properties (`dist/array.full.js`). along-195 #93 sends it the same way.

[U] Whether PostHog's ingestion honors `$geoip_disable` on events the Worker forwards from a server, as all of ours
are; PostHog's page does not say. The address PostHog sees is the Worker's (Cloudflare's), never the visitor's, since
the proxy forwards none of the visitor's headers. The proof is GeoIP fields (`$geoip_country_name`,
`$geoip_city_name`) missing from new ec-web events in project 207631 after this is released; until someone reads
that, it is unverified.

## What changed on 2026-11-30 (before → after)

Each row measured by `bun scripts/check-analytics.mjs` on main (`ANALYTICS_CHECK_ROOT`, 83 failures) and on this
change (all checks pass).

| Before (main 6fdd174) | After |
| --- | --- |
| PostHog started on every page, the signed-in admin pages included: `$exception` and `$pageview` from `/dashboard?token=…` | Only on the three public pages, and never with a Supabase session cookie |
| `$pageview` with `$current_url` (query and hash included: the planted email, token URL and address), `$host`, `$referrer` and about 40 device, session and SDK properties | `$pageview` with the page kind and its fixed path only; no URL, host or referrer in any payload |
| `distinct_id`, `$insert_id`, `$lib` and `$lib_version` sent as the SDK set them; nothing checked their form | UUIDv7 ids only, `$insert_id` never, library fields set to fixed values |
| The `/ingest` proxy forwarded any body unchanged to any PostHog path: a forged post carried a name, a street, a parcel number, URLs, `$set` and any event name, and flags, decide and recording paths were forwarded | Every body rebuilt from the allowlist; event paths only |
| `capture_exceptions: true`: uncaught errors sent with their message and stack | `$exception` with a class label and fixed text, from public pages only |
| SDK defaults left on: heatmaps, dead clicks, web vitals, surveys, flags and remote config, session recording if the project enabled it | All off |
| Persistent identity in a cookie and `localStorage` (`ph_…_posthog`) | Memory only |
| No consent setting; Global Privacy Control and Do Not Track ignored | `VITE_ANALYTICS_CONSENT` (`on` default, or `opt-in`), the footer control, privacy signals respected |
| Staging and preview builds carried the staging project's token; the end-to-end build took `VITE_POSTHOG_KEY` from CI secrets | Only production carries a token |
| The `/ingest` proxy forwarded the `Referer` (the page's URL and query), user agent and language headers | None of the visitor's headers |
| (#60 at c70fc43, review 2026-11-30) Turning analytics off only stored the choice: an event captured just before it, still in the SDK's batch, was sent about 3 s later and forwarded by the proxy | The transport gate: nothing leaves after withdrawal, whether batched, retried or sent by beacon on unload; turning it on again starts a new instance with a new id |

## How to check

```sh
TMPDIR=/var/tmp/<somewhere> bun scripts/check-analytics.mjs
```

It copies the working tree into `TMPDIR` (`ANALYTICS_CHECK_ROOT=<dir>` copies another checkout instead, to measure
a base), builds it with Supabase at `supabase.invalid`, a stand-in token and the app's address at `127.0.0.1`, and
runs the Worker in local workerd with every outbound request answered by in-process stand-ins at `.invalid` hosts
or refused. Chromium reaches only the Worker; its `/ingest` requests are answered inside the browser by the
check's stand-in PostHog (never the Worker's proxy, never PostHog), and any request to `*.posthog.com` fails the
run. Each request body is decoded and searched for planted markers: an email, a street address, a URL with a
token, a referrer and an error message, typed into the sign-up form, put in the page's query and hash, and thrown
from the page. It runs both settings (`on`, `opt-in`) and checks: `opt-in` sends nothing before the control and
the fixed events after; `on` sends them without asking; turning it off stops them; Global Privacy Control and Do
Not Track send nothing; a signed-in page sends nothing and does not load the SDK, first load or after a client
navigation; `$exception` carries only the fixed text; the SDK writes nothing to cookies or storage; no payload holds
a URL, host or referrer; `uuid` and `distinct_id` are UUIDv7 and the library fields fixed; every event says
`$geoip_disable: true`. It also posts forged
bodies straight to the Worker's `/ingest` in JSON, gzip and base64 (free text in the ids and library fields, URLs,
extra properties, `$set`, an unknown event, another project's token, and posts to flags, decide and recording
paths, and `$geoip_disable: false`) and checks what the proxy forwards: only the events with UUIDv7 ids and a known
page or error, rebuilt with `$geoip_disable: true`, and none of the visitor's headers.

The reviewers' withdrawal sequences (ec-web #60, along-195 #80) are in it too, run for each setting. Once
analytics has started, an error and the click on "turn off" happen in the same JavaScript task. Then the page either
waits 10 s and unloads, or unloads at once. The same two run with the stand-in PostHog failing the first send, so
the SDK holds it for retry. After the click nothing may leave: no request reaches `/ingest` (event posts go on
through the Worker's proxy, which must forward nothing), and no `navigator.sendBeacon` call to `/ingest` gets past
the gate (a wrapper installed before the app's code counts the calls that reach the browser). A control shows the
harness sees an unload beacon while analytics is on. Turning it on again afterwards must send, with a new
`distinct_id` and nothing captured before the click. Posts to `/ingest` carrying `Sec-GPC: 1` or `DNT: 1` must get a
204 and forward nothing. It first builds production (which must carry the production token), and preview, staging and the end-to-end build (which
must carry none). The Worker takes a free port outside 47000–47999 and logs it.

`ANALYTICS_CHECK_REMOVE=ids` loosens the id check to a character class (as PTAK #76 had) and
`ANALYTICS_CHECK_REMOVE=url` keeps the incoming `$current_url` without the URL guard; `ANALYTICS_CHECK_REMOVE=gate`
lets the transport gate pass everything; `ANALYTICS_CHECK_REMOVE=geoip` (added 2026-12-04) takes `$geoip_disable` out
of the allowlist's rebuilt event. Each run must fail; `geoip` did on 2026-12-04 (every event, from the browser and
through the proxy, without the property), and the other three did
on 2026-11-30 (ids: the forged name, street and parcel reached PostHog; url: the planted query, hash and token URL
did, from the browser and from forged posts; gate: every withdrawal case sent after "turn off", by fetch, by beacon
on unload and through the proxy). On #60's reviewed head (c70fc43) the withdrawal, re-opt-in and `Sec-GPC`/`DNT`
cases fail the same way.
