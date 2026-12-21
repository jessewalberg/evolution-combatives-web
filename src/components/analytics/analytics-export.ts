import type { AnalyticsData, TimeRange } from './types'

const csvCell = (val: string | number) => {
    const raw = String(val), safe = (/^[=+@\t\r]/.test(raw) || (raw.startsWith('-') && Number.isNaN(Number(raw)))) ? `'${raw}` : raw
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export const buildAnalyticsCsv = (d: AnalyticsData, r: TimeRange, ts: string) => [
    ['Section', 'Metric', 'Value', 'Notes'],
    ['Metadata', 'Time Range', r.label, `${r.value} | ${ts} | Estimated monthly plan value (not Stripe receipts)`],
    ['Summary', 'Est. Monthly Plan Value (USD)', d.totalRevenue.toFixed(2), `${d.revenueGrowth}% vs prior | ${d.activeSubscriptions} active subs`],
    ['Summary', 'Users (Total / 7d / 24h)', `${d.totalUsers} / ${d.activeUsers} / ${d.currentActiveUsers}`, `${d.userGrowth}% vs prior | Completion ${d.engagementRate}% (${d.completedSessions}/${d.watchedSessions})`],
    [], ['Subscription Tier', 'Active Subscribers', 'Est. Monthly Value (USD)'], ...d.subscriptionBreakdown.map((t) => [t.tier, t.count, t.revenue.toFixed(2)]),
    [], ['Date', 'Est. Monthly Value (USD)', 'Active Subscriptions', 'New Users', 'Total Users', 'Cancellations'], ...d.revenueOverTime.map((p, i) => [p.date, p.revenue.toFixed(2), p.subscriptions, d.userGrowthOverTime[i]?.newUsers ?? 0, d.userGrowthOverTime[i]?.totalUsers ?? 0, d.userGrowthOverTime[i]?.churn ?? 0]),
    [], ['Video Title', 'Views', 'Avg Watch Time (s)', 'Completion Rate (%)'], ...d.videoEngagement.map((v) => [v.title, v.views, v.avgWatchTime, v.completionRate]),
].map((row) => row.map(csvCell).join(',')).join('\n') + '\n'

export function triggerFileDownload(filename: string, content: string, mimeType: string): void {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error('Browser download APIs unavailable')
    const url = URL.createObjectURL(new Blob([content], { type: mimeType })), a = document.createElement('a')
    a.href = url; a.download = filename; a.style.display = 'none'; document.body.appendChild(a)
    try { a.click() } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

export function buildExportPayload(data: AnalyticsData, timeRange: TimeRange, format: 'csv' | 'json', generatedAt: string) {
    const filename = `analytics-report-${timeRange.value}-${generatedAt.slice(0, 10)}.${format}`
    const content = format === 'csv'
        ? buildAnalyticsCsv(data, timeRange, generatedAt)
        : JSON.stringify({ generatedAt, timeRange, revenueBasis: 'estimated_monthly_plan_value', ...data }, null, 2)
    const mimeType = format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;'
    return { filename, content, mimeType }
}
