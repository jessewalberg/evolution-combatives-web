**For Jesse:** Every footer now shows the current year instead of "2024", and the Q&A search box shows its magnifying glass again.<br>
**You:** Nothing right now.<br>
**By:** The draft stays off production until release approval.

## PROD-3561 · Footer year

The footers on `/login`, `/sign-up`, `/forgot-password`, `/reset-password`, `/auth/confirm` and the admin layout (`src/components/layout/admin-layout.tsx`) each hard-coded "© 2024". They now render `<CopyrightYear />` from `src/components/ui/copyright-year.tsx`, so every footer agrees and no page keeps its own year.

The year is the **UTC** year, read with `getUTCFullYear()`. The Worker renders in UTC while a browser uses its own time zone, so a local-time year would disagree between the server HTML and the first client render in the last or first hours of a year. The UTC year is the same everywhere. The one remaining gap is a page whose HTML was rendered just before 00:00 UTC on 1 January and hydrated just after it. The year sits in its own `<span suppressHydrationWarning>`, so that single text node is kept as rendered instead of raising a hydration error, and the rest of the footer is still checked. The next load shows the new year.

## PROD-3633 · Q&A search icon

The Q&A search field already reserved left padding (`pl-10`) for a magnifying glass, but the glass was never visible. The route placed an absolutely positioned icon as a **sibling before** `<Input>`. `Input` wraps its `<input>` in its own `relative` box, and a positioned box later in the page paints over an earlier positioned one. The input's opaque background therefore covered the icon (white in light, `neutral-800` in dark).

The route now passes the icon through `Input`'s `leftIcon` prop. `Input` places it inside the same `relative` box as the field, ahead of the `<input>`, so it is centred on the field and drawn over it, and it adds `pl-10` itself (the route's duplicate `className="pl-10"` is gone). `Input` now marks the left icon wrapper `pointer-events-none` and `aria-hidden`, so a click on the glass still focuses the field. Only the `InputExample` demo also passes `leftIcon` to `Input`. The other search fields (users, videos, admin shell) are not changed here.

## Verification

Build with the local Supabase stand-ins, then run `bun scripts/verify-footer-year-and-qa-search-icon.mjs`. It opens the built routes in Chromium against loopback fixtures and checks the footer year on the three auth pages and an admin page, the console for hydration warnings, and the search icon's box in light and dark at 320 and 1280 px and with a 20px root.
