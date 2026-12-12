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
7. **One fixed preview picture (2026-12-05).** A messenger draws a shared link's preview from the page's head tags,
   and until this change the pages had `og:title` and `og:description` only, so a preview was text alone. Every share
   page now names the same picture, the gym's own logo, with fixed tags; nothing in them comes from the URL. Details
   in "The preview picture" below.

## The preview picture (decision 7)

Decided 2026-12-05 by the Projects and income builder, on the Projects thread's brief.

**The art.** `public/evolution-combatives-share.png`, served at `/evolution-combatives-share.png`. It is the app's
`assets/images/hq_clean.png` (evolution-combatives-mobile at main `8b087d5`), the logo the app shows on its splash
screen (`app.config.js`, `splash.image`, on `#000000`) and in its `Logo` component. Nothing was drawn or generated.
The one change is padding: the 820 × 820 logo, already fully opaque on black, is centered on a 1566 × 820 black
(`#000000`) canvas, 373 pixels each side, with no resizing, and its unused alpha channel and metadata dropped:

`magick hq_clean.png -alpha off -background '#000000' -gravity center -extent 1566x820 -strip PNG24:evolution-combatives-share.png`

The 820 × 820 middle of the result is the original pixel for pixel (`magick compare -metric AE`: 0). The file is a
1566 × 820 RGB PNG of 81,336 bytes.

The app's other candidates were not usable: `icon.png` and `adaptive-icon.png` (1024 × 1024) are Expo's default
placeholder grid, not the gym's art, and `evolution-combatives-splash.png` is a 1365 × 2048 JPEG photo of two people
training, portrait (most previews crop it to the middle) and a photo of identifiable people.

**Why wide, and why this size.** Sources read 2026-12-05:

| Vendor | What it asks of the image | This picture |
| --- | --- | --- |
| Open Graph protocol, https://ogp.me | `og:image` with optional `og:image:type`, `:width`, `:height`; a page with `og:image` should give `og:image:alt` | all five tags |
| Apple, TN3156 "Create rich previews for Messages" (https://developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages) | images at least 900 pixels wide; under 150 may be shown as an icon; associated resources up to 10 MB; avoid text in the image | 1566 wide; the logo's own lettering is the only text |
| Meta, "Images in link shares" (https://developers.facebook.com/documentation/sharing/webmasters/images) | minimum 200 × 200, at most 8 MB; at least 1200 × 630 for high-resolution screens, 600 × 315 for the large layout; keep near 1.91:1 to avoid cropping; `og:image:width` and `:height` let the crawler render the first share at once | 1566 × 820 is 1.91:1 |
| WhatsApp (Meta), "Link previews" (https://developers.facebook.com/documentation/business-messaging/whatsapp/link-previews/) | absolute URL; under 600 KB; at least 300 wide; width/height 4:1 or less | 81 KB, absolute, 1.91:1 |
| X, Cards: "Summary Card with Large Image" and "Summary Card" (developer.x.com/en/docs/x-for-websites/cards/overview/…; the live pages now redirect to the developer.x.com overview, so read from the Internet Archive's copies of 2026-01-12 and 2025-12-16) | large: 2:1, at least 300 × 157, at most 4096 × 4096, under 5 MB; summary: 1:1, cropped to a square | `summary_large_image`; X's 2:1 crop removes about 18 black rows top and bottom, none of the logo |
| Slack, "Unfurling links in messages" (https://docs.slack.dev/messaging/unfurling-links-in-messages) | with no app handler, Slack reads the page's Open Graph and X Card tags | the same tags |

A wide picture gets the large preview in Messages, WhatsApp and Facebook; a square logo below 900 wide gets Apple's
small one. Padding instead of resizing keeps the logo's pixels exact, and any client that crops to a square from the
middle gets exactly the original 820 × 820 logo. X advises against a site-wide logo as a card image; it is the only
picture of the gym's own that fits every page, since the pages read nothing about what was shared.

**The exact tags**, added by `shareHead()` (`src/components/share/SharePage.tsx`) after the existing ones, the same on
all four kinds:

```html
<meta property="og:image" content="https://www.evolutioncombatives.com/evolution-combatives-share.png"/>
<meta property="og:image:type" content="image/png"/>
<meta property="og:image:width" content="1566"/>
<meta property="og:image:height" content="820"/>
<meta property="og:image:alt" content="Evolution Combatives logo"/>
<meta name="twitter:card" content="summary_large_image"/>
```

**Nothing from the URL.** The image address is a fixed constant on `www.evolutioncombatives.com`, the host the app's
links use, in every stage; it is never built from the request. A staging or preview build therefore names the
production file, which exists once this change is released.

**How it is served.** Vite copies `public/` into `dist/client`, and the built `wrangler.json` serves that directory
as the Worker's static assets (`assets.directory: ../client`, no `run_worker_first`). Cloudflare answers a request
that matches an asset before the Worker runs, so `src/start.ts`'s guard never sees it, and `start.ts` does not change. `.gitignore` ignored all of `/public`, a
leftover from the app template; it now ignores everything there but this file.
Before release, production answers this path with the guard's 302 to `/login` [V 2026-12-05].

**Proof.** `bun run check:share-pages` also requires, on each of the four kinds, exactly these six tags once each,
all in the head, and no other `og:image` or `twitter:` tag anywhere in the page (it reads meta tags with double,
single or no quotes, as HTML allows). The image must answer 200 with the media type exactly `image/png`, signed out,
with no cookie and no outbound request. The file served must be `public/evolution-combatives-share.png` byte for byte
and one complete PNG (every chunk's CRC right, IHDR first, IEND last, its pixel rows inflating to what its header
states), and its PNG header's size must equal the tags. Neither the shared id, a query string added to the link, nor
the host the request came to may appear in the head. The build on main fails it.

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
