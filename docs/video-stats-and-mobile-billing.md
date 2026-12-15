**For Jesse:** The video overview covers the library, and members can resolve existing billing issues in Stripe.
**You:** Nothing right now.
**By:** No release date. This change stops at a draft PR.

## Video Library (PROD-3101)

The table and pagination keep their filtered count. For partial or filtered results,
`GET /api/content/videos` adds an unfiltered `summary` with total, published,
processing and error counts. [Supabase exact HEAD counts](https://supabase.com/docs/reference/javascript/select#querying-with-count-option)
avoid downloading the remaining rows. A complete unfiltered page already has
all the rows. Its fourth card keeps Total Views when there are no errors.
Otherwise the fourth card shows Errors, so it never reports a page's views as the library's.

## Video request order (PROD-3140)

The video list, detail and admin content handlers check the
[Supabase user](https://supabase.com/docs/reference/javascript/auth-getuser)
and profile permissions before checking IDs. Requests without a session
return 401. Users without the required permission receive 403. Admin POSTs
still need a valid CSRF token.

For authorized requests, every supplied categoryId, disciplineId or instructorId,
the video detail path ID and each single or bulk video ID must match the
hexadecimal UUID shape 8-4-4-4-12. Malformed IDs return JSON with HTTP 400
before any video query. Checking instructorId does not enable instructor filtering.
Bulk publication updates only ready rows and identifies any rows skipped.

## Mobile billing (PROD-3017)

Subscription rows, inserts and updates share the same status type, including
[Stripe’s paused status](https://docs.stripe.com/api/subscriptions/object#subscription_object-status).
For a member's past_due, unpaid or paused Stripe subscription, checkout opens
the standard portal after verifying ownership, even for the same tier.
[Portal sessions](https://docs.stripe.com/api/customer_portal/sessions/create)
make flow_data optional. [Update confirmation](https://docs.stripe.com/customer-management/portal-deep-links#subscription-update-confirm)
is a single-item plan change. We omit the entire flow for recovery and leave
available payment and invoice actions to the [portal configuration](https://docs.stripe.com/customer-management).
Active and trialing plan switches keep their existing flows. A canceled
subscription alone does not block a new checkout.

## Local proof

Generate [Worker types](https://developers.cloudflare.com/workers/languages/typescript/) with `bun run cf-typegen`.
Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`.
Run `bun scripts/check-video-stats-uuid.mjs` and `bun scripts/check-mobile-billing.mjs`.
Both run the built Worker with local stand-ins. The video check uses Chromium.
