**For Jesse:** The billing return page fits small phones at large text sizes, and avatars announce a proper name to screen readers.
**You:** Nothing right now.
**By:** These changes stay in review until release.

## Cancel page reflow and avatar names

PROD-3512 covers the support email on the billing return page. PROD-3515 covers the avatar name that axe rejected on member details and the admin shell.

- At 320 by 812 CSS pixels with a 20px root font (125% text), the page must not scroll sideways ([WCAG 2.2 AA 1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)). The `mailto:` link breaks anywhere inside the address and the card may shrink to the screen. The 16px look stays the same.
- A plain avatar is an image with a name, using `alt`, then `Avatar for` plus the name, then `Avatar`. An interactive avatar stays a button. Status and role badges join the name instead of carrying their own label, and initials and icons are hidden from assistive tech ([aria-prohibited-attr](https://dequeuniversity.com/rules/axe/4.10/aria-prohibited-attr), [role-img-alt](https://dequeuniversity.com/rules/axe/4.10/role-img-alt)).
- Run [Playwright accessibility checks](https://playwright.dev/docs/accessibility-testing) against the built Worker with stand-in records. Check `/subscription-cancel` at 320, 375 and 1440 wide in both themes, then member `00000000-0000-4000-8000-000000000002`.

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/verify-cancel-reflow-and-avatar-aria.mjs
```

See [axe-core rules](https://github.com/dequelabs/axe-core/blob/develop/doc/rule-descriptions.md) and [Playwright release notes](https://playwright.dev/docs/release-notes) for tooling changes.
