# Evolution Combatives Admin - Cloudflare Workers Go-Live Checklist

This checklist documents all steps required to deploy the Evolution Combatives admin dashboard from Vercel to Cloudflare Workers.

## Environments

| Environment | Worker Name | Supabase Project | Stripe Mode | Purpose |
|-------------|-------------|------------------|-------------|---------|
| **Production** | `evolution-combatives-admin` | `bxpxpkiubjbcmgsnfpvp` (live, shared with mobile app) | Live | Production traffic on apex and www |
| **Staging** | `evolution-combatives-admin-staging` | `hknjeztslvbenmlaqfqa` (non-production) | Test | Manual testing, demo |
| **PR Preview** | `evolution-combatives-admin-preview` | `hknjeztslvbenmlaqfqa` (non-production) | Test | Per-PR preview versions |

**Important**: Staging and PR previews never touch production data. They use a completely separate Supabase project with Stripe test-mode keys.

---

## Production Domain (Confirmed)

- **Apex**: `evolutioncombatives.com`
- **WWW**: `www.evolutioncombatives.com`
- **Public access**: The production domain is the customer-facing site and is publicly accessible. Cloudflare Access is not applied to production.
- Production uses Worker custom domains on both hostnames. `www` is served directly. Do not add a www→apex redirect: the mobile app POSTs to `https://www.evolutioncombatives.com/api/mobile/*`, and Stripe treats a redirect as a failed delivery.

---

## Pre-Deployment Prerequisites

### 0. Verify Production Stripe Prices

The production environment in `wrangler.jsonc` has live-mode price IDs for Beginner, Intermediate, and Advanced. Before the production deploy, confirm that each ID belongs to the intended live Stripe product. Requests to `evolutioncombatives.com` and `www.evolutioncombatives.com`, including `/api/health`, return HTTP 500 if any price ID is unset or still a `PLACEHOLDER_` value. These are config vars, not secrets.

`STRIPE_PUBLISHABLE_KEY` is still `"update"` and is unused. Web checkout was removed. It is not a launch blocker.

Staging and preview environments already have test-mode price ids configured.

---

### 1. Cloudflare Account Configuration

#### Required: Two Account-Owned API Tokens (Per-Worker)
Create two account-owned API tokens, each limited to one Worker:

**Preview Token** (for `evolution-combatives-admin-preview`):
1. Cloudflare Dashboard → Manage Account → Account API Tokens → Create Token
2. Use **Custom token** template
3. Permissions: **Workers** with scope **Specified Workers** limited to `evolution-combatives-admin-preview`, role **Editor**
4. Store as GitHub Environment secret `CLOUDFLARE_API_TOKEN` in the **Preview** environment
5. Store `CLOUDFLARE_ACCOUNT_ID` (`6b13f76a2d42fd29437154c35fa8a0c9`) in the **Preview** environment

**Production Token** (for `evolution-combatives-admin`):
1. Create a separate account-owned token following the same steps
2. Scope **Specified Workers** limited to `evolution-combatives-admin`, role **Editor**
3. Store as GitHub Environment secret `CLOUDFLARE_API_TOKEN` in the **Production** environment
4. Store `CLOUDFLARE_ACCOUNT_ID` in the **Production** environment

**Note**: These tokens have Workers > Specified Workers > Editor scope and cannot attach custom domains. The production deploy that attached the apex and www custom domains used the temporary token in section 6. If a deploy fails on an account-level lookup, add **Workers** → **All Workers** → **Metadata Read-Only** to the token rather than widening Editor scope.

#### Account ID
- **Value**: `6b13f76a2d42fd29437154c35fa8a0c9` (already configured)
- **Where it's used**: `wrangler.jsonc` top-level `account_id`
- Store as `CLOUDFLARE_ACCOUNT_ID` in both **Preview** and **Production** GitHub environments

#### Worker Names (already configured)
- **Production**: `evolution-combatives-admin`
- **Staging**: `evolution-combatives-admin-staging`
- **Preview**: `evolution-combatives-admin-preview`

