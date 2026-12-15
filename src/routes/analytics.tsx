/**
 * Evolution Combatives - Analytics Dashboard
 * Comprehensive analytics and reporting for tactical training platform
 *
 * @description Main analytics dashboard with revenue, user, content, and system metrics
 * @author Evolution Combatives
 */

import { useState, useCallback } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useTheme } from '@/src/providers/ThemeProvider'
import { useAuth } from '@/src/hooks/useAuth'
import { SUBSCRIPTION_MONTHLY_CENTS, tierMonthlyCents } from '@/src/lib/shared/subscription-pricing'
import { createClientComponentClient } from '@/src/lib/supabase-browser'
import { StatsCard, StatsCardGrid, CompactStatsRow } from '@/src/components/ui/stats-card'
import { Card, CardHeader, CardTitle, CardContent } from '@/src/components/ui/card'
import { Button } from '@/src/components/ui/button'
import { Badge } from '@/src/components/ui/badge'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/src/components/ui/dropdown'
import { EmptyState } from '@/src/components/ui/empty-state'
import { Spinner } from '@/src/components/ui/loading'
import { cn } from '@/src/lib/utils'
import { toast } from 'sonner'

// Charts
import {
    LineChart,
    Line,
    AreaChart,
    Area,
    BarChart,
    Bar,
    PieChart,
    Pie,
    Cell,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend,
    ResponsiveContainer
} from 'recharts'

// Icons
import {
    ChartBarIcon,
    CurrencyDollarIcon,
    UsersIcon,
    VideoCameraIcon,
    GlobeAltIcon,
    EyeIcon,
    DocumentArrowDownIcon,
    CalendarIcon,
    Cog6ToothIcon,
    ExclamationTriangleIcon,
    ServerIcon
} from '@heroicons/react/24/outline'

// TypeScript interfaces
interface AnalyticsData {
    // Executive Summary
    totalRevenue: number
    revenueGrowth: number
    totalUsers: number
    userGrowth: number
    activeUsers: number
    engagementRate: number
    totalVideos: number
    avgWatchTime: number
    activeSubscriptions: number
    watchedSessions: number
    completedSessions: number

    // Time series data
    revenueOverTime: Array<{
        date: string
        revenue: number
        subscriptions: number
    }>

    userGrowthOverTime: Array<{
        date: string
        newUsers: number
        totalUsers: number
        churn: number
    }>

    videoEngagement: Array<{
        title: string
        views: number
        avgWatchTime: number
        completionRate: number
    }>

    geographicData: Array<{
        region: string
        users: number
        revenue: number
    }>

    subscriptionBreakdown: Array<{
        tier: string
        count: number
        revenue: number
        color: string
    }>

    // Real-time metrics
    currentActiveUsers: number
    liveStreamingSessions: number
    recentSubscriptionChanges: Array<{
        type: 'upgrade' | 'downgrade' | 'new' | 'cancelled'
        count: number
        timestamp: string
    }>

    systemHealth: {
        cpuUsage: number
        memoryUsage: number
        diskUsage: number
        responseTime: number
        uptime: number
        errors: number
    } | null
}

