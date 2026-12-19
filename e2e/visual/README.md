# Playwright visual regression

Phase 4 of the testing initiative (GitHub issue #20).

These tests screenshot top-level admin and public pages with `toHaveScreenshot`.
API and Supabase REST responses are mocked via Playwright `page.route()` so snapshots do not depend on live shared-project data.

Live-data E2E flows remain under `e2e/tests/` - see `e2e/README.md`.

## Viewports

| Name | Width | Height | Projects |
|------|-------|--------|----------|
| desktop | 1440 | 900 | `visual-public-desktop`, `visual-authed-desktop` |
| mobile | 390 | 844 | `visual-public-mobile`, `visual-authed-mobile` |

Chromium only.
WebKit is not part of the visual suite (separate font baselines).

## Tagging and discovery

Every visual test title includes `@visual`.
Discover or run with:

```bash
bunx playwright test --grep @visual --list
bun run test:e2e:visual
```

Public pages use the `visual-public-*` projects (empty storageState).
Authenticated pages use `visual-authed-*` and depend on the existing `setup` project (`e2e/.auth/admin.json`).

## Determinism

- Fixed fixture IDs and timestamps in `fixtures.ts`.
- `page.clock.install` at a fixed instant (timers resumed; Date stays fixed).
- Seeded `Math.random` (analytics / processing mock metrics).
- Masked relative-time / "Last updated" regions and Recharts containers.
- Third-party noise aborted (PostHog, Cloudflare Stream iframes, remote images).
- Full-page screenshots by default so "populated" baselines capture real below-the-fold content, not just the initial viewport.
- Every readiness wait before a screenshot is a real, non-swallowed Playwright assertion (`.waitFor({ state: 'visible' })` with no `.catch`).
A page that crashes or never finishes loading fails the test loudly instead of silently screenshotting broken content.

## Colour threshold & contrast pairing (PROD-2858)

The four visual projects in `playwright.config.ts` set `expect.toHaveScreenshot.threshold: 0.05`
(down from Playwright's `0.2` default; see
[Playwright `toHaveScreenshot` docs](https://playwright.dev/docs/api/class-pageassertions#page-assertions-to-have-screenshot-1),
read 2026-12-15).
Playwright's `pixelmatch` comparator measures per-pixel colour distance in YIQ space: at `0.2`,
noticeable button colour regressions such as `#EF4444` vs `#DC2626` pass unnoticed, whereas `0.05`
rejects that change across every button pixel while remaining stable for Linux-on-Linux rendering.
For exact accessibility contrast guarantees (WCAG 2.2 SC 1.4.3 >= 4.5:1 across button states and
themes), visual snapshots pair with `bun run check:csp`, which computes contrast directly from
rendered styles in Chromium and WebKit.

## Baseline rule (critical)

Screenshot baselines are **Linux CI / Playwright Docker only**.

Font rendering differs by OS.
Baselines generated on macOS will fail on the GitHub Actions `ubuntu-latest` runner as noisy diffs.

**Never** run `bun run test:e2e:visual:update` on macOS (or any non-matching platform) and commit the result.

## Scripts

```bash
bun run test:e2e:visual          # compare against committed baselines
bun run test:e2e:visual:update   # rewrite baselines - Linux only
```

## Regenerating baselines (preferred: Docker)

Docker must match the resolved `@playwright/test` version in this repo.

1. Confirm the version:

```bash
bunx playwright --version
# example: Version 1.62.1
```

2. Populate gitignored `.env.test.local` (same as live E2E - see `e2e/README.md`).

3. Run the helper (pulls `mcr.microsoft.com/playwright:v<VERSION>-jammy`):

```bash
./e2e/visual/scripts/update-baselines-docker.sh
```

The container's `node_modules` is backed by a named Docker volume (`evolution-combatives-visual-node-modules`), not the live bind-mounted repo directory, so a Linux `bun install` inside the container never overwrites the host's macOS `node_modules`.
If the volume gets into a bad state, remove it with `docker volume rm evolution-combatives-visual-node-modules` and re-run the script.

4. Review the updated `e2e/visual/**/*-snapshots/*.png` files and commit them.
Open a sample of the changed PNGs yourself before committing - a test passing does not guarantee the screenshot shows correct content (see "Known limitations" below for why this matters).

## Regenerating baselines (fallback: GitHub Actions)

If Docker cannot run locally, use workflow dispatch:

1. Open **Actions** → **E2E** → **Run workflow**.
2. Select branch `playwright-visual-regression-suite` (or your PR branch).
3. Set **Update visual baselines** to `true`.
4. Wait for the `visual-baselines` job.
5. Download the `visual-baselines` artifact.
6. Extract the `*-snapshots/` PNGs into `e2e/visual/` in the worktree.
7. Commit the PNGs on that branch.

## Pages covered

- Public: login, sign-up, subscription-success.
- Dashboard home (populated + empty metrics).
- Content: disciplines, categories (populated + empty + error), videos, processing (populated + empty), video upload, video edit, video preview.
- Users list (populated + empty) and user detail.
- Analytics (populated + empty; charts masked).
- Q&A list (populated + empty) and Q&A detail.

Intentionally skipped: `/` (redirects to dashboard), `forgot-password`, `reset-password`, `auth/confirm`.

## Known limitations (flagged for the repo owner, not fixed in this suite)

- **Baseline provenance.** Committed baselines were generated via local Docker (`mcr.microsoft.com/playwright:v<version>-jammy`, Ubuntu 22.04), not the actual GitHub Actions `ubuntu-latest` runner the CI job checks against.
These could genuinely differ and produce noise.
Treat the first real `ubuntu-latest` CI run against these baselines as the actual validation; if it's noisy, regenerate via the `visual-baselines` workflow_dispatch job (Linux-on-Linux, no local Docker involved) and commit the result.
- **Auth is not mocked.** The `visual-authed-*` projects' storageState comes from a real login against the live shared Supabase project (see `e2e/setup/auth.setup.ts`).
This mirrors the existing E2E suite's already-accepted pattern (issue #19 / PR #21) rather than fully mocking authentication, which would be a much larger architecture change.
- **Processing page summary cards vs. table rows.** The processing page's summary stat cards use separate `count: 'exact', head: true` Supabase queries, while the job list below them uses row-level queries.
The mock in `mock-api.ts` does not yet return distinct `Content-Range` count headers per filter, so the "populated" processing baseline's summary numbers may not perfectly reconcile with the visible row count.
Follow-up: extend the `/rest/v1/videos**` mock to inspect the `Prefer: count=exact` header and filter params and return a matching `Content-Range`.

## Real local Users comparison (PROD-3599)

The [isolated runner](../real-admin/run.sh) checks the already merged
[PROD-3501 shell](https://github.com/jessewalberg/evolution-combatives-web/pull/136)
at 320 px plus the usual 390 and 1440 px viewports. It runs one Linux Chromium
worker in Playwright 1.66.0 Noble. It never loads the shared setup, storage
state, route mocks or project credentials. The gateway forwards same-origin
requests to the actual app, GoTrue and PostgREST over loopback. The containers
share a network namespace with no external interface or published ports.

Each run migrates a disposable Supabase Postgres database, omitting the Stripe
foreign data wrapper and its remote tables. GoTrue creates two synthetic
accounts with mail confirmation disabled. SQL grants one local admin role
and fixes profile dates. The test signs in through the form, reloads Users,
checks the directory response and captures both records. An unmatched search
then displays zero results. The admin must remain in the database, so the
overview still counts two accounts.

On Linux with local Docker, OpenSSL and the project's pinned Bun, run from
the candidate checkout with a fresh origin/main. Use a disposable directory
outside the checkout. Each archive gets the same test harness.

```bash
set -euo pipefail
work=$(mktemp -d)
mkdir "$work/proof"
for side in main candidate; do
  ref=origin/main
  if [[ $side == candidate ]]; then ref=HEAD; fi
  sha=$(git rev-parse "$ref")
  mkdir "$work/$side"
  git archive "$sha" | tar -xC "$work/$side"
  git archive HEAD e2e/real-admin | tar -xC "$work/$side"
  echo "$side $sha" >> "$work/proof/revisions"
  (cd "$work/$side" && bun install --frozen-lockfile --ignore-scripts &&
    COMMIT_SHA="$sha" bash e2e/real-admin/run.sh "$side" "$work/proof")
done
echo "$work/proof"
```

Main writes six reference PNGs into a new directory. Candidate compares
against those files with the existing 0.05 threshold and no pixel allowance.
Inspect the full-page PNGs and any Playwright diffs in candidate/results.
The runner refuses to reuse a side directory. Keep evidence outside Git,
review differences individually and leave the separate mocked baselines intact.
Docker may own generated files. Discard the temporary archives after review.