---

## 2. GitHub Secrets

### GitHub Environments
Create two GitHub Environments: `production` and `preview`

### Required Reviewers (Production Protection)
- [ ] **Enable required reviewers** for the `production` GitHub environment:
  1. Go to repo **Settings → Environments → production**
  2. Check **Required reviewers**
  3. Add designated reviewer(s) who must approve production deployments
  4. This ensures production deploys require explicit human approval before running

### Production Environment Secrets
| Secret Name | Where to Get Value | Purpose |
|-------------|-------------------|---------|
| `CLOUDFLARE_API_TOKEN` | Account-owned token for `evolution-combatives-admin` (see Section 1) | Deploy production Worker |
| `CLOUDFLARE_ACCOUNT_ID` | `6b13f76a2d42fd29437154c35fa8a0c9` | Worker deployment |

### Preview Environment Secrets
The Preview environment is used by both the preview deploy workflow and E2E tests.

**Deploy secrets:**
| Secret Name | Where to Get Value | Purpose |
|-------------|-------------------|---------|
| `CLOUDFLARE_API_TOKEN` | Account-owned token for `evolution-combatives-admin-preview` (see Section 1) | Deploy preview Worker |
| `CLOUDFLARE_ACCOUNT_ID` | `6b13f76a2d42fd29437154c35fa8a0c9` | Worker deployment |

**E2E inputs for the non-production suite**
| Secret Name | Where to Get Value | Purpose |
|-------------|-------------------|---------|
| `VITE_SUPABASE_URL` | Non-production Supabase project URL | E2E test database |
| `VITE_SUPABASE_ANON_KEY` | Non-production Supabase anon key | E2E test auth |
| `SUPABASE_SERVICE_ROLE_KEY` | Non-production Supabase service role key | E2E test cleanup |
| `VITE_MOBILE_APP_SCHEME` | `evolutioncombatives` | E2E test deep links |
| `VITE_APP_URL` | Preview Worker URL | E2E test base URL |
| `E2E_ADMIN_EMAIL` | E2E test admin user email | E2E test login |
| `E2E_ADMIN_PASSWORD` | E2E test admin user password | E2E test login |
| `CF_ACCESS_CLIENT_ID` | Zero Trust → Service Tokens | E2E access to Access-protected URLs |
| `CF_ACCESS_CLIENT_SECRET` | Zero Trust → Service Tokens | E2E access to Access-protected URLs |

