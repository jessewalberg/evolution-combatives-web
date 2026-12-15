# Stripe reconciliation for a customer with one owner

PROD-3185 covers subscriptions that lack `metadata.userId`. The webhook can
still identify the member when exactly one row in `stripe_customers` links
that customer to the member. A shared or unknown customer cannot establish
ownership this way.

The webhook [lists subscriptions](https://docs.stripe.com/api/subscriptions/list)
with `status=all` and [searches by member metadata](https://docs.stripe.com/api/subscriptions/search).
Stripe warns that search can lag behind writes. Search can discover another
customer, but the customer list must confirm the subscription before it counts.
See also the [Stripe API changelog](https://docs.stripe.com/changelog).

An empty search is expected when every accepted subscription comes from a
sole-owner link. In that case, requiring a search hit would cause the webhook
to return HTTP 500 on every cancellation. With no current subscription left,
apply the selected status and set the Stripe tier to `none`.

Keep retrying a downgrade if the snapshot fails, search returns an unconfirmed
subscription, or the list contains a member-tagged subscription and search
misses every such subscription. An empty list of accepted subscriptions
provides no basis for a downgrade.

## Local verification

Run `bun scripts/check-stripe-sole-owner-reconcile.mjs`. It exercises the
webhook reconciler with synthetic Stripe and database adapters. Check for one
write of `none` for each of `canceled`, `past_due`, `paused`, and `unpaid`,
a mapped paid tier for `active` and `trialing`, and no writes for ambiguous
ownership or incomplete snapshots.
