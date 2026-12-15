# Analytics & Dashboard Metrics Contract

Defines canonical pricing, measured metrics, and export behavior for `GET /api/dashboard/metrics` (`src/server/dashboard/metrics.ts`) and `/analytics` (`src/routes/analytics.tsx`).

## Canonical Monthly Plan Value (Estimate, Not Stripe Receipts)
- Active `subscriptions` (`status = 'active'`) are valued in integer cents matching `evolution-combatives-mobile/src/constants/subscriptionTiers.ts` (`SUBSCRIPTION_MONTHLY_CENTS`): `none`/`free` = `0` (`$0.00`), `tier1`/`beginner` = `1999` (`$19.99`), `tier2`/`intermediate` = `2999` (`$29.99`), `tier3`/`advanced` = `3999` (`$39.99`); unknown/null tiers = `0`.
- Sum in cents then divide by `100` (one active `tier1` + `tier2` + `tier3` = `8997` cents = `$89.97` in both Dashboard `monthlyRevenue` and Analytics `totalRevenue`).
- UI and exports label this as **estimated monthly plan value** from active plans, distinct from collected Stripe invoice receipts.

## Measured Metrics Only (No Invented or Random Values)
- Empty tables return `0` across all counts, currency estimates, growth rates, active users, and daily buckets (`daysWithRevenue === 0`). Repeat reads are deterministic (`Math.random()` is never used).
- Dashboard `/api/dashboard/metrics` queries `questions` (`status = 'pending'`) for `pendingQA`, `user_progress` for `avgEngagementTime`/`engagementGrowth`, `videos` (`processing_status = 'error'`) for `systemAlerts`, and computes period-over-period growth (`0` when prior window is `0`).
- Analytics `/analytics` derives daily `revenueOverTime` and `userGrowthOverTime`, `subscriptionBreakdown`, `videoEngagement`, `currentActiveUsers` (24h `profiles.last_login_at` + `user_progress.last_watched_at`), completion rate, and `recentSubscriptionChanges` (`new`, `cancelled`) strictly from queried rows. Uninstrumented telemetry (member regions, Worker CPU/memory/uptime) is never fabricated.

## Real Analytics Exports & Verification
- Every visible Export menu item on `/analytics` (`CSV` and `JSON`) downloads a real file via `Blob` + `URL.createObjectURL` + `<a download>`. Unimplemented actions (PNG snapshot, scheduled reports) are omitted; errors surface `toast.error` and never report false success.
- Verification: `bun scripts/check-analytics-metrics.mjs` (Worker API + headless Chromium download checks).
- Sources (read 2026-12-15): `evolution-combatives-mobile` `src/constants/subscriptionTiers.ts`; [MDN `Blob`](https://developer.mozilla.org/en-US/docs/Web/API/Blob); [MDN `URL.createObjectURL`](https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static).
