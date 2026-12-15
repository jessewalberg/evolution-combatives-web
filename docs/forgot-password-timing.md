**For Jesse:** Valid reset requests share a 350 ms minimum response time.<br>
**You:** Nothing right now.<br>
**By:** No deadline. The change stays in draft pending review.

# Password reset timing

[OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html#forgot-password-request)
recommends consistent replies and response times for existing and absent accounts.
[Supabase Auth](https://supabase.com/docs/guides/auth/passwords) conceals account
existence in its reset response. Our Worker also checks the admin role before
calling Auth, so the Worker needs to account for the time spent on both calls.

For PROD-3145, start the clock after validation and trusted redirect selection.
Count profile lookup and any email dispatch toward the same 350 ms minimum.
Missing profiles, members, lookup errors and accepted or refused admin resets all
get the same HTTP 200 JSON. Only an exact admin match can trigger email.
Invalid input, unsupported methods and configuration errors skip the wait.

The minimum adds latency to fast requests. Slower operations can still take
longer and remain distinguishable. Return as soon as they finish.
[Workers clocks](https://developers.cloudflare.com/workers/runtime-apis/performance/)
advance after I/O in production, so measure across the awaited calls.

## Local verification

Run with installed dependencies and local stand-ins only.

```sh
bun run cf-typegen
VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build
bun scripts/check-forgot-password-timing.mjs
```

The [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/get-started/)
check exercises the built Worker with its CSRF cookie and token. After warm-up,
five interleaved rounds must each take at least 340 ms per valid request
(10 ms tolerance), with admin and unknown medians less than 60 ms apart.
It also checks the reset recipient and redirect, plus prompt 400 and 405 replies.
