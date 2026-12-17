# Admin shell at narrow widths

PROD-3501. The admin header and footer must fit the viewport at 320 CSS pixels
with a 16 px or a 20 px root font, in light and dark, on every route that uses
`AdminLayout` (`/dashboard/**`, `/users/**`).

## Contract

- Header controls (menu, theme, Quick actions, Notifications, user menu) never
  overlap each other and never leave the viewport.
- Below 22.5rem (360 px at a 16 px root) the header wraps: the menu button and
  breadcrumb take the first row, the control cluster sits right-aligned on a
  second row. The breadcrumb gets that whole row instead of about 38 px.
- Below 22.5rem the footer stacks the copyright above the status row, and the
  status items may wrap.
- At 22.5rem and wider, including 375 px and desktop, header and footer are
  unchanged.
- The shell adds no horizontal document scroll
  ([WCAG 2.2 SC 1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)).
  Overflow from page content inside `<main>` is a separate defect.

## Verify

Build against stand-ins, then measure the mounted shell in Chromium:

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/verify-admin-shell-narrow.mjs
```

The script answers Supabase on loopback with an admin profile and no
subscriptions, sets the theme and root font, and compares bounding boxes. It
exits 1 on overlap, a control outside the viewport, footer content past the
viewport, or document scroll caused by the shell. Visual baselines are Linux
only and are regenerated in CI, not locally.
