# Evolution Combatives - Admin Dashboard

A comprehensive admin dashboard for managing tactical training content, built with TanStack Start, TypeScript, and Supabase, deployed on Cloudflare Workers. This standalone application provides content administrators with powerful tools to manage video libraries, user subscriptions, and training analytics for law enforcement and tactical professionals.

## 🎯 Overview

Evolution Combatives Admin Dashboard is a professional-grade content management system designed specifically for tactical training platforms. It enables administrators to:

- **Content Management**: Upload, organize, and manage training videos with Cloudflare Stream integration
- **User Administration**: Manage user accounts, subscriptions, and access permissions
- **Analytics & Insights**: Track engagement metrics, subscription analytics, and content performance
- **Q&A Management**: Moderate community questions and provide expert answers
- **Multi-tier Access Control**: Support for three paid subscription tiers

## 🚀 Features

### Content Management
- **Video Library Management**: Upload, categorize, and organize training videos
- **Discipline & Category Organization**: Structured content hierarchy (Law Enforcement, Jiu Jitsu, Wrestling, Striking)
- **Instructor Profiles**: Manage instructor information and credentials
- **Cloudflare Stream Integration**: Professional video hosting and streaming
- **Processing Status Tracking**: Real-time video processing monitoring
- **Thumbnail loading**: Dashboard and Q&A thumbnail requests are paced to leave capacity for other API requests; large lists load progressively.

### User & Subscription Management
- **User Administration**: Comprehensive user account management
- **Subscription Tiers**: Three paid access levels
- **Stripe Integration**: Complete payment processing and subscription management
- **Access Control**: Role-based permissions (Super Admin, Content Admin, Support Admin)

### Analytics & Reporting
- **Dashboard Overview**: Key metrics and performance indicators
- **User Engagement**: Watch time, completion rates, and progress tracking
- **Revenue Analytics**: Subscription revenue and growth metrics
- **Content Performance**: Video views, popularity, and user feedback

### Technical Features
- **Modern Tech Stack**: TanStack Start (Router + Query), React 19, TypeScript, Tailwind CSS v4
- **Database**: Supabase with PostgreSQL
- **Real-time Updates**: Live data synchronization
- **Responsive Design**: Mobile-friendly admin interface
- **Performance Optimized**: TanStack Query for efficient data fetching

## 🛠️ Tech Stack

- **Frontend**: TanStack Start (file-based routing, SSR on Cloudflare Workers), React 19, TypeScript
- **Styling**: Tailwind CSS, Radix UI components
- **Database**: Supabase (PostgreSQL)
- **Authentication**: Supabase Auth
- **Video Storage**: Cloudflare Stream
- **Payments**: Stripe
- **State Management**: TanStack Query
- **Analytics**: PostHog, public pages only, production only (`docs/analytics.md`)
- **Browser errors**: Sentry, every page, fixed-shape events only, production only, through the app's own `/errors` (`docs/browser-errors.md`)
- **Deployment**: Cloudflare Workers via @cloudflare/vite-plugin + wrangler (production/staging/preview envs in wrangler.jsonc; GitHub Actions ci/deploy/preview workflows)

## 📦 Installation

### Prerequisites
- Node.js 22.22.2+ (or 24.15.0+, or 26+); see `package.json` `engines.node` 
- Bun (see `package.json` `packageManager` for the pinned version); Node.js is still needed for the Vite, TypeScript and Wrangler binaries
- Supabase account
- Cloudflare Stream account
- Stripe account

### Environment Setup

1. **Clone the repository**
```bash
git clone <repository-url>
cd evolution-combatives-admin-standalone
```

2. **Install dependencies**
```bash
bun install
```

3. **Configure environment variables**

Two files, both gitignored (secrets live in 1Password via secretkit — see
`secrets.manifest.json`):

```bash
cp .env.example .env.local        # client-side VITE_* vars (Vite build/dev)
cp .dev.vars.example .dev.vars    # server-side Worker vars for local dev
```

```env
# .env.local — client (inlined at build)
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_anon_key
VITE_APP_URL=http://localhost:3000
VITE_MOBILE_APP_SCHEME=evolutioncombatives

# PostHog: leave unset locally. Only production's wrangler.jsonc vars carry the
# key, and the SDK starts only on the app's own host (docs/analytics.md).
# VITE_POSTHOG_KEY=
# VITE_ANALYTICS_CONSENT=on   # on (default) or opt-in
```

`.dev.vars` carries the server-side values (SUPABASE_SERVICE_ROLE_KEY,
STRIPE_*, CLOUDFLARE_* Stream credentials) — see `.dev.vars.example` for the
full list. In deployed environments these are wrangler.jsonc `vars` plus
`wrangler secret put` secrets per Worker.

4. **Set up database**
```bash
# Apply migrations to a local or staging Supabase project; see docs/GO-LIVE.md, Supabase migrations
supabase db push   # migrations live in supabase/migrations/; --remote targets the linked project
```

5. **Start development server**
```bash
bun run dev
```

The application will be available at `http://localhost:3000`

## 🗄️ Database Schema

### Core Tables
- **profiles**: User accounts with admin roles and permissions
- **subscriptions**: Stripe subscription management
- **disciplines**: Training categories (Law Enforcement, Jiu Jitsu, etc.)
- **categories**: Sub-categories within disciplines
- **videos**: Training video metadata and processing status
- **instructors**: Instructor profiles and credentials
- **user_progress**: User engagement and completion tracking
- **questions/answers**: Q&A system for community support

