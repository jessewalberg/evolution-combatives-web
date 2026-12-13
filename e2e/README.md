# Playwright E2E

These tests share the non-production Supabase project with Workers preview and staging. Clean up every fixture. No current test needs Stripe access.

## Prerequisites

- Node 22.22.2+, 24.15.0+, or 26+; Bun (version pinned in `package.json` `packageManager`)
- 1Password CLI (`op`) signed in for local secret loading
- Playwright browsers: `bunx playwright install chromium webkit`

## Credentials (local)

This repo never stores raw secrets. Populate a **gitignored** `.env.test.local` at the repo root (already covered by `.gitignore` pattern `.env.*.local`).

Vault / item for local-dev:

- Vault: `evolution-combatives-web-app`
- Item: `preview`

Use only the fields below for the current suite. Keep the local server’s price settings consistent with the CI fixtures described below.

| Variable |
|----------|
| `VITE_SUPABASE_URL` |
| `VITE_SUPABASE_ANON_KEY` |
| `SUPABASE_SERVICE_ROLE_KEY` |
| `CLOUDFLARE_ACCOUNT_ID` |
| `VITE_MOBILE_APP_SCHEME` |
| `VITE_APP_URL` |

E2E-only credentials (admin user used by the auth setup project):

| Variable | Purpose |
|----------|---------|
| `E2E_ADMIN_EMAIL` | Super-admin (or content-capable admin) for `storageState` |
| `E2E_ADMIN_PASSWORD` | Password for that user |
| `CF_ACCESS_CLIENT_ID` | Cloudflare Access service token ID |
| `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access service token secret |

`playwright.config.ts` loads `.env.test.local` via `dotenv`. Never print secret values into logs, screenshots assertions, or commit them.

## CI credentials

Both jobs in [e2e.yml](../.github/workflows/e2e.yml) use the `preview` environment. Keep `VITE_APP_URL` for Playwright’s base URL, readiness check and Access header scope. The success page uses `VITE_MOBILE_APP_SCHEME` for its app link.

### Why Stripe credentials are unnecessary

The visual test opens `/subscription-success` with a made-up session ID. The page renders the supplied tier and builds a deep link. It never retrieves a session. No spec starts Checkout, sends a webhook or calls the session-expiry helper.

Both jobs inherit fixed [workflow environment variables](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#env). The Stripe keys are inert strings. Only the three price IDs go into `.dev.vars` for workerd. Use `PLACEHOLDER_E2E_BEGINNER`, `PLACEHOLDER_E2E_INTERMEDIATE` and `PLACEHOLDER_E2E_ADVANCED` in tier order. The [request guard](../src/lib/stripe-price-config.ts) accepts those on localhost and rejects them for production and Checkout. The Stream subdomain and admin URL use reserved `.invalid` hosts. No test depends on either service address.

Keep these fixtures out of deployed Worker configuration. A future payment test needs a separate, test-only integration setup.

Fork PRs are skipped (`head.repo.full_name == github.repository`) because secrets are unavailable.

## Scripts

```bash
bun run test:e2e          # headless live-data suite (chromium + webkit)
bun run test:e2e:ui       # Playwright UI mode
bun run test:e2e:headed   # headed browsers
bun run test:e2e:visual   # visual regression suite (mocked routes, Chromium)
```

Visual regression docs and Linux-only baseline workflow: [`e2e/visual/README.md`](./visual/README.md).

Local faster iteration (dev server instead of production build):

```bash
E2E_WEB_SERVER_COMMAND="bun run dev" bun run test:e2e
```

## Data hygiene

Every test that creates data must:

1. Use unique identifiers (`e2e/helpers/unique.ts` - timestamp + UUID suffixes).
2. Tear down in `afterEach` / `afterAll` via the app's admin/content APIs when they exist (`DELETE /api/content/...`, `POST /api/admin/content` bulk delete).
3. Fall back to the Supabase service-role client only when no product API exists (auth users, subscription rows, Q&A questions/answers).

Do not depend on fixed seed rows. Do not leave orphaned fixtures in the shared project.

## Layout

```
e2e/
  setup/auth.setup.ts     # real /login → e2e/.auth/admin.json
  helpers/                # unique IDs, CSRF, API, service-role cleanup
  tests/*.spec.ts         # live-data flow specs
  visual/                 # mocked visual regression suite (see visual/README.md)
  README.md               # this file
playwright.config.ts      # webServer, chromium + webkit + visual projects
```
