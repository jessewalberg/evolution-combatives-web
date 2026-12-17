# Admin shell at narrow widths

PROD-3501. The admin header and footer must fit the viewport at 320 CSS pixels
with a 16 px or a 20 px root font, in light and dark, on every route that uses
`AdminLayout` (`/dashboard/**`, `/users/**`).

## Contract

- Header controls (menu, theme, Quick actions, Notifications, user menu) never
  overlap each other and never leave the viewport.
- Strictly below 360 CSS pixels (359 px and narrower) the header wraps: the
  menu button and breadcrumb take the first row, the control cluster sits
  right-aligned on a second row. The breadcrumb gets that whole row instead of
  about 38 px.
- Strictly below 360 px the footer stacks the copyright above the status row,
  and the status items may wrap.
- The boundary is a fixed 360 px, not rem, so a browser default font size of
  20 px does not move it. From 360 px up, including 375 px and desktop, header
  and footer are the unchanged base layout.
- Known, accepted, and older than this change: with a 20 px root the base
  footer content reaches 368 px, so it overflows between 360 and 367 px. The
  script lists exactly that case as a note and nothing else.
- The shell adds no horizontal document scroll
  ([WCAG 2.2 SC 1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)).
  Overflow from page content inside `<main>` is a separate defect.

## Verify

Build against stand-ins, then measure the mounted shell in Chromium:

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/verify-admin-shell-narrow.mjs
```

The script samples 320, 359, 360, 361, 375, 400 and 1280 px in three root-font
modes: 16 px, a 20 px CSS override, and a 20 px browser default font size set
over CDP (`Page.setFontSizes`), which also scales rem media queries (24rem is
384 px at 16 and 480 px at 20, which 400 px tells apart); it fails if that
setting does not take effect. To show 375 px is unchanged, run the script in a
worktree of the base commit and diff the 375 px and desktop rows.

The script answers Supabase on loopback with an admin profile and no
subscriptions, sets the theme and root font, and compares bounding boxes. It
exits 1 on overlap, a control outside the viewport, footer content past the
viewport, or document scroll caused by the shell, at every width including 359
and 360 px. The only exemption is the known footer overflow above: a 20 px root,
360 to 367 px, footer content up to 368 px, and a document no wider than the
footer. Visual baselines are Linux only and are regenerated in CI, not locally.

Shell and page content are told apart by what is visible: a box counts only up
to the edge of every ancestor that clips it (`overflow` hidden, clip, auto or
scroll), wherever it is positioned, so a wide child inside a clipped box is not
page content and excuses nothing. This can only under-count page content, so it
makes the check stricter. Any box outside `<main>` that reaches past the
viewport fails, and an absolute one is not cut by its ancestors. A document
scroll is excused only by an unclipped element inside `<main>` (reported as
page-content overflow, not failed) or by the accepted footer overflow; a
document wider than both fails. Pseudo-elements (`::before`, `::after`) are not
boxes the script can list, so they show only through the document scroll, which
page content wider than they are can hide.
