# Router fallbacks and Stream 503 preservation (PROD-3302, PROD-3314)

## Router 404 and error fallbacks (`PROD-3302`)

Full-page 404 (`NotFound`) and route error (`DefaultCatchBoundary`) fallbacks render a single `<main id="main-content">` landmark so landmark navigation reaches recovery actions on invalid public share links (`/category/ground-control`, `/discipline/law-enforcement`, `/instructor/test`), unmatched routes, and root router errors.

When a fallback renders inside an active admin shell route (`/dashboard` or `/users`, whose `AdminLayout` already renders `<main>` around `<Outlet />`), it renders a `<div>` instead so the document never contains nested `<main>` landmarks:
- `NotFound` inspects active matches up to the current match via `useMatches()` and `useMatch({ strict: false, shouldThrow: false })`, rendering `<div>` when `/dashboard` or `/users` is an active `'success'` match in that chain.
- `DefaultCatchBoundary` inspects strictly ancestor matches above the current match so a child route error inside `AdminLayout` renders `<div>`, while an error on `/dashboard` or `/users` itself (before `AdminLayout` mounts) still renders `<main id="main-content">`.

`src/routes/__root.tsx` owns the document `<title>` through its `head({ matches })` hook and `<HeadContent />`: when any match in `matches` has `status === 'notFound'` or `_notFound === true` (covering both `throw notFound()` and unmatched paths such as `/dashboard/does-not-exist`), it emits a single `<title>Page not found — Evolution Combatives</title>` in SSR HTML and client transitions instead of `Evolution Combatives Admin`, and restores the admin title on navigation away without leaving duplicate `<title>` elements. Valid share links override the title via their own route `head` (`bun run check:share-pages`).

Recovery action buttons and links in both components use `min-h-9` with `px-4 py-2` to meet the WCAG 2.5.8 24 × 24 CSS px minimum target size while keeping WCAG AA contrast in both light and dark themes.

## Cloudflare Stream 503 error code preservation (`PROD-3314`)

`videoManagement.updateVideoSettings` refuses to proceed if Cloudflare Stream answers `requireSignedURLs !== true`, throwing `new CloudflareStreamError('Video still allows unsigned playback', 503)`. Wrapping catch blocks in `updateVideoSettings` and `generateSignedUrl` preserve HTTP `503` (`error instanceof CloudflareStreamError && error.code === 503 ? 503 : undefined`, keeping the inner error on `details`) without promoting upstream Stream `400` responses to client validation errors (`check:visitor-errors`), so downstream handlers — including `src/server/qa-video-thumbnail.ts` (`error.code === 503 ? 503 : 502`) and signed URL routes — return HTTP `503` for unsigned-playback refusals and `502` (or `500`) for non-503 upstream and network failures.

## Local verification

Build with stand-in environment variables (`VITE_POSTHOG_KEY=''`) and run `bun scripts/check-router-fallbacks-and-stream-503.mjs`, which verifies:
1. `videoManagement.updateVideoSettings` and `/api/qa-video-thumbnail` return HTTP `503` when Stream returns `requireSignedURLs: false`, and HTTP `502` on upstream HTTP `500` or network errors.
2. Raw SSR HTML (`fetch`) and no-JS Chromium on `/category/ground-control` (plus raw SSR `/dashboard/does-not-exist`) emit a single `<title>Page not found — Evolution Combatives</title>`. In hydrated Chromium and WebKit (light and dark), `/category/ground-control`, `/discipline/law-enforcement`, `/instructor/test`, and `/dashboard/does-not-exist` expose one `<main>`, one `<title>`, WCAG 2.5.8 targets `>= 24 × 24` CSS px, and 0 `axe-core` WCAG 2.2 AA violations; leaving a 404 route via `Back to home` keeps one `<title>` (`Evolution Combatives Admin`).
3. `DefaultCatchBoundary` renders one `<main>` standalone and zero nested `<main>` (`main main`) inside `AdminLayout`.

## References consulted 2026-12-15

- [TanStack Router document head management (`head` and `<HeadContent />`)](https://tanstack.com/router/latest/docs/framework/react/guide/document-head-management)
- [TanStack Router `useMatches` and error / not-found guides](https://tanstack.com/router/latest/docs/framework/react/guide/not-found-errors)
- [W3C WAI-ARIA Authoring Practices: Main Landmark](https://www.w3.org/WAI/ARIA/apg/patterns/landmarks/examples/main.html)
- [WCAG 2.2 Understanding Target Size (Minimum) (2.5.8)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
- [Cloudflare Stream: Securing your Stream (`requireSignedURLs` and `/token`)](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/)
