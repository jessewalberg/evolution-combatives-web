# Public analytics control (PROD-3136)

The footer on `/login`, `/sign-up` and `/forgot-password` should give visitors a
32 CSS pixel tall button. Its label and the browser privacy notice use the theme's
foreground on an opaque surface so the page gradient cannot change their contrast.
The existing two-pixel focus outline remains visible for keyboard users.
[Consent behavior](analytics.md) stays the same, including hiding the control when the key is empty.

[V] With a stand-in key on 00b8b81, the 375 × 812 login button measured 119 × 16
in Chromium and 121.69 × 16 in WebKit. The global fallback for buttons without a
background class painted white on blue in both themes. Axe reported 4.52:1 even
though the class list specified a faded label. Axe also accepted the spacing.
Measure the box separately to enforce a full 24 × 24 target without relying on the
[WCAG 2.2 spacing exception](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).

## Reproduce locally

Run `bun scripts/check-analytics-control.mjs` from the repository root after installing
dependencies and the Playwright browsers. It rebuilds the preview with stand-ins,
serves the Worker on loopback and [blocks browser requests](https://playwright.dev/docs/network#abort-requests)
to external origins and the analytics proxy. Worker fetches cannot leave the check.

Chromium and WebKit exercise both themes and six viewport sizes from 375 × 812 to
1440 × 900. The proof checks the label, pressed state and hit area while turning
analytics off and back on. It also checks the privacy notice with Global Privacy Control.
The [axe rules](https://github.com/dequelabs/axe-core/blob/develop/doc/rule-descriptions.md)
are selected by ID because `target-size` is tagged `wcag22aa` while
[small text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
requires 4.5:1 under `wcag2aa`. Both rules must pass on the button.

## Empty key (PROD-3150)

The same command first builds with `VITE_POSTHOG_KEY=''`, then rebuilds with
`phc_standin` because [Vite replaces these values at build time](https://vite.dev/guide/env-and-mode).
In both browsers and themes, all three pages must hydrate and load the footer.
The footer imports the control after mount, so the server's empty markup alone
proves nothing. A [Playwright init script](https://playwright.dev/docs/api/class-page#page-add-init-script)
observes the control reading consent without changing the value. After React has
had a chance to paint, the DOM must contain no consent button, Analytics label
or “Analytics on” or “Analytics off” text, even on hidden elements.
The stand-in build still checks the button's 32 pixel minimum height and contrast.
