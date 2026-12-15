# Badge contrast and the Tailwind cascade

**For Jesse:** Status badges need readable labels in both dashboard themes.<br>
**You:** Nothing right now.<br>
**By:** Before release, review the changed dark screenshots and finish the processing labels after #101.

## PROD-3135

An unlayered inheritance rule on paragraphs, spans and divs wins over Tailwind's
layered text utilities ([Tailwind v4 cascade](https://tailwindcss.com/blog/tailwindcss-v4)).
Exempting `[data-slot="badge"]` and its descendants from that unlayered
`color: inherit` rule lets badges honor their own utility text classes while
keeping non-badge typography and dark-mode visual baselines untouched across the
rest of the application.

The exemption is `:is(p, span, div):not(:where([data-slot="badge"], [data-slot="badge"] *))`.
`:not()` takes the specificity of its most specific argument, so a bare
`[data-slot="badge"] *` would raise the rule from `(0,0,1)` to `(0,1,0)`. It
would then tie `.text-muted-foreground` and win by coming later, turning every
non-badge paragraph, span and div to `inherit`. Wrapping the arguments in
`:where()` makes them cost nothing, so the rule stays at `(0,0,1)`, identical to
`p, span, div`, and below the `(0,1,0)` text utilities.
`scripts/check-badge-contrast.mjs` asserts that non-badge `.text-muted-foreground`
elements keep the muted colour.

Pair the destructive red with white. Keep dark info and success fills, deepen
warning and light success, and use dark ink across the gold gradient. Soft and
outline badges need their own palettes without solid fills or hover colors.
Caller overrides such as the sidebar's “Soon” badge still take precedence.

## Local proof

Run `bun run cf-typegen` ([Worker types](https://developers.cloudflare.com/workers/languages/typescript/)),
then `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`
and `bun scripts/check-badge-contrast.mjs`. The check uses a loopback Worker,
fixture data and [Playwright with axe](https://playwright.dev/docs/accessibility-testing).
Check processing and user detail badges, then render every appearance on both
page and card surfaces. Compare the unrounded contrast against
[WCAG 2.2 AA, 4.5:1](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
in Chromium and WebKit. Check gradients separately because axe can skip them.

[V] Both processing fixtures show warning and error counters even at zero
(`e2e/visual/content.spec.ts` and its desktop PNGs). Review Linux CI visual
diffs before accepting new baselines. Monitor label colors remain behind #101.