The [Playwright workflow](../e2e/README.md#why-stripe-credentials-are-unnecessary) supplies inert Stripe keys, three local price placeholders and dummy Stream and admin addresses. Do not provision those seven inputs as E2E secrets. Deployed Worker credentials are managed separately. Before retiring a repository copy, check every active workflow and confirm the changes have landed and passed CI.

---

## 3. Worker Secrets (via wrangler secret)

These secrets must be set on each Worker environment. Run these commands:

### Production Secrets
```bash
# Supabase (get from Supabase Dashboard → Settings → API)
wrangler secret put SUPABASE_SERVICE_ROLE_KEY

# Stripe (get from Stripe Dashboard → Developers → API keys)
wrangler secret put STRIPE_SECRET_KEY
wrangler secret put STRIPE_WEBHOOK_SECRET  # After creating webhook endpoint

# Cloudflare Stream (get from Stream → Settings → API)
wrangler secret put CLOUDFLARE_API_TOKEN
wrangler secret put CLOUDFLARE_STREAM_WEBHOOK_SECRET   # After creating webhook endpoint
```

### Staging Secrets
```bash
wrangler secret put --env staging SUPABASE_SERVICE_ROLE_KEY
wrangler secret put --env staging STRIPE_SECRET_KEY
wrangler secret put --env staging STRIPE_WEBHOOK_SECRET
wrangler secret put --env staging CLOUDFLARE_API_TOKEN
wrangler secret put --env staging CLOUDFLARE_STREAM_WEBHOOK_SECRET
```

---

## 4. Cloudflare Stream Signed URLs (Required)

Cloudflare's `/token` endpoint signs each token itself, so no Stream signing key is needed ([Secure your Stream](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/), read 2026-12-12: recommended below 1,000 tokens a day; past that, sign locally with a signing key). Until 2026-12-12 the code refused every token when `CLOUDFLARE_STREAM_SIGNING_KEY_ID` and `CLOUDFLARE_STREAM_SIGNING_KEY` were unset, although it never used them; production has neither, so stills, admin previews and the phone app's signed URLs all answered 503. That check is gone.

Admin previews and Stream thumbnails use short-lived URLs with the signed JWT in place of the video ID. A thumbnail URL is a playback bearer token, so only admins with `content.read` receive one. Q&A pages load linked video stills through the authenticated same-origin `/api/qa-video-thumbnail` image route; that route returns image bytes without exposing the Stream URL or token to support admins. The member app's cards never get a token, and no public request causes a Stream or Cloudflare API call. Each video's still is made once, by Sync Status or by the path that marks an upload ready, and stored in the public Supabase Storage bucket `video-thumbnails`. `thumbnail_url` points at that object (README, Video thumbnails). This matters because Cloudflare blocks every API call, playback signing included, for 5 minutes once 1,200 calls in 5 minutes are exceeded. After the release that adds this, press Sync Status until it reports no thumbnails remaining (25 a press). The first press creates the bucket if it is missing.

- [ ] Before cutover, inventory every production Stream video and set `requireSignedURLs` to `true` for each one. Verify that an unsigned playback URL is denied for every video; changing the Worker alone does not make previously public videos private.

### Separate Cloudflare Account for Non-Production Stream (Required)
- [ ] Staging and preview use Cloudflare Stream in a **separate Cloudflare account** (a different account ID) from production. A second Stream library, API token, or signing key inside the production Cloudflare account does not satisfy this item.
  - Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_CUSTOMER_SUBDOMAIN` in `wrangler.jsonc` `env.staging` and `env.preview` to the non-production account's values.
  - The checked-in values are placeholders. Stream operations fail until both are replaced with that separate account's values.
  - Create the staging/preview `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_STREAM_WEBHOOK_SECRET` in the non-production account and set them with `wrangler secret put --env staging` / `--env preview`.
  - Upload test videos to the non-production account only.

### Pre-Cutover Steps

1. **No signing key.** Tokens come from Stream's `/token` endpoint on `CLOUDFLARE_API_TOKEN` (above); there is nothing to create or set.

2. **Mobile playback test against staging (must pass before DNS cutover).** Using a mobile build pointed at the staging Worker, sign in as a paid test user and play a paid video (a signed URL is issued and plays). Then confirm an unpaid user is denied. The mobile app and the Workers API must agree on which video identifier is sent.

Paid playback needs only `CLOUDFLARE_API_TOKEN`: the Worker calls Stream's `/token` API and never signs a token itself. Until 2026-12-12 a check also demanded a signing key id and PEM that nothing used.

---

## 5. Supabase Auth Configuration

Update redirect URL settings in Supabase Dashboard → Authentication → URL Configuration for each project.

### Production Project (`bxpxpkiubjbcmgsnfpvp`)

**Site URL**: `https://evolutioncombatives.com` (no change needed)

**Redirect URLs** — add these:
```
https://evolutioncombatives.com/**
https://www.evolutioncombatives.com/**
```

Note: The production `workers.dev` URL is not needed because production has `workers_dev: false` in wrangler.jsonc.

### Staging/Preview Project (`hknjeztslvbenmlaqfqa`)

**Site URL**: `https://evolution-combatives-admin-staging.jesse-6b1.workers.dev`

**Redirect URLs** — add these:
```
https://evolution-combatives-admin-staging.jesse-6b1.workers.dev/**
https://evolution-combatives-admin-preview.jesse-6b1.workers.dev/**
https://*-evolution-combatives-admin-preview.jesse-6b1.workers.dev/**
```

The wildcard with hyphen covers all PR preview version URLs (e.g., `<id>-evolution-combatives-admin-preview...`).

---

## 6. Production deploy (single release)

Vercel stays disabled. This release is the cutover: squash-merge once, approve the Production deploy once. The top-level `wrangler.jsonc` routes attach both hostnames:

```jsonc
"routes": [
    { "pattern": "evolutioncombatives.com", "custom_domain": true },
    { "pattern": "www.evolutioncombatives.com", "custom_domain": true }
]
```

Staging and preview set `routes: []` and do not inherit them. `www` is served directly. Do not add a redirect from www to the apex.

### Before approving the deploy

1. Verify the production Stripe prices in section 0.
2. Apply pending production Supabase migrations in order, including `20260808000003_fix_stripe_subscription_columns.sql`, `20261012000000_reconcile_stripe_entitlement.sql`, `20261012100000_protect_manual_tier.sql`, and `20261012110000_record_stripe_customer.sql`. Confirm `subscriptions.stripe_subscription_id` is unique, `(user_id, platform)` is unique, members cannot update `profiles.manual_tier`, and only `service_role` can execute `record_stripe_customer`. `deploy.yml` does not apply migrations. Do not approve the deploy while this schema is missing.
3. Set the Worker secrets in section 3.
4. DNS for the apex and `www` was set up by the 2026-11-13 production deploy, which attached both custom domains. No DNS changes are needed for these existing attachments.
5. Ensure the production deploy token in the Production GitHub environment keeps **Zone** → **Workers Routes** → **Read** for the `evolutioncombatives.com` zone, including after restoring the per-Worker token.

Then merge and approve the deploy. After it succeeds, restore the per-Worker production token from section 1 and delete the temporary token.

### Deploy token

The per-Worker token from section 1 cannot attach custom domains. For the deploy that attached them, a temporary account-owned token could be created via Manage Account → Account API Tokens with:

- **Workers** → **All Workers** → **Editor**
- **Zone** → **Workers Routes** → **Edit** limited to the `evolutioncombatives.com` zone

Store it as `CLOUDFLARE_API_TOKEN` in the **Production** GitHub environment for this deploy only.

---

## 8. Stripe Webhook Configuration

### Check for Existing Endpoint (Recommended)

The domain `evolutioncombatives.com` is not changing, so a live-mode webhook endpoint may already exist from the Vercel deployment:

1. Go to **Stripe Dashboard → Developers → Webhooks**
2. Look for an existing endpoint at `https://evolutioncombatives.com/api/webhooks/stripe`
3. **If it exists**: Reuse it and its existing signing secret (set as `STRIPE_WEBHOOK_SECRET`)
4. **If it doesn't exist**: Create a new endpoint (see below)

**Do not create a duplicate endpoint** — this would cause double-delivery of webhook events.

### Create New Webhook Endpoint (Only If None Exists)
1. Go to Stripe Dashboard → Developers → Webhooks
2. Add endpoint: `https://evolutioncombatives.com/api/webhooks/stripe`
3. Select the subscription and checkout events needed for the app
4. Copy the webhook signing secret → Set as `STRIPE_WEBHOOK_SECRET`

### API version and retries

Record the existing endpoint's URL (apex or www; both are served), its API version, whether it is enabled, and the date of the earliest failed delivery. Do not create a second endpoint.

API version `2025-03-31.basil` and later removed subscription-level `current_period_start` / `current_period_end` and moved `invoice.subscription` under `parent`. The handler reads period fields from the subscription item when the top-level fields are missing, and reads the invoice subscription from `parent.subscription_details.subscription`.

`POST /api/webhooks/stripe` is exempt from the per-IP API rate limit so a backlog replay is not answered 429. The Stream webhook and every other route stay limited.

If the endpoint was disabled, re-enable it after both hostnames return 200 from `/api/health`. Send one delivery, confirm a 2xx, then let Stripe retry the backlog. Resend any failed event older than the retry window from the dashboard.

The handler re-reads the event subscription and lists subscriptions for every customer recorded for the member in `stripe_customers` plus the event customer. Stripe search only discovers additional customers, and each of those is listed before it can affect the decision. It accepts a subscription with matching member metadata, or one with no member metadata whose customer is recorded only for that member; conflicting member metadata is never accepted. A customer can be recorded for multiple members, but that shared customer alone does not establish ownership of an untagged subscription. Email alone does not establish ownership.

Mobile checkout records the customer for its member before returning a session. A completed checkout webhook records its session customer for the metadata member and returns an error for Stripe to retry if that write fails; checkout payloads do not grant a tier.

### Mobile Checkout & Billing Portal routes (`PROD-2996`, `PROD-2997`, `PROD-2998`)

- `POST /api/mobile/subscriptions/create-checkout` translates custom-scheme (`evolutioncombatives://`) or omitted `successUrl`/`cancelUrl` values to canonical HTTPS bounce pages on `APP_URL` (`/subscription-success`, `/subscription-cancel`) and rejects untrusted origins with HTTP `400`, matching Stripe Checkout's `http(s)://` URL requirement ([Create a Checkout Session](https://docs.stripe.com/api/checkout/sessions/create), read 2026-12-15).
- Active or trialing Stripe subscribers never start a second Checkout session: upgrades and tier changes route through a Stripe Billing Portal `subscription_update_confirm` (or `subscription_update` fallback) session bound to the member's verified `stripe_subscription_id` ([Create a portal session](https://docs.stripe.com/api/customer_portal/sessions/create), read 2026-12-15). Spoofed `stripeSubscriptionId` values are rejected with `403`.
- `POST /api/mobile/subscriptions/portal` authenticates the Bearer token, resolves the member's Stripe customer ID strictly for `user.id` (`subscriptions` / `stripe_customers`), validates `returnUrl` against `APP_URL`, and returns `{ success: true, data: { url } }`.
- Confirm Stripe Customer Portal configuration in both test and live mode has subscription updates enabled for the Beginner, Intermediate, and Advanced products/prices before production release.

The current item price determines the Stripe tier; unknown prices grant none. Among active or trialing subscriptions, the highest tier wins, with newer creation time and then subscription id breaking ties. A paid subscription found in a customer list preserves access even if search omitted it. If none is current, the newest subscription is persisted with no Stripe tier only after every recorded customer was listed, search returned at least one subscription for the member, and every search subscription ID was confirmed by those lists. Otherwise the handler returns a retryable error without writing the denial. One database transaction locks the profile, checks its reconciliation version, upserts the single Stripe row, records customer ids, and sets `profiles.subscription_tier` to the higher of the Stripe tier and `profiles.manual_tier`. The webhook never changes `manual_tier`. Duplicate event ids are ignored; other events apply the freshly read Stripe snapshot regardless of event timestamp. Web and mobile signed video URLs use the same effective tier: the higher of `manual_tier` and active or trialing Stripe subscription tiers.

### Reconcile after replay

The read-only query that looks for active rows with a null profile tier does not find a paid member who has no subscription row. After deliveries are 2xx, in Stripe live mode list every active and trialing subscription (paginate the full result). Resolve ownership from `metadata.userId`, or from `stripe_customers` only when that metadata is empty and the customer has one recorded owner; flag missing or conflicting ownership. Map tiers from current item prices, then compare the selected subscription with each member's `platform = 'stripe'` row. Flag missing rows, wrong subscription ids, stale status or tier, and database rows that are active without a matching active Stripe subscription. Review `profiles.manual_tier` grants separately from the derived `profiles.subscription_tier`; the migration does not infer manual grants from old profile tiers. Replay or repair each mismatch and compare again before calling reconciliation done.

---

## 9. Cloudflare Stream Webhook Configuration

**State on 2026-12-12: no Stream webhook is registered** and production has no `CLOUDFLARE_STREAM_WEBHOOK_SECRET`, so
statuses move through the preview page, Sync Status and the hourly run instead (docs/video-processing.md, How a
finished upload becomes ready). Registering one is a production change: Stream's current docs set it only through the
API (`PUT /accounts/{account_id}/stream/webhook`, body `notificationUrl`), one per account, and the answer carries the
signing secret ([Use webhooks](https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/), read
2026-12-12).

### Check for Existing Webhook (Recommended)

A Stream webhook endpoint may already exist from the Vercel deployment:

1. Go to **Cloudflare Dashboard → Stream → Notifications**
2. Look for an existing webhook at `https://evolutioncombatives.com/api/webhooks/cloudflare`
3. **If it exists**: Reuse it and retrieve its signing secret (set as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`)
4. **If it doesn't exist**: Create a new webhook (see below)

**Do not create a duplicate webhook** — this would cause double-delivery of events.

### Create New Webhook (Only If None Exists)
1. Go to Cloudflare Dashboard → Stream → Notifications
2. Add notification webhook: `https://evolutioncombatives.com/api/webhooks/cloudflare`
3. Copy the signing secret → Set as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`

### Before Pointing Webhook at the Worker

Confirm `CLOUDFLARE_STREAM_WEBHOOK_SECRET` matches the secret returned by the Stream webhook API (`GET/PUT /accounts/{account_id}/stream/webhook`), and that this release is deployed.

---

## 10. Cloudflare Access Protection (Staging/Preview Only)

Cloudflare Access applies only to staging and preview Workers. The production domain (`evolutioncombatives.com`) is public and is not behind Access.

Staging and preview Workers are protected by Cloudflare Access. This was configured via `cf` CLI on Oct 8, 2026.

### Current Configuration

**Zero Trust Team**: `teamworkformula.cloudflareaccess.com`

**Access Applications** (self-hosted):

| Application | Hostname | Purpose |
|-------------|----------|---------|
| Staging | `*evolution-combatives-admin-staging.jesse-6b1.workers.dev` | Staging Worker + all version URLs |
| Preview | `*evolution-combatives-admin-preview.jesse-6b1.workers.dev` | Preview Worker + all version/preview URLs |

**Allowed Users**:
- `jesseparrot@gmail.com`
- `jesse@jessewalberg.com`

**Service Token**:
- Name: `evolution-combatives-ci`
- Expires: 2027-10-08
- Policy: `non_identity` (both applications)
- Stored as **Preview** environment secrets: `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` (see Section 2)

**Verifier Service Token** (added 2026-12-01 by the life system's projects agent, for proofs on the preview such as
`docs/browser-errors.md`, "Is it on?"):
- Name: `evolution-combatives-preview-verifier`
- Expires: 2027-12-01
- Policy: `Verifier service token`, `non_identity`, the **Preview** application only (staging unchanged)
- Its secret is not stored anywhere: each proof rotates it through the Cloudflare API and holds the new secret in memory, so CI's
  `evolution-combatives-ci` token is never rotated for a proof

### Known Limitation (Accepted)

Stripe test-mode webhooks and Cloudflare Stream webhooks to staging and preview URLs are blocked by Access. There is no bypass configured — this is by design. Test webhooks locally or use the production endpoint.

### Adding a Teammate

1. Go to **Zero Trust → Access → Applications**
2. Select the staging or preview application
3. Edit the policy and add an **Include** rule:
   - **Emails** → Add the teammate's email address
4. Repeat for the other application

### Rotating the Service Token (Before Oct 2027)

1. Go to **Zero Trust → Access → Service Tokens**
2. Create a new service token (e.g., `evolution-combatives-ci-2027`)
3. Update GitHub repo secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` with new values
4. Update both Access application policies to include the new token
5. Test CI runs successfully
6. Delete the old service token

---

## 11. PostHog & Sentry Configuration

### PostHog
Production only: `VITE_POSTHOG_KEY` and the consent setting `VITE_ANALYTICS_CONSENT` (`on` by default) are in the production `vars` of `wrangler.jsonc`; staging, preview and the end-to-end build carry no key. Public pages only, fixed events (`docs/analytics.md`).

### Sentry (if used)
Update allowed domains if Sentry integration exists.

---

## Deployment Commands

### Deploy to Production
```bash
bun run deploy:production
```

### Deploy to Staging
```bash
bun run deploy:staging
```

### Supabase migrations

No GitHub Actions workflow applies migrations: `deploy.yml` builds and deploys the Worker only, and `ci.yml`,
`e2e.yml` and `preview.yml` never reach a database.

The Supabase GitHub integration is connected to the production project (`bxpxpkiubjbcmgsnfpvp`). On each pull
request it creates a preview branch and runs the new migrations there (the "Supabase Preview" check). It also runs
on every merge to `main`, against the production project: the merges of #31 (2026-08-08), #41 (2026-10-13) and #62
(2026-12-02) each show a successful "Supabase Preview" run linked to it. Supabase applies new migrations to
production on merge when the integration's **Deploy to production** option is enabled
([GitHub integration](https://supabase.com/docs/guides/deployment/branching/github-integration), read 2026-12-02).
That option is set in the Supabase dashboard and cannot be seen from this repo. **Treat a merge that adds a
migration as a production database change.**

If Deploy to production is off, apply each new file by hand with the Supabase CLI, staging
(`hknjeztslvbenmlaqfqa`) first, then production. The repo has no `supabase/config.toml`, so link the project first:

```bash
supabase link hknjeztslvbenmlaqfqa       # then bxpxpkiubjbcmgsnfpvp for production
supabase db push --remote --dry-run      # lists the migrations it would apply
supabase db push --remote
```

Passing `--remote` "targets the linked project, so it must be linked first"
([supabase link](https://supabase.com/docs/reference/cli/supabase-link), read 2026-12-02). `db push` skips migrations
already recorded in `supabase_migrations.schema_migrations`
([supabase db push](https://supabase.com/docs/reference/cli/supabase-db-push)). If the dry run lists files older than
the one you mean to apply, stop: that project's history does not match the repo.

A migration that touches only the database, such as `20261202000000_protect_subscription_tier.sql`, does not depend
on the Worker build, so it is safe whether the integration applies it at the merge or you apply it by hand. After it
is applied, sign in as a test member and confirm that updating your own `subscription_tier` is refused with
`42501`.

#### How `20261202000000_protect_subscription_tier.sql` fails closed

"Branching runs each migration file inside a single transaction"
([GitHub integration](https://supabase.com/docs/guides/deployment/branching/github-integration)), so any error rolls
the whole file back and leaves the previous guard in place. The file sets `lock_timeout = '5s'` for that transaction, then:

1. It refuses unless the server is PostgreSQL 14 or later (`CREATE OR REPLACE TRIGGER` needs 14) and
   `reconcile_stripe_entitlement` is owned by `postgres` or `supabase_admin`. The guard lets the tier change only
   for those roles and `service_role`, and inside that `SECURITY DEFINER` function the role is its owner. Under any
   other owner, every Stripe webhook would be refused after the release. This step reads only the catalog.
2. `CREATE OR REPLACE FUNCTION public.protect_profile_admin_role()` takes no lock on `profiles`.
3. `CREATE OR REPLACE TRIGGER ... ON public.profiles` takes `SHARE ROW EXCLUSIVE` on `profiles`. That lock does not
   block reads, so sign-in and profile reads continue. It waits for open inserts, updates or deletes on `profiles`,
   and blocks new ones while it waits. After 5 seconds it gives up, and the file rolls back unchanged. Apply it
   again when the table is quiet.

The earlier `DROP TRIGGER` plus `CREATE TRIGGER` took `ACCESS EXCLUSIVE`, which blocks reads too and had no timeout.

#### Rolling back `20261202000000_protect_subscription_tier.sql`

A Git revert does not undo an applied migration: the database keeps the new guard, and
`supabase_migrations.schema_migrations` keeps its version. To restore the guard from `20261012100000` (members and
non-super-admins refused on `admin_role` and `manual_tier` only), run this by hand in the SQL editor or `psql`
against the project:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.protect_profile_admin_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.admin_role IS DISTINCT FROM OLD.admin_role
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
        AND NOT public.current_user_has_admin_role(ARRAY['super_admin']) THEN
        RAISE EXCEPTION 'Only super admins can change admin roles'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.manual_tier IS DISTINCT FROM OLD.manual_tier
        AND current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
        AND NOT public.current_user_has_admin_role(ARRAY['super_admin']) THEN
        RAISE EXCEPTION 'Only super admins can change manual tier'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER protect_profile_admin_role
BEFORE UPDATE OF admin_role, manual_tier ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.protect_profile_admin_role();

COMMIT;
```

The function's grants are unchanged by `CREATE OR REPLACE`. If the migration file is also removed from the repo,
mark its version reverted so the next `db push` does not stop on a version it cannot find locally:
`supabase migration repair --status reverted 20261202000000 --remote` (after `supabase link`), which deletes that
version's history record ([supabase migration repair](https://supabase.com/docs/reference/cli/supabase-migration-repair)).
It does not change the schema; the SQL above does.

### Verify Deployment
```bash
# Health check
curl https://evolutioncombatives.com/api/health

# Check security headers
curl -I https://evolutioncombatives.com/
```

---

## Rollback Procedure

### Option 1: Wrangler Rollback
```bash
# List recent deployments
wrangler deployments list

# Rollback to previous deployment
wrangler rollback <deployment-id>
```

### Option 2: Revert deploy
Vercel is disabled, so there is no DNS fallback. `wrangler rollback` restores an earlier Worker version. A revert PR still waits for the Production reviewer.

### Option 3: Quick Fix Deploy
```bash
git revert HEAD
bun run deploy:production
```

---

## Post-Cutover Smoke Test

Run these checks after the production deploy. Neither host should redirect to the other.

1. **API health**
   - [ ] `GET https://evolutioncombatives.com/api/health` and `GET https://www.evolutioncombatives.com/api/health` return 200 JSON with `status: healthy`
   - [ ] `GET /api/webhooks/stripe` and `GET /api/webhooks/cloudflare` return 200 JSON
   - [ ] `POST https://www.evolutioncombatives.com/api/mobile/video/signed-url` with no token returns 401 JSON

2. **Login and Dashboard**
   - [ ] Log in on both apex and www
   - [ ] Dashboard, videos, and a video preview load
   - [ ] `/dashboard` redirects to `/login` when signed out

3. **Mobile**
   - [ ] A paid account plays a paid video and a free account is denied
   - [ ] Checkout for each tier opens Stripe showing the right product. No purchase is required

4. **Webhooks**
   - [ ] Stripe deliveries return 2xx and Worker logs show no signature failure
   - [ ] Upload a short clip and watch `processing_status` reach `ready`
   - [ ] Run the subscription reconciliation in section 8

5. **Admin Functions**
   - [ ] Video upload works
   - [ ] User management works

---

## Contacts

- **Cloudflare Account Owner**: Jesse Walberg
- **Supabase Project (Production)**: `bxpxpkiubjbcmgsnfpvp`
- **Supabase Project (Staging/Preview)**: `hknjeztslvbenmlaqfqa`
- **Stripe Account**: Production keys in 1Password

---

## Timeline Reference

| Step | Estimated Time |
|------|----------------|
| Verify production Stripe prices | 5 minutes |
| Set Worker secrets | 10 minutes |
| Set GitHub secrets | 5 minutes |
| Update Supabase URLs | 5 minutes |
| Verify/create Stripe webhook | 5 minutes |
| Verify/create Stream webhook | 5 minutes |
| Production deploy | 5 minutes |
| Stream signed playback verification | 10 minutes |
| Approve the production deploy (no DNS changes) | 10 minutes |
| Smoke testing | 15 minutes |
| **Total** | ~1.5 hours |

Note: Cloudflare Access on staging/preview is already configured (see Section 10).
