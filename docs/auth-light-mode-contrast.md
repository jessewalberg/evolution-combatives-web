# Auth pages light-mode muted text contrast

Public authentication routes (`/login`, `/forgot-password`, `/sign-up`, and
`/reset-password`) render muted subtitles and helper copy using
`text-muted-foreground` (`--muted-foreground` in `src/styles/app.css`) over a
layered light-mode background (`bg-gradient-to-br from-muted/50 via-background
to-muted/30` and a subtle radial blue tint) as well as `bg-muted` surfaces.

Under [W3C WCAG 2.2 SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html),
normal text requires a contrast ratio of at least `4.5:1` against its rendered
background. The previous light-mode `:root` value `100 116 139` (`#64748B`)
dropped below `4.5:1` over the light-mode auth gradients (`4.35:1`–`4.43:1`) and
over solid `bg-muted` (`#F1F5F9`, `4.34:1`).

Setting `:root` `--muted-foreground` to `71 85 105` (`#475569`, slate-600)
raises light-mode muted text contrast to `7.58:1` on `#FFFFFF`, `6.92:1` on
`#F1F5F9` (`bg-muted`), and `>= 6.7:1` against the rendered light-mode auth
subtitle gradients. Dark-mode `.dark` and `[data-theme="dark"]` tokens stay
unchanged (`148 163 184`), keeping dark-mode contrast above `7.5:1` and
preserving existing dark-mode visual snapshots.

## Local verification

Build with a stand-in Supabase origin and run the real-browser contrast check
across Chromium and WebKit in both `light` and `dark` themes at all six
viewports (`375x812`, `390x844`, `768x1024`, `1024x768`, `1280x800`,
`1440x900`):

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/verify-auth-light-contrast.mjs
```

The verifier runs `axe-core` (`color-contrast`), samples rendered background
gradient pixels around the `"Admin Dashboard"` subtitle and tagline against
computed text color (`>= 4.5:1`), and checks for zero horizontal overflow.
