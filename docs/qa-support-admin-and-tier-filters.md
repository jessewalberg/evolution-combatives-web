# Q&A admin access and tier filters

## PROD-3464

[Worker route access](../src/start.ts) permits `support_admin` on `/qa*` and
`super_admin` on every admin route. The [browser](../src/hooks/useAuth.ts) and
[API](../src/lib/api-auth.ts) permission maps should grant both roles `qa.read`
and `qa.write` so they can answer questions from the list and detail pages.
Content admins retain no Q&A access. Support admins gain no analytics access
or permission to edit users or content.

## PROD-3465

The [profile constraint](../supabase/migrations/20260808000001_align_production_schema_drift.sql)
allows `none`, `tier1`, `tier2`, and `tier3` in `profiles.subscription_tier`.
Use those values for filters and the [shared monthly prices](../src/lib/shared/constants/subscriptionTiers.ts)
for paid options. Both pages show the same tier labels and badge colors.

For older rows, treat `basic` and `beginner` as Tier 1, `intermediate` as Tier 2,
and `advanced` as Tier 3. Missing or unrecognized values appear under None.
This display mapping leaves stored entitlements unchanged.
