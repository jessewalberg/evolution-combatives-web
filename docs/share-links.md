# Share links from the app (decision record, 2026-12-02)

## Status

Decided 2026-12-02 by the Projects and income builder, carrying out option 1 of
[evolution-combatives-mobile#51](https://github.com/jessewalberg/evolution-combatives-mobile/issues/51), the option the
Bushido thread recommended to Jesse that day. Applies once Jesse merges this and the app's matching pull request.

## Context

The Bushido app shares a video, a category or an instructor as a link on `app.evolutioncombatives.com`. That host has
no DNS record, so every shared link fails, in a browser and on a phone without the app (issue #51, [V 2026-12-02]
`getent hosts app.evolutioncombatives.com` empty). This site already serves `www.evolutioncombatives.com`, and the
issue's option 1 points the links here, with no DNS change.

The app opens its own scheme, `evolutioncombatives://` (`ios/bushidoBjjApp/Info.plist`, `CFBundleURLSchemes`), and its
React Navigation linking config (`src/navigation/linking.ts` in the app) already maps these paths:

| Share page here | "Open in the app" link | The app's screen |
| --- | --- | --- |
| `/video/<id>` | `evolutioncombatives://video/<id>` | `VideoPlayer` (Home) |
| `/category/<id>` | `evolutioncombatives://category/<id>` | a category's videos (the app's pull request points this path at `CategoryVideos`) |
| `/discipline/<id>` | `evolutioncombatives://discipline/<id>` | `CategoryVideos` for the discipline |
| `/instructor/<id>` | `evolutioncombatives://instructor/<id>` | `InstructorProfile` |

The discipline page exists because the app's one reachable share button (the category screen's header) shares a
discipline when the screen was opened from a discipline card. Each page reuses a path the app already handles; none is
new to the app.

The app has no public store page: [V 2026-12-02] `https://itunes.apple.com/lookup?bundleId=com.bushidoBjjApp` and
`?id=6683309959` (the app's App Store Connect id in its `eas.json`) return `resultCount: 0`;
`https://apps.apple.com/us/app/id6683309959` and `https://play.google.com/store/apps/details?id=com.bushidoBjjApp`
answer 404.

## Decision

1. **Four public pages that read nothing.** `src/routes/video.$id.tsx`, `category.$id.tsx`, `discipline.$id.tsx` and
   `instructor.$id.tsx` render one shared component (`src/components/share/SharePage.tsx`) with fixed text per kind.
   No loader, no Supabase client, no Stream, no session, no cookie. The id from the URL goes only into the "Open in
   the app" link, encoded, and only if it is a UUID, the form of every id the app shares (the `videos`, `categories`,
   `disciplines` and `instructors` tables all key on `uuid`); anything else is the site's 404 page. A looser test
   would pass the app's own route words: `evolutioncombatives://instructor/tools` opens the app's instructor dashboard,
   and `content`, `upload`, `analytics`, `students` and `qa` open other instructor screens, never a profile (review of
   #65, 2026-12-02).
2. **"Open in the app"** is a plain link to the app's scheme (`VITE_MOBILE_APP_SCHEME`, `evolutioncombatives` in every
   stage of `wrangler.jsonc`, the same setting `/subscription-success` uses) and the same path. No automatic redirect:
   Safari shows an error dialog when no app answers a scheme, so the visitor taps it.
3. **No store link.** The page says plainly that the app is not in the App Store or on Google Play and links nothing.
   When a listing exists, add its link here.
4. **The admin stays as protected.** The only change to `src/start.ts` is four entries in `ROUTE_CONFIG.public`:
   `/video*`, `/category*`, `/discipline*`, `/instructor*`. The list's `*` matches a whole path segment (`/video` and
   `/video/…`, never `/videos` or `/video-admin`, #30), the narrowest form it offers. No admin page or API route starts
   with those segments, so every existing route meets the same guard as before; API routes authenticate themselves
   and are untouched.
5. **No new tracking.** PostHog loads only on `PUBLIC_ANALYTICS_PATHS` (`docs/analytics.md`), which does not change.
   A browser error on these pages is dropped, not reported: the browser-errors sanitizer (`routePattern` in
   `src/lib/browser-errors.ts`, `docs/browser-errors.md`) forwards errors only from the pages it names, and these
   pages are not among them. Each
   request already writes one request record (README.md, "Errors and request records"); these pages' records say
   `page_share` instead of `other`, so opened share links can be counted without any new data.
6. **Not indexed.** Each page says `noindex`: it holds nothing but a link.

## Proof

`bun run check:share-pages` (`scripts/check-share-pages.mjs`; its header says what it requires and how to build
first) runs the built Worker with every outbound request refused, and Chromium reaching only the Worker. CI runs it
without the browser, after `check:records`.

## Follow-up: universal links (not in this change)

Today a shared `https://www.evolutioncombatives.com/video/<id>` opens this page, and the visitor taps "Open in the
app". For iOS to open the app directly from the link, the app needs the Associated Domains capability
(`applinks:www.evolutioncombatives.com`) on its App ID in Jesse's Apple Developer account and in its entitlements, and
this site must serve `/.well-known/apple-app-site-association` (JSON, no redirect, over HTTPS) listing the share paths
for the app's `<team id>.com.bushidoBjjApp`. `/.well-known*` is already a public path here. Sources: Apple,
"Supporting associated domains"
(https://developer.apple.com/documentation/xcode/supporting-associated-domains) and "Allowing apps and websites to
link to your content" (https://developer.apple.com/documentation/xcode/allowing-apps-and-websites-to-link-to-your-content);
Expo, "iOS Universal Links" (https://docs.expo.dev/linking/ios-universal-links/). The app's pull request records the
same follow-up in its ADR.