const formatTierPrice = (cents: number) => `$${(cents / 100).toFixed(2)}/mo`
const TIER_BREAKDOWN_DEFS = [
    { label: `Tier 1 (${formatTierPrice(SUBSCRIPTION_MONTHLY_CENTS.tier1)})`, aliases: ['tier1', 'beginner'], cents: SUBSCRIPTION_MONTHLY_CENTS.tier1, color: '#10B981' },
    { label: `Tier 2 (${formatTierPrice(SUBSCRIPTION_MONTHLY_CENTS.tier2)})`, aliases: ['tier2', 'intermediate'], cents: SUBSCRIPTION_MONTHLY_CENTS.tier2, color: '#3B82F6' },
    { label: `Tier 3 (${formatTierPrice(SUBSCRIPTION_MONTHLY_CENTS.tier3)})`, aliases: ['tier3', 'advanced'], cents: SUBSCRIPTION_MONTHLY_CENTS.tier3, color: '#8B5CF6' },
] as const
type SubRow = { id: string; tier: string; status: string; created_at: string; current_period_end: string | null; canceled_at?: string | null }
async function fetchAllSubscriptions(supabase: ReturnType<typeof createClientComponentClient>) {
    const all: SubRow[] = []
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('subscriptions').select('id, tier, status, created_at, current_period_end, canceled_at').order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, from + 999)
        if (error) return { data: null, error }
        const batch = (data || []) as unknown as SubRow[]; all.push(...batch); if (batch.length < 1000) return { data: all, error: null }
    }
}
const percentGrowth = (curr: number, prev: number) => prev > 0 ? Math.round(((curr - prev) / prev) * 1000) / 10 : 0
const csvCell = (val: string | number) => {
    const raw = String(val), safe = (/^[=+@\t\r]/.test(raw) || (raw.startsWith('-') && Number.isNaN(Number(raw)))) ? `'${raw}` : raw
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const buildAnalyticsCsv = (d: AnalyticsData, r: TimeRange, ts: string) => [
    ['Section', 'Metric', 'Value', 'Notes'],
    ['Metadata', 'Time Range', r.label, `${r.value} | ${ts} | Estimated monthly plan value (not Stripe receipts)`],
    ['Summary', 'Est. Monthly Plan Value (USD)', d.totalRevenue.toFixed(2), `${d.revenueGrowth}% vs prior | ${d.activeSubscriptions} active subs`],
    ['Summary', 'Users (Total / 7d / 24h)', `${d.totalUsers} / ${d.activeUsers} / ${d.currentActiveUsers}`, `${d.userGrowth}% vs prior | Completion ${d.engagementRate}% (${d.completedSessions}/${d.watchedSessions})`],
    [], ['Subscription Tier', 'Active Subscribers', 'Est. Monthly Value (USD)'], ...d.subscriptionBreakdown.map((t) => [t.tier, t.count, t.revenue.toFixed(2)]),
    [], ['Date', 'Est. Monthly Value (USD)', 'Active Subscriptions', 'New Users', 'Total Users', 'Cancellations'], ...d.revenueOverTime.map((p, i) => [p.date, p.revenue.toFixed(2), p.subscriptions, d.userGrowthOverTime[i]?.newUsers ?? 0, d.userGrowthOverTime[i]?.totalUsers ?? 0, d.userGrowthOverTime[i]?.churn ?? 0]),
    [], ['Video Title', 'Views', 'Avg Watch Time (s)', 'Completion Rate (%)'], ...d.videoEngagement.map((v) => [v.title, v.views, v.avgWatchTime, v.completionRate]),
].map((row) => row.map(csvCell).join(',')).join('\n') + '\n'
function triggerFileDownload(filename: string, content: string, mimeType: string): void {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error('Browser download APIs unavailable')
    const url = URL.createObjectURL(new Blob([content], { type: mimeType })), a = document.createElement('a')
    a.href = url; a.download = filename; a.style.display = 'none'; document.body.appendChild(a)
    try { a.click() } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

interface TimeRange {
    label: string
    value: string
    days: number
}

const timeRanges: TimeRange[] = [
    { label: 'Last 7 days', value: '7d', days: 7 },
    { label: 'Last 30 days', value: '30d', days: 30 },
    { label: 'Last 90 days', value: '90d', days: 90 },
    { label: 'Last 6 months', value: '6m', days: 180 },
    { label: 'Last year', value: '1y', days: 365 }
]

function AnalyticsPage() {
    const { resolvedTheme } = useTheme()
    const axisStroke = resolvedTheme === 'dark' ? '#9CA3AF' : '#475569'
    const navigate = useNavigate()
    const { user, profile, isLoading: authLoading } = useAuth()
    const supabase = createClientComponentClient()

    // State
    const [timeRange, setTimeRange] = useState<TimeRange>(timeRanges[1]) // Default to 30 days
    const [isExporting, setIsExporting] = useState(false)
    const [autoRefresh, setAutoRefresh] = useState(true)

    // Analytics data query
    const analyticsQuery = useQuery({
        queryKey: ['analytics', timeRange.value],
        queryFn: async (): Promise<AnalyticsData> => {
            const endDate = new Date()
            const startDate = new Date(endDate.getTime() - timeRange.days * 24 * 60 * 60 * 1000)

            // Fetch all data in parallel
            const [
                usersResult,
                subscriptionsResult,
                videosResult,
                progressResult
            ] = await Promise.all([
                supabase
                    .from('profiles')
                    .select('id, created_at, last_login_at')
                    .order('created_at', { ascending: false }),

                fetchAllSubscriptions(supabase),

                supabase
                    .from('videos')
                    .select('id, title, created_at, view_count, duration_seconds')
                    .order('view_count', { ascending: false }),

                supabase
                    .from('user_progress')
                    .select('id, user_id, video_id, progress_seconds, completed, last_watched_at')
                    .gte('last_watched_at', startDate.toISOString())
            ])

            if (usersResult.error) throw usersResult.error
            if (subscriptionsResult.error) throw subscriptionsResult.error
            if (videosResult.error) throw videosResult.error
            if (progressResult.error) throw progressResult.error

            // Process data for analytics
            const users = (usersResult.data || []) as unknown as Array<{
                id: string
                created_at: string
                last_login_at: string | null
            }>
            const subscriptions: SubRow[] = subscriptionsResult.data || []
            const videos = (videosResult.data || []) as unknown as Array<{
                id: string
                title: string
                created_at: string
                view_count: number | null
                duration_seconds: number | null
            }>
            const progress = (progressResult.data || []) as unknown as Array<{
                id: string
                user_id?: string | null
                video_id: string
                progress_seconds: number | null
                completed: boolean
                last_watched_at: string | null
            }>

            const nowMs = endDate.getTime(), rangeMs = timeRange.days * 86400_000, startMs = nowMs - rangeMs, priorStartMs = startMs - rangeMs
            const inWindow = (iso: string | null | undefined, from: number, to = Infinity) => { const ts = iso ? Date.parse(iso) : NaN; return !Number.isNaN(ts) && ts >= from && ts < to }
            const activeSubscriptions = subscriptions.filter(s => s.status === 'active')
            const totalRevenue = activeSubscriptions.reduce((sum, sub) => sum + tierMonthlyCents(sub.tier), 0) / 100
            const revInRange = activeSubscriptions.filter(s => inWindow(s.created_at, startMs)).reduce((sum, s) => sum + tierMonthlyCents(s.tier), 0)
            const revInPrior = activeSubscriptions.filter(s => inWindow(s.created_at, priorStartMs, startMs)).reduce((sum, s) => sum + tierMonthlyCents(s.tier), 0)
            const activeUsers = users.filter(u => inWindow(u.last_login_at, nowMs - 7 * 86400_000)).length
            const recentActiveIds = new Set<string>(), dayAgoMs = nowMs - 86400_000
            users.forEach(u => { if (inWindow(u.last_login_at, dayAgoMs)) recentActiveIds.add(u.id) })
            progress.forEach(p => { if (p.user_id && inWindow(p.last_watched_at, dayAgoMs)) recentActiveIds.add(p.user_id) })
            const avgWatchTime = progress.length > 0 ? Math.round(progress.reduce((sum, p) => sum + (p.progress_seconds || 0), 0) / progress.length) : 0
            const completedSessions = progress.filter(p => p.completed).length
            const engagementRate = progress.length > 0 ? Math.round((completedSessions / progress.length) * 1000) / 10 : 0
            const dayDates = Array.from({ length: timeRange.days }, (_, i) => {
                const date = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate() - (timeRange.days - 1 - i))).toISOString().slice(0, 10)
                return { date, dayEndMs: Date.parse(`${date}T23:59:59.999Z`) }
            })
            const revenueOverTime = dayDates.map(({ date, dayEndMs }) => {
                const activeByDay = activeSubscriptions.filter(s => Date.parse(s.created_at) <= dayEndMs)
                return { date, revenue: activeByDay.reduce((sum, s) => sum + tierMonthlyCents(s.tier), 0) / 100, subscriptions: activeByDay.length }
            })
            const userGrowthOverTime = dayDates.map(({ date, dayEndMs }) => ({
                date,
                newUsers: users.filter(u => u.created_at?.slice(0, 10) === date).length,
                totalUsers: users.filter(u => Date.parse(u.created_at) <= dayEndMs).length,
                churn: subscriptions.filter(s => s.canceled_at?.slice(0, 10) === date).length
            }))
            const videoEngagement = videos.slice(0, 10).map(video => {
                const vp = progress.filter(p => p.video_id === video.id)
                return { title: video.title.length > 30 ? video.title.substring(0, 30) + '...' : video.title, views: video.view_count || 0, avgWatchTime: vp.length > 0 ? Math.round(vp.reduce((s, p) => s + (p.progress_seconds || 0), 0) / vp.length) : 0, completionRate: vp.length > 0 ? Math.round((vp.filter(p => p.completed).length / vp.length) * 1000) / 10 : 0 }
            })
            const subscriptionBreakdown = TIER_BREAKDOWN_DEFS.map(({ label, aliases, cents, color }) => { const count = activeSubscriptions.filter(s => (aliases as readonly string[]).includes(s.tier)).length; return { tier: label, count, revenue: (count * cents) / 100, color } })
            const recentSubscriptionChanges = [
                { type: 'new' as const, count: subscriptions.filter(s => inWindow(s.created_at, startMs)).length, timestamp: endDate.toISOString() },
                { type: 'cancelled' as const, count: subscriptions.filter(s => s.canceled_at ? inWindow(s.canceled_at, startMs) : s.status === 'canceled' && inWindow(s.created_at, startMs)).length, timestamp: endDate.toISOString() }
            ]
            const geographicData: AnalyticsData['geographicData'] = []
            const currentActiveUsers = recentActiveIds.size
            const liveStreamingSessions = 0
            const systemHealth = null

            return {
                totalRevenue,
                revenueGrowth: percentGrowth(revInRange, revInPrior),
                totalUsers: users.length,
                userGrowth: percentGrowth(users.filter(u => inWindow(u.created_at, startMs)).length, users.filter(u => inWindow(u.created_at, priorStartMs, startMs)).length),
                activeUsers,
                engagementRate,
                totalVideos: videos.length,
                avgWatchTime,
                activeSubscriptions: activeSubscriptions.length,
                watchedSessions: progress.length,
                completedSessions,
                revenueOverTime,
                userGrowthOverTime,
                videoEngagement,
                geographicData,
                subscriptionBreakdown,
                currentActiveUsers,
                liveStreamingSessions,
                recentSubscriptionChanges,
                systemHealth
            }
        },
        staleTime: autoRefresh ? 30 * 1000 : 5 * 60 * 1000, // 30s if auto-refresh, 5min otherwise
        refetchInterval: autoRefresh ? 30 * 1000 : false,
        enabled: !!user && !!profile?.admin_role
    })

    // Export functionality
    const handleExport = useCallback((format: 'csv' | 'json') => {
        if (!analyticsQuery.data) return

        setIsExporting(true)
        try {
            const generatedAt = new Date().toISOString()
            const filename = `analytics-report-${timeRange.value}-${generatedAt.slice(0, 10)}.${format}`
            const content = format === 'csv'
                ? buildAnalyticsCsv(analyticsQuery.data, timeRange, generatedAt)
                : JSON.stringify({ generatedAt, timeRange, revenueBasis: 'estimated_monthly_plan_value', ...analyticsQuery.data }, null, 2)
            triggerFileDownload(filename, content, format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;')
            toast.success(`Analytics report downloaded as ${format.toUpperCase()}`)
        } catch {
            toast.error('Export failed. Please try again.')
        } finally {
            setIsExporting(false)
        }
    }, [analyticsQuery.data, timeRange])

    // Custom chart colors matching Evolution Combatives theme
    const chartColors = {
        primary: resolvedTheme === 'dark' ? '#3B82F6' : '#1D4ED8',
        success: '#10B981',
        warning: '#F59E0B',
        error: resolvedTheme === 'dark' ? '#EF4444' : '#B91C1C',
        info: '#8B5CF6',
        neutral: '#6B7280'
    }

    // Check permissions
    if (authLoading) {
        return (
            <main id="main-content" className="flex items-center justify-center min-h-screen">
                <Spinner size="lg" />
            </main>
        )
    }

    // Analytics is content_admin + super_admin only — see ROUTE_CONFIG.roleAccess
    if (!user || !profile?.admin_role || profile.admin_role === 'support_admin') {
        return (
            <main id="main-content" className="min-h-screen bg-background flex items-center justify-center">
                <div className="text-center max-w-md mx-auto p-8">
                    <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-6">
                        <svg className="w-8 h-8 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 18.5c-.77.833.192 2.5 1.732 2.5z" />
                        </svg>
                    </div>
                    <h1 className="text-2xl font-semibold text-foreground mb-4">
                        Access Denied
                    </h1>
                    <p className="text-muted-foreground mb-6">
                        Your account does not have permission to view analytics data.
                    </p>
                    <button
                        onClick={() => navigate({ to: '/dashboard' as never })}
                        className="w-full bg-primary text-primary-foreground hover:bg-primary/90 px-4 py-2 rounded-md transition-colors"
                    >
                        Go to Dashboard
                    </button>
                </div>
            </main>
        )
    }

    // Loading state
    if (analyticsQuery.isLoading) {
        return (
            <main id="main-content" className="space-y-8">
                <div className="flex items-center justify-between">
                    <div>
                        <div className="h-8 w-64 bg-neutral-700 rounded animate-pulse" />
                        <div className="h-4 w-96 bg-neutral-800 rounded mt-2 animate-pulse" />
                    </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="h-32 bg-neutral-800 rounded-lg animate-pulse" />
                    ))}
                </div>
            </main>
        )
    }

    // Error state
    if (analyticsQuery.error) {
        return (
            <main id="main-content">
                <EmptyState
                    icon={ExclamationTriangleIcon}
                    title="Failed to load analytics"
                    description="There was an error loading your analytics data. Please try again."
                    primaryAction={{
                        label: "Retry",
                        onClick: () => analyticsQuery.refetch(),
                        variant: "primary"
                    }}
                    iconVariant="error"
                />
            </main>
        )
    }

    const data = analyticsQuery.data!

    return (
        <main id="main-content" className="space-y-8">
            {/* Page Header */}
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold text-white">
                        Analytics Dashboard
                    </h1>
                    <p className="text-neutral-400 mt-2">
                        Comprehensive insights into your tactical training platform performance
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    {/* Time Range Selector */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="outline" className="gap-2">
                                <CalendarIcon className="h-4 w-4" />
                                {timeRange.label}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            {timeRanges.map(range => (
                                <DropdownMenuItem
                                    key={range.value}
                                    onClick={() => setTimeRange(range)}
                                >
                                    {range.label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>

                    {/* Auto Refresh Toggle */}
                    <Button
                        variant={autoRefresh ? "primary" : "outline"}
                        size="sm"
                        onClick={() => setAutoRefresh(!autoRefresh)}
                        className="gap-2"
                    >
                        <Cog6ToothIcon className="h-4 w-4" />
                        Auto Refresh
                    </Button>

                    {/* Export Dropdown */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="outline" disabled={isExporting} className="gap-2">
                                <DocumentArrowDownIcon className="h-4 w-4" />
                                {isExporting ? 'Exporting...' : 'Export'}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem onClick={() => handleExport('csv')}>Export Data as CSV</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => handleExport('json')}>Export Data as JSON</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            {/* Executive Summary */}
            <div>
                <h2 className="text-xl font-semibold text-white mb-4">
                    Executive Summary
                </h2>
                <StatsCardGrid columns={4}>
                    <StatsCard
                        title="Est. Monthly Plan Value"
                        value={data.totalRevenue}
                        metricType="currency"
                        subtitle="Active plans (est., not Stripe receipts)"
                        percentageChange={data.revenueGrowth}
                        timePeriod="month"
                        icon={CurrencyDollarIcon}
                        variant="revenue"
                        showTrend
                    />
                    <StatsCard
                        title="Total Users"
                        value={data.totalUsers}
                        metricType="count"
                        percentageChange={data.userGrowth}
                        timePeriod="month"
                        icon={UsersIcon}
                        variant="growth"
                        showTrend
                    />
                    <StatsCard
                        title="Active Users"
                        value={data.activeUsers}
                        metricType="count"
                        subtitle="Last 7 days"
                        icon={EyeIcon}
                        variant="engagement"
                    />
                    <StatsCard
                        title="Completion Rate"
                        value={data.engagementRate}
                        metricType="percentage"
                        subtitle="Completed video sessions"
                        icon={ChartBarIcon}
                        variant="metric"
                    />
                </StatsCardGrid>
            </div>

            {/* Real-time Metrics */}
            <div data-testid="realtime-metrics">
                <h2 className="text-xl font-semibold text-white mb-4">
                    Real-time Metrics
                </h2>
                <CompactStatsRow
                    className="flex-wrap gap-y-4"
                    stats={[
                        {
                            label: 'Active Users (24h)',
                            value: data.currentActiveUsers,
                            metricType: 'count'
                        },
                        {
                            label: 'Active Subscriptions',
                            value: data.activeSubscriptions,
                            metricType: 'count'
                        },
                        {
                            label: 'Watched Sessions',
                            value: data.watchedSessions,
                            metricType: 'count'
                        },
                        {
                            label: 'Completed Sessions',
                            value: data.completedSessions,
                            metricType: 'count'
                        }
                    ]}
                />
            </div>

            {/* Interactive Charts */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* Revenue Growth Chart */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <CurrencyDollarIcon className="h-5 w-5 text-success-400" />
                            Est. Monthly Plan Value Over Time
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <ResponsiveContainer width="100%" height={300}>
                            <AreaChart data={data.revenueOverTime}>
                                <defs>
                                    <linearGradient id="revenueGradient" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="5%" stopColor={chartColors.success} stopOpacity={0.3} />
                                        <stop offset="95%" stopColor={chartColors.success} stopOpacity={0} />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                <XAxis
                                    dataKey="date"
                                    stroke={axisStroke}
                                    fontSize={12}
                                    tickFormatter={(value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                />
                                <YAxis stroke={axisStroke} fontSize={12} />
                                <Tooltip
                                    contentStyle={{
                                        backgroundColor: '#1F2937',
                                        border: '1px solid #374151',
                                        borderRadius: '8px',
                                        color: '#F9FAFB'
                                    }}
                                    formatter={((value: number, name: string) => [
                                        name === 'revenue' ? `$${value.toFixed(2)}` : value,
                                        name === 'revenue' ? 'Est. Monthly Plan Value' : 'Subscriptions'
                                    ]) as never}
                                    labelFormatter={((label: string) => new Date(label).toLocaleDateString()) as never}
                                />
                                <Area
                                    type="monotone"
                                    dataKey="revenue"
                                    stroke={chartColors.success}
                                    fillOpacity={1}
                                    fill="url(#revenueGradient)"
                                    strokeWidth={2}
                                />
                            </AreaChart>
                        </ResponsiveContainer>
                    </CardContent>
                </Card>

                {/* User Growth Chart */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <UsersIcon className="h-5 w-5 text-primary-400" />
                            User Acquisition & Churn
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <ResponsiveContainer width="100%" height={300}>
                            <LineChart data={data.userGrowthOverTime}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                <XAxis
                                    dataKey="date"
                                    stroke={axisStroke}
                                    fontSize={12}
                                    tickFormatter={(value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                />
                                <YAxis stroke={axisStroke} fontSize={12} />
                                <Tooltip
                                    contentStyle={{
                                        backgroundColor: '#1F2937',
                                        border: '1px solid #374151',
                                        borderRadius: '8px',
                                        color: '#F9FAFB'
                                    }}
                                    labelFormatter={((label: string) => new Date(label).toLocaleDateString()) as never}
                                />
                                <Legend />
                                <Line
                                    type="monotone"
                                    dataKey="newUsers"
                                    stroke={chartColors.primary}
                                    strokeWidth={2}
                                    name="New Users"
                                />
                                <Line
                                    type="monotone"
                                    dataKey="churn"
                                    stroke={chartColors.error}
                                    strokeWidth={2}
                                    name="Churn"
                                />
                            </LineChart>
                        </ResponsiveContainer>
                    </CardContent>
                </Card>

                {/* Video Engagement Chart */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <VideoCameraIcon className="h-5 w-5 text-info-400" />
                            Top Video Performance
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <ResponsiveContainer width="100%" height={300}>
                            <BarChart data={data.videoEngagement} layout="horizontal">
                                <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                <XAxis type="number" stroke={axisStroke} fontSize={12} />
                                <YAxis
                                    type="category"
                                    dataKey="title"
                                    stroke={axisStroke}
                                    fontSize={12}
                                    width={120}
                                />
                                <Tooltip
                                    contentStyle={{
                                        backgroundColor: '#1F2937',
                                        border: '1px solid #374151',
                                        borderRadius: '8px',
                                        color: '#F9FAFB'
                                    }}
                                />
                                <Bar dataKey="views" fill={chartColors.info} />
                            </BarChart>
                        </ResponsiveContainer>
                    </CardContent>
                </Card>

                {/* Geographic Distribution */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <GlobeAltIcon className="h-5 w-5 text-warning-400" />
                            Geographic Distribution
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        {data.geographicData.length > 0 ? (
                        <ResponsiveContainer width="100%" height={300}>
                            <PieChart>
                                <Pie
                                    data={data.geographicData}
                                    cx="50%"
                                    cy="50%"
                                    outerRadius={100}
                                    fill="#8884d8"
                                    dataKey="users"
                                    label={(props: { region?: string; percent?: number }) => `${props.region} ${((props.percent || 0) * 100).toFixed(0)}%`}
                                >
                                    {data.geographicData.map((entry, index) => (
                                        <Cell key={`cell-${index}`} fill={Object.values(chartColors)[index % Object.values(chartColors).length]} />
                                    ))}
                                </Pie>
                                <Tooltip
                                    contentStyle={{
                                        backgroundColor: '#1F2937',
                                        border: '1px solid #374151',
                                        borderRadius: '8px',
                                        color: '#F9FAFB'
                                    }}
                                />
                            </PieChart>
                        </ResponsiveContainer>
                        ) : (
                            <p className="text-sm text-neutral-400 py-12 text-center">
                                Geographic region data is not collected on member profiles.
                            </p>
                        )}
                    </CardContent>
                </Card>
            </div>

            {/* Subscription Breakdown & System Health */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* Subscription Breakdown */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle>Subscription Tier Breakdown</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="space-y-4">
                            {data.subscriptionBreakdown.map((tier) => (
                                <div key={tier.tier} className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div
                                            className="w-4 h-4 rounded"
                                            style={{ backgroundColor: tier.color }}
                                        />
                                        <span className="text-neutral-200">{tier.tier}</span>
                                    </div>
                                    <div className="text-right">
                                        <div className="text-neutral-0 font-semibold">
                                            {tier.count} users
                                        </div>
                                        <div className="text-neutral-400 text-sm">
                                            ${tier.revenue.toFixed(2)}/mo est.
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>

                {/* System Health */}
                <Card className="p-6" data-testid="system-health">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <ServerIcon className="h-5 w-5 text-neutral-400" />
                            System Health
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        {data.systemHealth ? (
                        <div className="space-y-4">
                            <div className="flex items-center justify-between">
                                <span className="text-slate-700! dark:text-neutral-300!">CPU Usage</span>
                                <div className="flex items-center gap-2">
                                    <div className="w-24 h-2 bg-neutral-700 rounded-full">
                                        <div
                                            className="h-2 bg-primary-500 rounded-full transition-all"
                                            style={{ width: `${data.systemHealth.cpuUsage}%` }}
                                        />
                                    </div>
                                    <span className="text-neutral-0 text-sm w-10">
                                        {data.systemHealth.cpuUsage}%
                                    </span>
                                </div>
                            </div>

                            <div className="flex items-center justify-between">
                                <span className="text-slate-700! dark:text-neutral-300!">Memory Usage</span>
                                <div className="flex items-center gap-2">
                                    <div className="w-24 h-2 bg-neutral-700 rounded-full">
                                        <div
                                            className="h-2 bg-warning-500 rounded-full transition-all"
                                            style={{ width: `${data.systemHealth.memoryUsage}%` }}
                                        />
                                    </div>
                                    <span className="text-neutral-0 text-sm w-10">
                                        {data.systemHealth.memoryUsage}%
                                    </span>
                                </div>
                            </div>

                            <div className="flex items-center justify-between">
                                <span className="text-slate-700! dark:text-neutral-300!">Disk Usage</span>
                                <div className="flex items-center gap-2">
                                    <div className="w-24 h-2 bg-neutral-700 rounded-full">
                                        <div
                                            className="h-2 bg-success-500 rounded-full transition-all"
                                            style={{ width: `${data.systemHealth.diskUsage}%` }}
                                        />
                                    </div>
                                    <span className="text-neutral-0 text-sm w-10">
                                        {data.systemHealth.diskUsage}%
                                    </span>
                                </div>
                            </div>

                            <div className="pt-2 border-t border-neutral-700">
                                <div className="flex items-center justify-between">
                                    <span className="text-slate-700! dark:text-neutral-300!">Uptime</span>
                                    <Badge variant="success">{data.systemHealth.uptime}%</Badge>
                                </div>
                                <div className="flex items-center justify-between mt-2">
                                    <span className="text-slate-700! dark:text-neutral-300!">Active Errors</span>
                                    <Badge variant={data.systemHealth.errors > 0 ? "error" : "success"}>
                                        {data.systemHealth.errors}
                                    </Badge>
                                </div>
                            </div>
                        </div>
                        ) : (
                            <p className="text-sm text-neutral-400">
                                Runtime telemetry (CPU, memory, disk, uptime) is not collected in the database. View Worker telemetry in Cloudflare Observability.
                            </p>
                        )}
                    </CardContent>
                </Card>
            </div>

            {/* Recent Activity */}
            <Card className="p-6">
                <CardHeader className="pb-4">
                    <CardTitle>Recent Subscription Changes</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        {data.recentSubscriptionChanges.map((change, index) => (
                            <div key={index} className="text-center p-4 bg-neutral-800/50 rounded-lg">
                                <div className={cn(
                                    "text-2xl font-bold mb-1",
                                    change.type === 'new' && "text-success-400",
                                    change.type === 'upgrade' && "text-primary-400",
                                    change.type === 'downgrade' && "text-warning-400",
                                    change.type === 'cancelled' && "text-error-400"
                                )}>
                                    {change.count}
                                </div>
                                <div className="text-sm text-neutral-400 capitalize">
                                    {change.type === 'new' ? 'New Subscriptions' :
                                        change.type === 'upgrade' ? 'Upgrades' :
                                            change.type === 'downgrade' ? 'Downgrades' : 'Cancellations'}
                                </div>
                            </div>
                        ))}
                    </div>
                </CardContent>
            </Card>
        </main>
    )
}

export const Route = createFileRoute('/analytics')({
    component: AnalyticsPage,
})
