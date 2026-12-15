# Password recovery and dashboard controls

The recovery form uses the same page, card and text colors as sign-in. Breadcrumb links, the login link and the sidebar’s coming-soon labels and badges must reach 4.5:1 in each theme. [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

Once a reset link is evaluated, replace the current history entry on success or failure so that copying the address or returning to it does not expose recovery parameters. [History.replaceState](https://developer.mozilla.org/en-US/docs/Web/API/History/replaceState)

Dashboard Quick Actions use the same destinations as the route guard. Content admins see videos, categories and analytics. Support admins see users and Q&A. Super admins retain all eight shortcuts. The Worker enforces authorization on navigation.

Required inputs participate in browser validation. The dialog backdrop animates on opening and disappears with its dialog on close. [HTML required](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/required)

Build with a stand-in Supabase origin and run the local browser proof:

```sh
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-auth-contrast-inputs.mjs
```
