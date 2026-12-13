# What a visitor sees when something fails

A visitor (an admin in the browser, a member's phone app, anyone calling an API route) never receives the text an
error carries: its message, stack, a `name` computed at run time, its `cause`, or its own properties. That holds for
every byte of every answer: the page's markup, a hidden toggle, inline scripts and the dehydrated state,
server-function answers and API JSON. The error stays whole on the server, in its log line and its request record
(README.md, "Errors and request records"); only the copy that would leave the server is replaced. Ported from
jessewalberg.com #134 (its `docs/visitor-errors.md`), adapted to this app.

## What a visitor sees

| What failed | The answer | Status |
| --- | --- | --- |
| A page: a loader or `beforeLoad` throws, or a component throws while rendering | The error page (`src/components/router/DefaultCatchBoundary.tsx`): "Something went wrong", "This page could not load. Try again, or go back home.", a **Try again** button and a **Back home** link. No "Show Error" control. | Unchanged: 500 for a failed loader, 200 for a component that throws (React recovers on the client) |
| A server function | Its serialized error is a fixed `Error("Something went wrong")`; the page then shows the error page. This app has no server function today. | Unchanged (Start answers 200 with the serialized error) |
| An API route (`src/routes/api/…`, handlers in `src/server/…`) | The handler's own fixed text (`{ "success": false, "error": "Failed to fetch category" }`), or a message written in the code and marked with `shown()` (below). A throw outside a handler's catch is the boundary's `{ "error": "Internal server error" }` (`src/server/observability.ts`). | Unchanged |
| Sign-up, sign-in or a password change refused by Supabase Auth | Fixed text for each error code we can name (`src/lib/auth-error-text.ts`), otherwise one fixed sentence. | Unchanged |
| A missing page, a redirect, a page or answer where nothing fails | Exactly as before. | Unchanged |

### Messages written in the code

An answer carries an error's message only when the error was marked with `shown()` where it was thrown
(`src/lib/shown-error.ts`); `shownText(error, fallback)` answers that message, and anything else as the
handler's fixed fallback. `bun scripts/check-visitor-errors.mjs` fails on a `shown()` whose message is not a string
literal, and on a `.message` read in a handler that is not a test (`.includes(…)`), a thrown Error or
`handleSupabaseError`'s fixed text. The marked messages:

- `Invalid video ID format` (400), from `src/services/cloudflare-stream.ts` (`Video signing keys not configured.` (503) went
  with the signing-key check on 2026-12-12). The phone app's video request shows the `error` field in its own error
  (`evolution-combatives-mobile` `src/services/cloudflareStreamService.ts`), and its retry rule reads the status.
- `Cannot delete discipline with existing categories. …` and `Cannot delete category with existing videos. …`
  (`src/services/content.ts`), shown by the admin's toasts.
- The still steps' failures in Sync Status (`src/lib/video-thumbnail.ts`).
- `Video is already processed successfully`, when the admin retries a video Stream already finished
  (`retryProcessing` in `src/services/cloudflare-stream.ts`), shown by the processing page's toast. Its own
  `catch` wraps every failure in a new error naming the step; it passes a `shown()` error through as it is
  (`isShown`), so the fixed message survives the wrap and Stream's text does not.
- `handleSupabaseError`'s messages (`src/lib/shared/utils/supabase-errors.ts`), now always from its fixed table:
  its fallbacks no longer return the library's message, in development either.

A message crosses a wrapper only that way: a service that wraps a failure in its own error passes a `shown()`
error through, or the handler's fallback answers. Searched 2026-11-30 for others the wraps swallow: the
thumbnail steps and the two "Cannot delete … with existing …" messages are thrown straight to their handler and
reach the admin; Sync Status's bucket failure answers its own fixed "Video stills were not made". Two are left
to the fallback on purpose: `Video still allows unsigned playback` (`updateVideoSettings`) reaches only the
preview pages, which log a signing failure and show nothing, and passing it through would turn its 500 into the
503 it was thrown with; and `Failed to reorder N items` carries a count, so the reorder toast now reads "Failed to
reorder categories". The services' other wraps (`Failed to check videos: …` and the like) carried Supabase's
or Stream's text and now answer the handler's step.

The API route answers these messages itself, as JSON; the serialization adapter (below) never sees them. A server
function that wanted to show such a message would return it as data (a fixed status object), since every `Error`
it throws leaves as `Something went wrong`. This app has no server function.

The phone app (`evolution-combatives-mobile` main, read 2026-11-30) reads `success`, `data`, the status and the
top-level `error` of `/api/mobile/video/signed-url`, `/api/video/signed-url` and
`/api/mobile/subscriptions/create-checkout`, and looks for `CSRF` in a 403's `error` (`src/services/csrf.ts`). It
never branches on `details` or `message`, though it logs the whole answer and sends it to its Sentry as context
(`src/services/subscription.ts`). Every `error` it can receive was already fixed text and is unchanged; only the
`details` that carried Stripe's or Stream's message are now fixed (`Unknown error`, and the field names of an
invalid checkout request).

### Supabase Auth's refusals

Supabase's [Auth error codes](https://supabase.com/docs/guides/auth/debugging/error-codes) page (read 2026-11-30)
says to "always use `error.code` and `error.name` to identify errors, not string matching on error messages". The
codes mapped to fixed text: `user_already_exists`, `email_exists`, `weak_password`, `email_address_invalid`,
`over_email_send_rate_limit`, `over_request_rate_limit`, `signup_disabled`, `email_provider_disabled`,
`invalid_credentials`, `email_not_confirmed`, `same_password` (names checked against the installed
`@supabase/auth-js` 2.112.2). `/api/auth/sign-up` and the sign-up, sign-in and reset-password pages use them (the
pages call Supabase from the browser, so its text was never this server's, but they showed it); the email
confirmation page shows its own fixed fallbacks, and the login API already answered fixed text.

## Where an error's text left the server before (TanStack, installed versions)

The December refresh uses React Router 1.171.0, React Start 1.170.1 and Supabase JS 2.120.0.
Run `bun run check:visitor-errors` against the new build to exercise the error paths below.

Original investigation, read 2026-11-30 in `node_modules`: `@tanstack/react-router` 1.170.41, `@tanstack/router-core` 1.171.34,
`@tanstack/react-start` 1.168.60, `@tanstack/start-server-core` 1.169.39, `@tanstack/start-client-core`
1.170.34, `seroval` 1.8.1.

1. **The error page.** `DefaultCatchBoundary` rendered TanStack's `ErrorComponent`
   (`react-router/dist/esm/CatchBoundary.js`, line 41): `useState(process.env.NODE_ENV !== "production")` hides
   `error.message` behind a "Show Error" button in production, one click away.
2. **The page's dehydrated state.** `dehydrateMatch()` (`router-core/dist/esm/ssr/ssr-server.js`, lines 14 to 27)
   copies `match.error` into each dehydrated match, and the stream writes it into an inline script. Errors are
   written by `ShallowErrorPlugin` (`router-core/dist/esm/ssr/serializer/ShallowErrorPlugin.js`, line 14), which
   keeps only `message`; a thrown plain object or string was written whole. An `Error` inside loader data travels
   the same way.
3. **Server-function answers.** `server-functions-handler.js` (`start-server-core`, lines 89 to 93) serializes a
   thrown error with `toCrossJSONAsync` and the same plugins.
4. **The app's own API answers.** Forty places in 20 handler files put `error.message` in their JSON
   (Supabase, Stripe and Cloudflare Stream text, and `handleSupabaseError`'s pass-through of it), sign-up and
   logout among them; Stream's `errorReasonText` was answered by the upload status. A Supabase query error
   (`PostgrestError`) is not an `Error` instance in postgrest-js 2.112.2, so the many `throw queryError` paths
   already answered their fallback.

Measured on the base (`t3/log-text-out` 4eddcab2d3bd, main 9807e1bd2509 plus #57) with planted faults
(`bun scripts/check-visitor-errors.mjs`, 2026-11-30): 147 failures, among them the loader's message in the
inline scripts, behind "Show Error", in the console and in the server function's JSON; the planted Supabase,
Stream and Stripe text in the sign-up, logout, upload, signed-URL (admin and phone) and checkout answers.

## The design

- **`visitorErrorAdapter`** (`src/lib/visitor-error.ts`), registered in `src/start.ts` as Start's
  `serializationAdapters`. Start makes it a Seroval plugin that runs before TanStack's own
  (`ssr-server.js` lines 247 and 248; `createStartHandler.js` lines 295 to 320). Its `test` matches every `Error`
  anywhere in the serialized value; `toSerializable` returns `0`, so nothing of the error is read, and the browser
  rebuilds `Error("Something went wrong")`. Redirects (a `Response`) and `notFound()` are not `Error`s.
- **`guardRouteErrors(router)`** (called in `src/router.tsx`): router-core hands a route's failure to that route's
  `options.onError` and keeps what it throws (`load-server.js` lines 35 to 37, `load-client.js` lines 93 to 95).
  Every route gets an `onError` that runs its own, then turns a value that is not an `Error` into the fixed one.
- **`visitorFailures`**, a global function middleware (`functionMiddleware` in `src/start.ts`): what a server
  function throws reaches it from `next()` (`start-client-core/dist/esm/createServerFn.js` lines 107 to 138); an
  `Error`, a `Response` or a `notFound()` is rethrown as it is, anything else as the fixed `Error`.
- **The error page**, `DefaultCatchBoundary`, the router's `defaultErrorComponent` and the root route's
  `errorComponent`: fixed words in the admin's own styles, **Try again** (`router.invalidate()`) and **Back home**.
  It never renders the error; it still logs it, which on the server is reduced to classes and code locations.
- **Lint:** ESLint's `no-throw-literal` (in `eslint.config.mjs`) refuses a thrown literal in the app's code.

## Thrown values are errors; returned values are data

Whatever a loader, `beforeLoad` or server function throws is an error and leaves as the fixed `Error`. Whatever
they return is data and is sent as it is, except that an `Error` inside it is still replaced. So never return a
caught failure or text taken from one, and a deferred promise in loader data must reject with an `Error`.

## Also in this change

- **Issue #30.** `isPublicRoute` (`src/start.ts`) matched a wildcard such as `/assets*` with a bare `startsWith`,
  so a future `/assets-admin` would have been public. A wildcard now covers its prefix and what follows a `/`.
  The check requests `/assets-x`, `/ingest-x` and `/.well-known-x` (now sent to sign in; before, a public 404) and
  compares `/assets/…`, `/ingest/…` and `/.well-known/…` with the base byte for byte.
- **PostHog** started after paint with `capture_exceptions: true`, which recorded uncaught browser exceptions and
  unhandled rejections, message and stack included. Since 2026-11-30 (`docs/analytics.md`) its own exception capture
  is off: signed-in pages send nothing, and the public pages send `$exception` only as a class label and the fixed
  text `Something went wrong`.

## Limits

- **Stored text is not an answer.** The Stream webhook still stores the error's message in its `webhook_logs` row
  and Stream's `errorReasonText` in admin notifications; admin pages that query Supabase from the browser show its
  messages in toasts. Neither passes through this server's answers.
- **The browser console** shows React's report of what an error boundary caught: the fixed `Error`, or the
  browser's own error.
- A route that sets its own `errorComponent` must not render `error.message`; today only the root sets one, and it
  is `DefaultCatchBoundary`.

## How to check

```sh
TMPDIR=/var/tmp/<somewhere> bun scripts/check-visitor-errors.mjs
```

It copies the working tree into `TMPDIR`, plants faults (a loader, `beforeLoad`, a deferred rejection, a server
function, a server route and a component, throwing an `Error`, a plain object or a string, and an `Error` in loader
data), builds the copy for the preview stage with Supabase at `supabase.invalid`, points Stream and Stripe at
`.invalid` hosts in the built code, and runs it in local workerd. Supabase, Stream and Stripe are answered inside
the process with planted text; every other outbound request is refused. It then calls the real API handlers above,
loads the planted pages in Chromium (which reaches only the Worker), and searches every answer, the visible text
before and after any "Show Error" control, and the console. It also checks the statuses against the base, the
fixed texts and the kept messages, that **Try again** recovers once the failure clears, that **Back home** leaves
the error page, that the error page hydrates cleanly, and #30. `VISITOR_ERRORS_SNAPSHOT=<dir>` writes normalized
answers of 19 requests where nothing fails, to compare two commits; `VISITOR_ERRORS_REMOVE=adapter|wrapper|
middleware|page` removes that part of the rule from the copy, and the run must then fail.