### Subscription Tiers

The current tier and feature definitions live in `src/lib/shared/constants/subscriptionTiers.ts`. Stripe price IDs are configured per Worker environment.

### Profile row rules

A signed-in member may update their own `profiles` row (policy "Users can update own profile", `auth.uid() = id`), and a
super admin may update any row ("Admins can update profiles"). Members have no insert or delete policy; `handle_new_user`
creates the row at signup with `subscription_tier = 'none'`.

Members change their own `full_name`, `bio`, `avatar_url` and `updated_at` (ec-mobile's profile screen), `last_login_at`
(sign-in) and `last_activity_at` (session refresh), and may change `badge_number`, `department`, `rank`, `phone` and
`email`. None of these grants access.

The trigger `protect_profile_admin_role` refuses any other change with error `42501`, unless the database role is
`postgres`, `service_role` or `supabase_admin`:

| Column | Also allowed for | Why it is guarded |
|---|---|---|
| `admin_role` | super admins | it grants the admin dashboard |
| `manual_tier` | super admins | the comp grant; signed video URLs read it |
| `is_active` | super admins | an admin's suspension from the user page |
| `subscription_tier` | no one else | derived from Stripe and `manual_tier`; the Q&A screens show it as the plan |
| `stripe_reconcile_version` | no one else | the Stripe webhook's version check |

After signup, `subscription_tier` and `stripe_reconcile_version` are written only by `reconcile_stripe_entitlement`, a
`SECURITY DEFINER` function owned by `postgres` that only `service_role` may execute. The Stripe webhook
(`src/server/webhooks/stripe.ts`) calls it, and it sets the tier to the higher of the Stripe tier and `manual_tier`.
Signed video URLs never read `subscription_tier` (`src/server/video/entitlement.ts`), and the admin user list shows
the same effective tier they grant. Its Free filter matches a member with no plan whether that tier reads `'none'` or
is missing, and its CSV export writes `None` for them. A new column that grants access joins this trigger in its own migration.

Why a trigger and not a policy or column grant:

- A row policy cannot see the old row. PostgreSQL's `WITH CHECK` "is evaluated against the proposed new contents of the
  row, not the original contents"
  ([CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html), read 2026-12-02). It cannot tell a
  member changing the tier from a member leaving it alone.
- Column privileges belong to a database role
  ([Supabase, column-level security](https://supabase.com/docs/guides/database/postgres/column-level-security):
  `grant update (title, content) on table public.posts to authenticated;`). Members and admins are both
  `authenticated`, so a column grant cannot let a super admin suspend a member while stopping the member. Supabase also
  says "We do not recommend using column-level privileges for most users", and a restricted role can no longer use
  `select *`, which `useAuth` and ec-mobile do on `profiles`.
- A `BEFORE UPDATE OF` trigger "will fire when any of its columns are listed as targets in the `UPDATE` command's `SET`
  list" ([CREATE TRIGGER](https://www.postgresql.org/docs/current/sql-createtrigger.html)), with `OLD` and `NEW` in hand
  ([PL/pgSQL trigger functions](https://www.postgresql.org/docs/current/plpgsql-trigger.html)), and `RAISE EXCEPTION`
  aborts the update. `UPDATE ... SET x = x` also fires it, so the function compares `OLD` and `NEW` and lets an
  unchanged value through.

Inside `reconcile_stripe_entitlement` the trigger sees `current_user = 'postgres'`, because a `SECURITY DEFINER`
function "is to be executed with the privileges of the user that owns it"
([CREATE FUNCTION](https://www.postgresql.org/docs/current/sql-createfunction.html)). A Supabase secret key reaches
the database as `service_role`, which has `bypassrls`
([Supabase, row level security](https://supabase.com/docs/guides/database/postgres/row-level-security)).

How migrations reach each Supabase project, including the Supabase GitHub integration that runs on every merge to
`main`: [docs/GO-LIVE.md, Supabase migrations](docs/GO-LIVE.md#supabase-migrations).

## 🎨 UI Components

The application uses a custom design system built with:
- **Tailwind CSS**: Utility-first styling
- **Radix UI**: Accessible component primitives
- **Heroicons**: Professional iconography
- **Custom Components**: Stats cards, data tables, form controls

Key UI features:
- Dark/light mode support
- Responsive design
- Accessible form controls
- Professional data visualization

### First paint, Button layout, accessibility and colours (PROD-2834, PROD-2835, PROD-2847, PROD-2857, PROD-2858, PROD-2859, PROD-2860, PROD-2875, PROD-2876, PROD-2883, PROD-2884)

The root document sends `<html class="dark" data-theme="dark">`. Before the stylesheet and
body, a nonce-bearing script selects light for a saved light preference or a saved system
preference with a light OS. Missing or inaccessible storage keeps dark. The provider uses the
same root and CSS variables after hydration. Only subsequent changes animate over 200 ms.

The hand-written background classes in `src/styles/app.css` don't register Tailwind colours.
The Button uses its own `@theme inline` colours so variants compile without changing other
components. Primary uses opaque action blue, deeper blues for hover and press, and opaque
slate when disabled. An opacity modifier would blend with the surface and could make white
text fail 4.5:1 on light cards. Destructive uses the theme's opaque `error-600` (`#dc2626`,
4.62:1 against `--destructive-foreground` `#f8fafc`) at rest, `error-700` (`#b91c1c`, 6.18:1)
on hover and `error-800` (`#991b1b`, 7.94:1) on press—scoped to the Button without changing
`--destructive`—so every active state meets [WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
(4.5:1 minimum for normal text, read 2026-12-14). Secondary text inside a destructive Button—such
as the Cancel Subscription description on the admin user page—must not apply opacity dimming; it
renders at full opacity using `text-current` (inheriting `--destructive-foreground`, `#f8fafc`),
holding 4.62:1 at rest, 6.18:1 on hover and 7.94:1 on press in both light and dark themes
([WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html),
read 2026-12-14). Secondary, outline and ghost use complete RGB colours for their state utilities.

Button children sit directly on the Button's horizontal flex row (`inline-flex flex-row items-center`,
with `[&>svg]:shrink-0` and `whitespace-nowrap`) rather than inside a single `<span class="truncate">`
wrapper, because Tailwind CSS 4's Preflight sets `svg { display: block }`, which otherwise stacks
icon children above their labels and disables `ml-auto` alignment on trailing tags such as `(Soon)`.
Runs of text or number children still wrap in `<span class="truncate">` so long labels keep ellipsis
truncation, while single-element block content keeps its wrapper and `size="icon"` renders icon
children directly without `sr-only` clipping so icon-only buttons stay visibly centered. Every
icon-only admin button (desktop sidebar collapse/expand, mobile menu close, and Q&A list
View/Answer actions) carries an explicit `aria-label` and `title` per
[WCAG 2.2 SC 4.1.2](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html) and
[ARIA14](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA14) (read 2026-12-15).
Profile Information rows on the admin user page use `flex items-start justify-between gap-4` with
`shrink-0` labels and `min-w-0 text-right wrap-break-word` values so long unbroken values (such as
email addresses) wrap inside the card at 375 px. Horizontal button rows (such as the admin user
header, Analytics action bar and Q&A Post Answer footer) use `flex-wrap` with a gap so wider inline
icon buttons wrap instead of overflowing horizontally or colliding at phone and laptop widths (375,
390, 1024 and 1200 px) while staying on one row where space permits (1280 and 1440 px). The admin
user detail tab strip stays `flex-wrap` below `xl` (1280 px) so all seven tabs fit cleanly without
horizontal overflow at 375, 390, 640, 768, 1024 and 1200 px while remaining a single row at 1280
and 1440 px. The admin users table uses a flush card container (`padding="none"`) and compact cell
spacing so all seven columns—including `Actions` and every row action button—fit completely inside
the card with zero horizontal table overflow at 1280 and 1440 px while narrower viewports scroll
the table container cleanly without page overflow.

Run `bun run check:csp` with the [security headers build](#security-headers) for first frames,
axe at hydration, Sign In and destructive Button contrast (including Cancel Subscription's
description in both themes), Button icon-and-label row alignment and `(Soon)` spacing at 1280 px
and 375 px, sidebar desktop collapse/expand (1280 px) and mobile close (390 px) visible unclipped
SVG icons and accessible names, `/qa` row icon button accessible names and visible SVG geometry,
`/users` table fit and visible `Actions` bounds at 1280 and 1440 px, Profile Information card fit
at 375 px, Q&A Post Answer spacing, and zero horizontal overflow (`scrollWidth <= innerWidth`) at
375, 390, 1024 and 1200 px on every visited page (plus 640, 768, 1280 and 1440 px, tab-strip fit
and `Edit Profile` viewport fit on the user detail Overview tab) in Chromium and WebKit. Visual
regression snapshots use `expect.toHaveScreenshot.threshold: 0.05` (`e2e/visual/README.md`) paired
with `check:csp`'s direct contrast checks.

Sources read 2026-12-14 and 2026-12-15 include [TanStack Start's root route](https://tanstack.com/start/latest/docs/framework/react/guide/routing#the-root-route),
MDN on [prefers-color-scheme](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-color-scheme)
and [CSS transitions](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Transitions/Using),
Tailwind CSS 4 on [theme variables](https://tailwindcss.com/docs/theme),
[opacity modifiers](https://tailwindcss.com/docs/background-color#changing-the-opacity),
[Preflight](https://tailwindcss.com/docs/preflight) and
[overflow-wrap](https://tailwindcss.com/docs/overflow-wrap),
[WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html),
[WCAG 2.2 SC 4.1.2](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html),
[ARIA14](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA14), and
[Playwright visual comparisons (`toHaveScreenshot`)](https://playwright.dev/docs/test-snapshots).

## 🔐 Authentication & Authorization

### Admin Roles
- **Super Admin**: Full system access
- **Content Admin**: Content management and user read access
- **Support Admin**: User read access and Q&A moderation

### Permissions System

The Worker enforces role permissions defined in `src/lib/api-auth.ts`. See [the release runbook](docs/GO-LIVE.md) for signed video and Q&A still-image access.

## 🚀 Deployment

### Cloudflare Workers Deployment
1. Follow [docs/GO-LIVE.md](docs/GO-LIVE.md) for production prerequisites, including Stripe price verification and Worker secrets.
2. The deploy workflow deploys `main` to production; the preview workflow uploads a preview version for pull requests. See [docs/GO-LIVE.md](docs/GO-LIVE.md) for the release procedure.

### HTTPS before request middleware

For requests reaching `src/server.ts` on `evolutioncombatives.com`, `www.evolutioncombatives.com`
and Workers preview or staging hosts (`*.workers.dev`), plain HTTP answers **308 to HTTPS**.
Only the scheme changes. The mobile app keeps its www endpoint, and the path, query and method
stay intact. Clients should always start on HTTPS since a redirect cannot protect an initial
HTTP request body. Live Stripe webhooks already require HTTPS.

Inside `serve`, before TanStack runs security headers, CSRF, rate limits or authentication, the
Worker reads the protocol from Cloudflare's incoming `request.url`. A forwarded header cannot
override that decision. The 308 gets a request record. Local development stays on HTTP.
HTTPS retains the existing HSTS policy. Matching public assets are served before the Worker.

Run `VITE_SUPABASE_URL=https://supabase.invalid VITE_POSTHOG_KEY='' bun run build` and
`bun run check:https` to exercise the built Worker in local workerd.

Sources read 2026-12-14 include Cloudflare's [Request URL](https://developers.cloudflare.com/workers/runtime-apis/request/#properties),
[Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) and
[asset routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/),
MDN on [308](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/308) and
[HSTS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security),
and [Stripe webhook HTTPS requirements](https://docs.stripe.com/webhooks#verify-https).

### Errors and request records

Server errors go to Cloudflare [Workers Issues](https://developers.cloudflare.com/workers/observability/issues/)
(open beta, free; it needs Wrangler 4.134.0 or later; page read 2026-11-30, last modified 2026-10-12). Every
block in `wrangler.jsonc` (production, staging, preview) sets `observability.issues.enabled`, because Wrangler
does not carry `observability` into an env block, and a deploy whose config leaves it out turns Issues off.
Invocation logs are off in every block: they hold each request's URL.
Traces are off in every block (`observability.traces.enabled: false`, as in the jessewalberg.com template),
because a trace's fetch span records each subrequest's `url.full`, `url.query` and `user_agent.original` and its
handler span the request's URL and user agent, while Supabase's REST filters and Stripe's calls carry identifiers
in their query strings ([Traces](https://developers.cloudflare.com/workers/observability/traces/), modified
2026-11-12, and [Spans and attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/),
modified 2026-10-16; both read 2026-11-30).

The Worker entry (`src/server.ts`) wraps TanStack Start's handler in one boundary
(`src/server/observability.ts`) that writes **one record per request**, to the console and to Workers
Analytics Engine (binding `REQUEST_RECORDS`; datasets `evolution_combatives_requests`,
`evolution_combatives_requests_staging` and `evolution_combatives_requests_preview`, one per stage). The answer
carries the same request ID in `X-Request-ID`.

- **Collected:** a route word from a fixed list (`page_users`, `api_content`, `webhook_stripe`, ...; never a
  part of the path), the method, the status, the elapsed milliseconds, an error tag (`ServerError` for a 5xx
  answer, `UnhandledError` for a throw), the request ID, the stage (`APP_ENV`) and the release (the commit).
- **Never collected:** the URL, path or query, IP address, cookies, headers, the body, an email, a user ID or
  any error text.
- **Failures: one error-level line each, the sanitized `Error` below.** Issues titles an Issue from a logged
  string by its text (a `route tag` line gathers every failure of a route, with no stack) and from a logged
  `Error` by "Name · message · top frame". So the record of a failing request (a 5xx answer or a throw) goes to
  `console.warn`, and its console copy says `severity: "WARN"` where the record says `"ERROR"`; every other field,
  the tags and the Analytics Engine row (`severity` `ERROR`, positions unchanged) stay as they are. The error-level
  line is the `Error`: the one TanStack Start logs for a route's exception, or, for a throw that reaches the
  Worker entry, the one `serve()` logs before it answers a plain `500 {"error":"Internal server error"}`.
  Cloudflare reads a JSON line's `severity` as its level even at `console.warn`: on PTAK's systems-only preview a
  record saying `"ERROR"` opened a second, vague Issue (`ssr ServerError`) beside the sanitized `Error`'s, and with
  `"WARN"` the same fault added an occurrence to the specific Issue only [V 2026-11-30, PTAK #73's preview, life-slack
  `docs/plans/2026-11-30-errors-reach-owner.md` item 5; this app's own preview and other failure paths not tried].
  This app keeps no error-level line on purpose besides the sanitized `Error`, so each failure opens one Issue.
  **One error-level line per request, ever:** `serve()` runs each request in an `AsyncLocalStorage` scope, and
  the console wrapper prints that request's first `console.error` at error level and every later one at warn
  level, reduced the same way, including lines logged after the answer has started (a streamed body's `pull()`).
  Nothing is dropped.
- **What a logged error holds: class names and code locations, never message text.** An `Error` passed to
  `console.error` or `console.warn` (by TanStack Start, which logs a route's exception itself since 1.169, where
  1.168 wrapped it in h3's `HTTPError`, or by the app's own catch blocks) is replaced by a new `Error` built from
  the error and each error in its `cause` chain
  (outermost first, at most 16 links, then ` <- …`; a loop ends it), keeping two things only:
  - **A class label from a fixed list** (`ERROR_CLASSES` in `src/server/observability.ts`): JavaScript's built-in
    error classes; the `DOMException` names workerd throws (`AbortError`, `TimeoutError`, `NetworkError`,
    `DataCloneError`, `InvalidStateError`, ...; read from the installed workerd 1.20261110.1); the library
    classes this app can meet, read from the installed packages: `@supabase/auth-js`, `postgrest-js`,
    `storage-js` and `functions-js` 2.119.2, `stripe` 22.6.2 (whose errors set
    no `name`, so the class's own name is read, and only matched against the list) and `zod` 4.6.7; and this
    app's `EvolutionCombativesError`, `CloudflareStreamError` and `CloudflareStreamUploadError`. A name that is
    not exactly on the list is `Error`, so a class name computed from an email cannot print.
  - **Build-owned code locations, read from V8's structured call sites, never from stack text.** An error's
    message is printed inside its stack text, and once a message is reassigned no search can tell where the
    original header ended, so the text is never parsed. `src/server/call-sites.ts` installs
    `Error.prepareStackTrace` once (a `Symbol.for` marker) and is the first import of `src/server.ts`, so it is in
    place before TanStack's and the app's other modules run. V8 calls it on an error's first `.stack` read; it
    records each call site's script name, file name, line, column and eval and native flags, and returns V8's
    default text, so `error.stack` reads as before. React DOM's server renderer sets its own hook while it builds
    a component stack and puts the previous one back, so this one stays.
    The root comes from the sanitizer's own call site. **On Cloudflare a module's script name is its bare
    bundle path** (`assets/router-….js`, equal to its file name), so the root is empty and a frame prints as
    `at assets/router-….js:9276:61`. In local workerd, Miniflare names it by a `file://` URL ending in `/` plus
    the file name, and the root is that folder. Otherwise no frame prints, and the labels remain.
    A frame prints as `at <root><file>:<line>:<column>` only when its file matches
    `^[A-Za-z0-9_][A-Za-z0-9_./-]*\.js$` with no `..`, its script name is exactly `<root><file>`, line and
    column are positive integers, and it is neither eval nor native. Function names are dropped (Cloudflare's
    source maps give them back). At most 20 frames a link and 100 in all, the root cause's first. A stack replaced
    with text, or a message reassigned after the error was made, cannot become a frame. Cloudflare's naming:
    an edge preview of a two-module Worker showed `getFileName()` and `getScriptNameOrSourceURL()` both
    `assets/inner-….js` (Projects thread probe, 2026-11-30; the jessewalberg.com template, #133, proved the same
    reporter on Cloudflare).

  Its name is the root cause's label; its message the labels as a chain (`Error <- TypeError`), led by the
  route word and tag when the code logging it knows them (`serve()` does: `health UnhandledError: TypeError <-
  RangeError`; the console wrapper around TanStack's log does not); and its stack each label followed by its
  frames. A message, the stack's first line and every other property are dropped; a cause that is not an
  `Error` prints as its type (`[string]`); anything that fails while this is built prints `[Error]`. Strings are
  left as written.
  Why an `Error` and not a string: Issues counts "console logs written at error level or containing an `Error`
  object or stack trace" and shows "the detected error and a stack trace, when available"; a handled error is
  reported with `console.error(error)` ([Investigate issues](https://developers.cloudflare.com/workers/observability/issues/investigate/),
  read 2026-11-30, modified 2026-09-30; [Issues](https://developers.cloudflare.com/workers/observability/issues/),
  modified 2026-10-12). Two faults at different lines therefore stay apart, while what users typed, URLs and
  tokens in messages stay out.
- **The app's own log lines** (each `console.*` call in code that runs on the server, at every level: `log`,
  `info`, `debug`, `warn`, `error`) carry only what an allowlist names. Each argument is one of:
  - fixed text: a string literal, or a template literal with no expression;
  - an `Error` value, at `error` and `warn` only (the wrapper reduces it as above; `log` and `info` are not
    reduced): a variable named `error`, `err` or ending in `Error`, or `safeError(...)`;
  - one of these names, and nothing else: `videoId` (a Stream video id, checked by `isValidStreamVideoId`),
    `video.id`, `video.cloudflare_video_id` and `videoRowId` (a video row's id), `event.id` and `event.type`
    (a Stripe event, from a signed request), `streamState` (Stream's state reduced to its fixed list:
    `queued`, `inprogress`, `ready`, `error`, `pendingupload`, `downloading` or `other`), and `stillFailure` (a
    failed still's reason: `shownText()` of an error thrown with `shown()`, whose message is a string literal, or a
    fixed fallback; docs/video-processing.md, How to see it ran).

  So no line carries an error's message or stack, a vendor's object or text (Stream's `errorReasonText`, for
  one), a value from the request (header, user agent, address, query, body field, a subscription tier sent by
  the app), a person's email, name or user ID, a count or an object. The login and sign-up handlers log
  Supabase Auth's refusal (only under `vite dev`) at warn level as fixed text, because a wrong password is not
  a server error and opens no Issue; the request record counts it by its 401 or 400. `bun run lint` holds this
  (`eslint.config.mjs`, rule `local/server-log-allowlist`, server files): any other argument fails. The request
  record's two lines in `observability.ts` are the one exception, marked in place; their fields are allowlisted
  by `write()` and checked by `check:records`.
- **Analytics Engine positions** (shared with the jessewalberg.com template; append, never reuse): index the
  route; blobs environment, release, route, method, error tag, severity (`ERROR` for a failure, though its console
  copy says `WARN`), request ID; doubles status, elapsed
  ms, then three D1 positions that are always 0 here (this app has no D1). Analytics Engine samples busy
  index values, so an alert a person must see goes through Workers Issues, not a query.

`bun run check:records` proves both halves on a build: every stage's config turns Issues on and binds its own
dataset, and the built Worker, run locally in Miniflare with every outbound request refused, writes exactly one
allowlisted record and one data point per request while the requests carry an email, a query, a cookie, a
token and an address. It then copies the build into `dist/check-faults/`, plants faults in the copy's health
handler and Worker entry (two different classes at two lines, causes, loops, a bad name, a class name computed
from an email, an `eval` `sourceURL`, a stack replaced with text, a message reassigned to look like a frame, an
`.mjs` module, a hook set and restored by other code, a chain past 16 links, a `DOMException`, a throwing getter,
two errors from a streamed body, all carrying an email, a URL with a query and a 40-character token in their
messages), and requires that each fault leaves exactly one error-level line, the sanitized `Error` with its
classes and build-owned code locations, a warn-level record saying `severity: "WARN"` whose Analytics Engine row
says `ERROR`, and no planted text in any console line, record or answer. Every fault runs twice: once as Miniflare names modules (`file://` URLs), and once with each module given
`//# sourceURL=<bundle path>`, so every call site names its module bare, as on Cloudflare. A sanitizer that
parses stack text, or expects `file://`, keeps no frame in the second run and fails.
It also plants text behind the app's own log lines: Supabase Auth refusing a login and a sign-up with a message
that carries an email, a URL with a query and a 40-character token (answered inside the check, never sent), a
throw carrying it in the Stripe price check, and a user agent carrying it on the mobile API. No console line or
record may carry it (the sign-up answer repeats Supabase's message to the visitor, as before), the Stripe price
failure leaves its one error-level line, a refused login or sign-up leaves none, and the user-agent line stays a
warning without the agent. Two authenticated paths run against in-process stand-ins for Supabase and Stream
(`stream.invalid`): a mobile and an admin video request whose Stream answer carries `errorReasonText` with the
planted text, and a mobile checkout sending `{"tier":"tier1","upgradeFromTier":"tier2"}`. No line may carry the
planted text or a tier value.
Section 6 checks the hourly fill's scheduled handler and schedule ([docs/video-processing.md](docs/video-processing.md), Proof).
For a paired base and head run, `CHECK_PAIR_OUT=<file>` writes every request's answer, records, Analytics Engine
point and line heads with per-run values (time, request ID, release, durations) blanked;
`CHECK_RECORD_SEVERITY=ERROR` expects a failing record's console copy to say `ERROR`, as before 2026-11-30 (only
for a base run on an older commit); and `CHECK_PAIR_BASE=<file>` requires this run to equal a base run's file in
everything but that console copy's `severity`, `ERROR` there and `WARN` here.
Build a non-production stage with a dummy Supabase URL first:

```bash
CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
bun run check:records
```

### What a visitor sees when something fails

No answer carries an error's own text: the error page has fixed words, every `Error` leaving the server in a page
or a server function becomes `Error("Something went wrong")`, and API answers carry fixed text or a message written
in the code and marked with `shown()`. The rule, the messages kept for the phone app and the proof are in
[docs/visitor-errors.md](docs/visitor-errors.md); `bun run check:visitor-errors` (with `TMPDIR` on a disk path)
plants faults in a throwaway copy and searches every answer.

### Browser errors

An error thrown in a browser on a page of the app reaches the Sentry project `evolution-combatives-web` through the
app's own `POST /errors`, which forwards only envelopes for the bound DSN, only to that DSN's host, each event rebuilt
from an allowlist: the class, the route pattern (`/users/:id`, never an id), the release and the stage; from the
content admin's pages also fixed message text and the built file, line and column. Never message text, a function
name, a user, an address, breadcrumbs, replay or logs. Only the production deploy passes `SENTRY_DSN` (the GitHub
`production` environment's variable); without it no Sentry code loads and `/errors` answers 404. The rule, the pages
and the proof are in [docs/browser-errors.md](docs/browser-errors.md); `bun run check:sentry` (with `TMPDIR` on a disk
path) runs it against a stand-in Sentry on `127.0.0.1`.

## 📊 Key Features Deep Dive

### Content Management Workflow
1. **Video Upload**: Drag-and-drop interface with progress tracking
2. **Processing**: Automatic Cloudflare Stream processing
3. **Categorization**: Assign to disciplines and categories
4. **Publication**: Review and publish to appropriate subscription tiers

### Analytics Dashboard
- Real-time user metrics
- Revenue tracking and growth analysis
- Content engagement statistics
- Subscription conversion rates

### User Management
- Comprehensive user profiles
- Subscription tier management
- Activity monitoring
- Support ticket resolution

## 🛡️ Security Features

### Security headers

The Worker sends `script-src 'self' 'nonce-<random>'`. Same-origin modules can load, and inline
scripts need this response's nonce. The request middleware draws 128 random bits and carries
them in AsyncLocalStorage. TanStack Router's `ssr.nonce` covers the rendered scripts, including
router state and hydration. No inline exception, string evaluation, jsDelivr or trust
delegation (`strict-dynamic`) is needed. Form schemas use [Zod's jitless setting](https://github.com/colinhacks/zod#readme)
to avoid its runtime compilation probe. The separate style policy is unchanged.

`Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()`
disables unused APIs. Uploads use a file picker and payment history reads records. No page uses
the browser's Payment Request API. Stream playback keeps its iframe permissions. The deprecated
`X-XSS-Protection` filter is omitted because it can introduce vulnerabilities.

Build locally with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_APP_URL=https://app.invalid VITE_POSTHOG_KEY=phc_standin VITE_POSTHOG_HOST=https://posthog.invalid bun run build`,
then run `bun run check:csp` with Playwright Chromium and WebKit installed. The dummy analytics
key makes the footer control visible. The check uses local workerd, fixture accounts and intercepted
requests, including the video frame. It checks headers, scripts, hydration and axe on sign-in.

Sources read 2026-12-14 include MDN on [script-src](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src),
[nonces](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/nonce),
[Permissions-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy)
and [X-XSS-Protection](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-XSS-Protection),
[TanStack Start's SSR nonce](https://tanstack.com/start/latest/docs/framework/react/guide/css-styling),
[Router Scripts](https://github.com/TanStack/router/blob/main/packages/react-router/src/Scripts.tsx),
[Workers AsyncLocalStorage and nodejs_compat](https://developers.cloudflare.com/workers/runtime-apis/nodejs/asynclocalstorage/)
and WCAG 2.2 [1.4.3 Contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
and [4.1.2 Name, Role, Value](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html).

- **Supabase Authentication**: Cookie-based admin sessions
- **CSRF Protection**: Built-in CSRF token validation
- **Role-based Access Control**: Granular permission system
- **Input Validation**: Zod schema validation
- **API Security**: Rate limiting and request validation

## 📱 Mobile Integration

The admin dashboard integrates with the Evolution Combatives mobile app through:
- **Shared Database**: Unified content and user management
- **API Endpoints**: RESTful APIs for mobile app consumption
- **Real-time Sync**: Instant content updates across platforms

## 🧪 Development

### Available Scripts
```bash
bun run dev          # Start Vite dev server (Workers runtime via @cloudflare/vite-plugin)
bun run build        # Build for production
bun run lint         # Run ESLint
bun run lint:fix     # Fix ESLint issues
bun run typecheck    # Run TypeScript type checking
bun run test:e2e     # Run Playwright end-to-end tests
bun run check:records  # Issues config + request records on a built Worker (see Errors and request records)
bun run check:visitor-errors  # No error text reaches a visitor (docs/visitor-errors.md)
bun run check:sentry          # Browser errors through /errors to a stand-in Sentry (docs/browser-errors.md)
```

### Dependency updates

Use [`bun update`](https://bun.com/docs/pm/cli/update) within the declared ranges. Keep the exact pins and the
[one-day minimum release age](https://bun.com/docs/pm/cli/install#minimum-release-age) in `bunfig.toml`.
Check the regenerated lockfile with `bun install --frozen-lockfile` and `bun audit` at all severities.

For the December 2026 refresh, check the error class allowlist above against Supabase JS 2.120.0 with
`check:records`. The versions in the original class inventory describe the packages inspected when it was written.

An override must not force a package outside the range its parent declares. As of the December 2026 refresh:

- **`seroval` and `seroval-plugins`, for TanStack only:** TanStack Router and Start declare `^1.6.7`, and the Worker
  decodes server-function input with seroval's deserializer. The Solid-based router devtools bring `solid-js`, which
  declares `~1.6.11`, so a plain `bun update` merged both onto 1.6.12, older than main's 1.8.2. Scoped overrides keep
  the four TanStack packages on the newest 1.8 release at least a day old (`~1.8.6`, plugins `~1.8.1`). That is inside
  their range, and it carries the deserializer hardening of 1.8.3, 1.8.4 and 1.8.6
  ([releases](https://github.com/lxsmnsyc/seroval/releases)). `solid-js` keeps its own 1.6 copy.

- **`undici`:** Wrangler 4.173, its Miniflare and `@cloudflare/workers-utils` 0.64 pin `undici` 8.13.1. The Cloudflare
  Vite plugin's own Wrangler 4.171 and Miniflare pin 7.30.2. Each now gets the version it declares. The root override to
  7.30.2, added on 2026-11-30 to match Miniflare's pin at the time, would have forced Wrangler's deploy onto undici 7.
- **`cross-spawn`:** ESLint 9.39.5 declares `^7.0.6`. After the pnpm migration the lock pinned it at exactly 7.0.6, so
  `bun update` could not move it. Removing and re-adding `eslint`, `@eslint/js` and `typescript-eslint` at the same
  ranges refreshed those lock entries and resolved the fixed 7.1.2.

### Code Quality
- **TypeScript**: Full type safety
- **ESLint**: Code linting (eslint 9 flat config + typescript-eslint)

### Testing Strategy

Release verification is build, typecheck, lint, and Playwright end-to-end tests. Unit tests are not part of this project.

## 📚 API Documentation

### Health and deployed commit
- `GET /api/health` returns HTTP 200 with `status`, `timestamp`, `environment`, and `version` (the full Git commit SHA), plus the same SHA in `x-commit-sha`.
- This is a cheap liveness/build-identity check, not a database or external-service check. Responses use `Cache-Control: no-store` so deploy checks do not reuse an old commit.
- Vite embeds `COMMIT_SHA` at build time, falling back to `git rev-parse HEAD` for local builds. Production and PR-preview workflows set it to the checked-out `github.sha` and label the uploaded Worker version with `Commit <SHA>` via Wrangler's [`--message`](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy). PR previews identify the tested merge commit, matching Actions checkout.
- To check locally using staging configuration: `CLOUDFLARE_ENV=staging bun run build`, then `bun run preview --host 127.0.0.1` (the build already selected staging), and `curl -i http://127.0.0.1:4173/api/health`. No secrets are needed for this endpoint.

### Content API
- `GET /api/content/videos` - List videos with filtering
- `POST /api/content/videos` - Create new video
- `PUT /api/content/videos/[id]` - Update video
- `DELETE /api/content/videos/[id]` - Delete video

### User Administration
User administration is available in the dashboard under `/users`.

### Video API
- `POST /api/video/signed-url` - Get a signed playback URL
- `POST /api/mobile/video/signed-url` - Get a signed playback URL for the mobile app
- Both endpoints return a Stream playback URL with the signed token in place of the video ID.
- `GET /api/video-processing/get-processing` - Check processing status
- `POST /api/video-processing/update-status` - Update a video's processing status; values outside `VIDEO_PROCESSING_FLOW` in `src/lib/shared/types/database.ts` return HTTP 400
- `POST /api/video-processing/sync-all` - Sync with Cloudflare. Besides statuses and missing lengths, it makes and stores the still of up to 25 published, ready videos whose `thumbnail_url` is empty (Video thumbnails, below), and reports `thumbnailsFilled`, `thumbnailsFailed` and `thumbnailsRemaining`. A set `thumbnail_url` is never overwritten, so a second press writes nothing new. The production Worker runs the same stills and lengths fill once an hour, with a budgeted status check of at most 10 processing rows ([docs/video-processing.md](docs/video-processing.md)).

### Video thumbnails
- Each video's still is made **once** and stored in the public Supabase Storage bucket `video-thumbnails` as `<video row id>.jpg`. `thumbnail_url` holds that object's public URL (`<SUPABASE_URL>/storage/v1/object/public/video-thumbnails/<id>.jpg`). Members' cards load it straight from Supabase Storage. No public request reaches this Worker or causes a Cloudflare API call.
- Stills are made only where an admin or Stream starts it:
  - **Sync Status:** published, ready rows with a Stream id and an empty `thumbnail_url`, at most 25 a press, inside a 10 s budget.
  - **Ready paths:** the Stream webhook (none is registered today, [docs/video-processing.md](docs/video-processing.md)), single-video sync, `update-status` and Sync Status's status loop make the still of the one row they mark ready, published or not. The object path is the row's UUID, so publishing later needs no extra step. The hourly run's status check makes no still itself; its still phase, later in the same run, makes the still of a published row it marked ready.
- Making one still: `generateThumbnailUrl` (one settings write and one token request on the Stream API token) gives a signed URL. The Worker fetches one fixed size (640×360, `fit=crop`, at the video's own thumbnail time) with an 8 s timeout, accepts only `image/jpeg` up to 1 MiB, uploads it (`contentType: image/jpeg`, `upsert: true`, cached for 7 days), and only then sets `thumbnail_url` where it is still null or empty.
  - If any step fails, nothing is written for that row, so the member keeps the placeholder rather than a broken image.
  - The token and the signed URL never reach a response, a log line, the stored object or its metadata.
- **API budget:** a press spends at most about 50 Cloudflare API calls (25 rows × 2), and a ready path spends 2. Cloudflare allows 1,200 per 5 minutes per user and blocks every API call, playback signing included, for 5 minutes after that. That's why no public path may spend these calls.
- **The bucket:** created on first use if missing (public, `image/jpeg` only, 1 MiB limit) through the service-role client. It is not created by a migration, because `supabase/migrations` is applied by hand (`deploy.yml` does not run it).
- **Product fact:** a still frame of every video with a still, paid ones included, can be fetched by anyone at an address made of the video's id, as its title already is.
- **Sources:**
  - [Secure your Stream](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/): a signed video's thumbnails need the token in place of the video id.
  - [Display thumbnails](https://developers.cloudflare.com/stream/viewing-videos/displaying-thumbnails/): `width`, `height`, `fit`, `time`.
  - [Stream pricing](https://developers.cloudflare.com/stream/pricing/): thumbnails are not billed delivery.
  - [Cloudflare API limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/): 1,200 per 5 minutes, then every call blocked for 5 minutes.
  - Supabase [Storage buckets](https://supabase.com/docs/guides/storage/buckets/fundamentals): a public bucket serves anyone with the URL; uploads still need access.
  - Supabase [Creating buckets](https://supabase.com/docs/guides/storage/buckets/creating-buckets) and [`createBucket`](https://supabase.com/docs/reference/javascript/storage-createbucket): `public`, `allowedMimeTypes`, `fileSizeLimit`.
  - Supabase [Standard uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads): `upsert` overwrites, `contentType`.
  - Supabase [Serving assets](https://supabase.com/docs/guides/storage/serving/downloads): the public URL and `getPublicUrl`.
  - All read 2026-11-29.

### Development Guidelines
- Follow TypeScript best practices
- Use conventional commit messages
- Maintain backwards compatibility
- Document API changes

## 📄 License

This project is proprietary software owned by Evolution Combatives. All rights reserved.

## 🆘 Support

For technical support or questions:
- Create an issue in the repository
- Contact the development team
- Review the documentation

---

**Built with ❤️ for tactical professionals and law enforcement training**
