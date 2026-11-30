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

[J 2026-11-30, Jesse's Claude Code session, recorded in life-slack #887] "Turn it on it's our full analytics
solutions so you know how to grow our projects". So `on` is the default. Either way a browser privacy signal
(Global Privacy Control, or Do Not Track `1`) keeps it off, and the control says so. Changing the setting is a
one-line change to `wrangler.jsonc` and a release.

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
   | `$pageview` | A public page is shown (first load or a client navigation) | `page` (`login`, `sign_up` or `forgot_password`), and `$current_url`, `$pathname` and `$host` rebuilt from the page's origin and fixed path, never the query or hash |
   | `signup` | Supabase accepted a sign-up | none |
   | `$exception` | An uncaught error or unhandled rejection on a public page | `$exception_list`: one entry, `type` a class label from a fixed list (any other name reads `Error`), `value` the fixed text `Something went wrong`, `mechanism` `{ type: "onerror" or "onunhandledrejection", handled: false }` |

   Every event also carries `app` (`ec-web`), `environment` and `release` (the commit). `before_send` keeps only
   those and the SDK's `token`, `distinct_id`, `$lib`, `$lib_version`, `$insert_id`, `$time` and
   `$process_person_profile`; it drops every other event name. No autocapture, page-leave, replay, heatmaps,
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
   (`src/routes/ingest.$.ts`) to `us.i.posthog.com`, which forwards no cookie, no `Referer` (it holds the page's
   URL and query) and none of the visitor's other headers beyond content and language negotiation and the user
   agent. Every browser proof intercepts `*.posthog.com` and `/ingest` (the end-to-end fixture in `e2e/test.ts`
   aborts them and fails a test that requested them).
4. **Proof without unit tests** (Jesse, 2026-10-09): `bun scripts/check-analytics.mjs`, below.

The SDK option names and defaults were read in the installed `posthog-js` 1.415.1 (`@posthog/types`
`dist/posthog-config.d.ts`, 2026-11-30); PostHog's own reference is
[JavaScript configuration](https://posthog.com/docs/libraries/js/config) and
[amending or sampling events with `before_send`](https://posthog.com/docs/libraries/js/features#amending-or-sampling-events).

## What changed on 2026-11-30 (before → after)

| Before (main 6fdd174) | After |
| --- | --- |
| PostHog started on every page, the signed-in admin pages included | Only on the three public pages, and never with a Supabase session cookie |
| Default `$pageview` and `$pageleave` with the full URL (query included: `redirectTo`, `message`), referrer, campaign and device properties; person properties set | `$pageview` with the page kind and the path only; allowlisted properties only |
| `capture_exceptions: true`: uncaught errors sent with their message and stack | `$exception` with a class label and fixed text, from public pages only |
| SDK defaults left on: heatmaps, dead clicks, web vitals, surveys, flags and remote config, session recording if the project enabled it | All off |
| Persistent identity in a cookie and `localStorage` (`ph_…_posthog`) | Memory only |
| No consent setting; Global Privacy Control and Do Not Track ignored | `VITE_ANALYTICS_CONSENT` (`on` default, or `opt-in`), the footer control, privacy signals respected |
| Staging and preview builds carried the staging project's token; the end-to-end build took `VITE_POSTHOG_KEY` from CI secrets | Only production carries a token |
| The `/ingest` proxy forwarded the `Referer` header | Not forwarded |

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
navigation; `$exception` carries only the fixed text; the SDK writes nothing to cookies or storage. It then
builds production (which must carry the production token), and preview, staging and the end-to-end build (which
must carry none).
