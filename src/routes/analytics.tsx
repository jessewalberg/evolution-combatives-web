/**
 * Evolution Combatives - Analytics Dashboard
 *
 * Every figure here is computed from rows this page reads, and its label says what it counts
 * (docs/admin-analytics.md). Nothing is estimated or invented: a figure the rows cannot give exactly is not shown.
 *
 * @author Evolution Combatives
 */

import { useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/src/hooks/useAuth'
import { createClientComponentClient } from '@/src/lib/supabase-browser'
import { TIER_DISPLAY_INFO } from '@/src/lib/shared/constants/subscriptionTiers'
import { StatsCard, StatsCardGrid } from '@/src/components/ui/stats-card'
import { Card, CardHeader, CardTitle, CardContent } from '@/src/components/ui/card'
import { Button } from '@/src/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/src/components/ui/dropdown'
import { EmptyState } from '@/src/components/ui/empty-state'
import { Spinner } from '@/src/components/ui/loading'

// Charts
import {
    LineChart,
    Line,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer
} from 'recharts'

// Icons
import {
    UsersIcon,
    UserPlusIcon,
    CreditCardIcon,
    VideoCameraIcon,
    CalendarIcon,
    Cog6ToothIcon,
    ExclamationTriangleIcon,
    PlayCircleIcon
} from '@heroicons/react/24/outline'

// Rows as the page reads them (docs/admin-analytics.md, "What the page shows").
interface ProfileRow {
    id: string
    created_at: string
}

interface SubscriptionRow {
    id: string
    status: string
    tier: string
}

interface ProgressRow {
    id: string
    user_id: string
    video_id: string
    completed: boolean | null
    progress_seconds: number | null
}

interface VideoRow {
    id: string
    title: string
}

interface CountRow {
    key: string
    label: string
    count: number
}

interface VideoFigures {
    videoId: string
    title: string
    members: number
    completed: number
    completedShare: number
    avgSavedSeconds: number | null
}

interface AnalyticsData {
    newAccounts: number
    allAccounts: number | null
    activeSubscriptions: number
    membersWatching: number
    newAccountsPerDay: Array<{ date: string; count: number }>
    activeByTier: CountRow[]
    allByStatus: CountRow[]
    topVideos: VideoFigures[]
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

const DAY_MS = 24 * 60 * 60 * 1000
const PAGE_SIZE = 1000
// The Stripe reconcile's test for a current subscription (src/server/webhooks/stripe-reconcile.ts).
const CURRENT_STATUSES = new Set(['active', 'trialing'])
const TOP_VIDEOS = 10

type PageResult = PromiseLike<{ data: unknown; error: unknown; count: number | null }>

/**
 * Every row a query matches, a page at a time, so Supabase's row limit never cuts a figure short. Each page asks for
 * an exact count; without one, a short page ends the read.
 */
async function readAll<T>(page: (from: number, to: number) => PageResult): Promise<T[]> {
    const rows: T[] = []
    for (;;) {
        const { data, error, count } = await page(rows.length, rows.length + PAGE_SIZE - 1)
        if (error) throw error
        const got = (Array.isArray(data) ? data : []) as T[]
        rows.push(...got)
        if (got.length === 0) break
        if (count != null ? rows.length >= count : got.length < PAGE_SIZE) break
    }
    return rows
}

const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10)

function countBy<T>(rows: T[], keyOf: (row: T) => string, labelOf: (key: string) => string): CountRow[] {
    const counts = new Map<string, number>()
    for (const row of rows) {
        const key = keyOf(row)
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts.entries()]
        .map(([key, count]) => ({ key, label: labelOf(key), count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

const tierLabel = (tier: string) => TIER_DISPLAY_INFO[tier as keyof typeof TIER_DISPLAY_INFO]?.name ?? tier

/** The page's figures from the rows it read (docs/admin-analytics.md). */
function computeAnalytics(
    rows: {
        newProfiles: ProfileRow[]
        allAccounts: number | null
        subscriptions: SubscriptionRow[]
        progress: ProgressRow[]
        videos: VideoRow[]
    },
    startTime: number,
    endTime: number
): AnalyticsData {
    const { newProfiles, allAccounts, subscriptions, progress, videos } = rows

    // New accounts per UTC day, every day of the period, zero included.
    const perDay = new Map<string, number>()
    for (let day = Date.parse(utcDay(startTime)); day <= Date.parse(utcDay(endTime)); day += DAY_MS) {
        perDay.set(utcDay(day), 0)
    }
    for (const profile of newProfiles) {
        const day = utcDay(Date.parse(profile.created_at))
        perDay.set(day, (perDay.get(day) ?? 0) + 1)
    }

    const current = subscriptions.filter((s) => CURRENT_STATUSES.has(s.status))

    // Per video: one user_progress row per member and video (the table's unique key).
    const titles = new Map(videos.map((v) => [v.id, v.title]))
    const byVideo = new Map<string, ProgressRow[]>()
    for (const row of progress) {
        byVideo.set(row.video_id, [...(byVideo.get(row.video_id) ?? []), row])
    }
    const topVideos = [...byVideo.entries()]
        .map(([videoId, list]): VideoFigures => {
            const completed = list.filter((r) => r.completed === true).length
            const saved = list.map((r) => r.progress_seconds).filter((s): s is number => typeof s === 'number')
            return {
                videoId,
                title: titles.get(videoId) ?? 'Deleted video',
                members: list.length,
                completed,
                completedShare: (completed / list.length) * 100,
                avgSavedSeconds: saved.length ? saved.reduce((sum, s) => sum + s, 0) / saved.length : null
            }
        })
        .sort((a, b) => b.members - a.members || a.title.localeCompare(b.title))
        .slice(0, TOP_VIDEOS)

    return {
        newAccounts: newProfiles.length,
        allAccounts,
        activeSubscriptions: current.length,
        membersWatching: new Set(progress.map((r) => r.user_id)).size,
        newAccountsPerDay: [...perDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
        activeByTier: countBy(current, (s) => s.tier, tierLabel),
        allByStatus: countBy(subscriptions, (s) => s.status, (status) => status),
        topVideos
    }
}

/** Seconds as m:ss (or h:mm:ss), rounded to the second. */
function formatPosition(seconds: number | null): string {
    if (seconds == null) return '—'
    const total = Math.round(seconds)
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = String(total % 60).padStart(2, '0')
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

const shortTitle = (title: string) => (title.length > 30 ? `${title.substring(0, 30)}...` : title)

function AnalyticsPage() {
    const navigate = useNavigate()
    const { user, profile, isLoading: authLoading } = useAuth()
    const supabase = createClientComponentClient()

    // State
    const [timeRange, setTimeRange] = useState<TimeRange>(timeRanges[1]) // Default to 30 days
    const [autoRefresh, setAutoRefresh] = useState(true)

    const analyticsQuery = useQuery({
        queryKey: ['analytics', timeRange.value],
        queryFn: async (): Promise<AnalyticsData> => {
            const endTime = Date.now()
            const startTime = endTime - timeRange.days * DAY_MS
            const since = new Date(startTime).toISOString()

            const [newProfiles, allAccountsResult, subscriptions, progress, videos] = await Promise.all([
                readAll<ProfileRow>((from, to) => supabase
                    .from('profiles')
                    .select('id, created_at', { count: 'exact' })
                    .gte('created_at', since)
                    .order('id')
                    .range(from, to)),

                supabase
                    .from('profiles')
                    .select('id', { count: 'exact', head: true }),

                readAll<SubscriptionRow>((from, to) => supabase
                    .from('subscriptions')
                    .select('id, status, tier', { count: 'exact' })
                    .order('id')
                    .range(from, to)),

                readAll<ProgressRow>((from, to) => supabase
                    .from('user_progress')
                    .select('id, user_id, video_id, completed, progress_seconds', { count: 'exact' })
                    .gte('last_watched_at', since)
                    .order('id')
                    .range(from, to)),

                readAll<VideoRow>((from, to) => supabase
                    .from('videos')
                    .select('id, title', { count: 'exact' })
                    .order('id')
                    .range(from, to))
            ])

            if (allAccountsResult.error) throw allAccountsResult.error

            return computeAnalytics(
                { newProfiles, allAccounts: allAccountsResult.count, subscriptions, progress, videos },
                startTime,
                endTime
            )
        },
        staleTime: autoRefresh ? 30 * 1000 : 5 * 60 * 1000, // 30s if auto-refresh, 5min otherwise
        refetchInterval: autoRefresh ? 30 * 1000 : false,
        enabled: !!user && !!profile?.admin_role
    })

    // Custom chart colors matching Evolution Combatives theme
    const chartColors = {
        primary: '#3B82F6',
        info: '#8B5CF6'
    }

    const tooltipStyle = {
        backgroundColor: '#1F2937',
        border: '1px solid #374151',
        borderRadius: '8px',
        color: '#F9FAFB'
    }

    // Check permissions
    if (authLoading) {
        return (
            <div className="flex items-center justify-center min-h-screen">
                <Spinner size="lg" />
            </div>
        )
    }

    // Analytics is content_admin + super_admin only — see ROUTE_CONFIG.roleAccess
    if (!user || !profile?.admin_role || profile.admin_role === 'support_admin') {
        return (
            <div className="min-h-screen bg-background flex items-center justify-center">
                <div className="text-center max-w-md mx-auto p-8">
                    <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-6">
                        <svg className="w-8 h-8 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 18.5c-.77.833.192 2.5 1.732 2.5z" />
                        </svg>
                    </div>
                    <h2 className="text-2xl font-semibold text-foreground mb-4">
                        Access Denied
                    </h2>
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
            </div>
        )
    }

    // Loading state
    if (analyticsQuery.isLoading) {
        return (
            <div className="space-y-8">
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
            </div>
        )
    }

    // Error state
    if (analyticsQuery.error) {
        return (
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
        )
    }

    const data = analyticsQuery.data!
    const period = `last ${timeRange.days} days`

    return (
        <div className="space-y-8" data-testid="analytics-figures">
            {/* Page Header */}
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold text-white">
                        Analytics Dashboard
                    </h1>
                    <p className="text-neutral-400 mt-2">
                        Counts from the app&apos;s database for the period you pick. Revenue, video views, watch time and
                        locations are not recorded by the app, so they are not shown.
                    </p>
                </div>

                <div className="flex items-center gap-3">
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
                </div>
            </div>

            {/* Summary */}
            <div>
                <h2 className="text-xl font-semibold text-white mb-4">
                    Summary
                </h2>
                <StatsCardGrid columns={4}>
                    <StatsCard
                        data-figure="new-accounts"
                        title="New accounts"
                        value={data.newAccounts}
                        metricType="count"
                        subtitle={`Profiles created, ${period}`}
                        icon={UserPlusIcon}
                        variant="growth"
                        showTrend={false}
                    />
                    <StatsCard
                        data-figure="all-accounts"
                        title="All accounts"
                        value={data.allAccounts ?? '—'}
                        metricType="count"
                        subtitle="Every profile, admins included"
                        icon={UsersIcon}
                        variant="metric"
                        showTrend={false}
                    />
                    <StatsCard
                        data-figure="active-subscriptions"
                        title="Active subscriptions"
                        value={data.activeSubscriptions}
                        metricType="count"
                        subtitle="Status active or trialing, one row per member per store"
                        icon={CreditCardIcon}
                        variant="engagement"
                        showTrend={false}
                    />
                    <StatsCard
                        data-figure="members-watching"
                        title="Members who watched"
                        value={data.membersWatching}
                        metricType="count"
                        subtitle={`Members with saved progress, ${period}`}
                        icon={PlayCircleIcon}
                        variant="metric"
                        showTrend={false}
                    />
                </StatsCardGrid>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* New accounts per day */}
                <Card className="p-6" data-figure="new-accounts-per-day">
                    <CardHeader className="pb-4">
                        <CardTitle className="flex items-center gap-2">
                            <UsersIcon className="h-5 w-5 text-primary-400" />
                            New accounts per day (UTC)
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <ResponsiveContainer width="100%" height={300}>
                            <LineChart data={data.newAccountsPerDay}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                <XAxis
                                    dataKey="date"
                                    stroke="#9CA3AF"
                                    fontSize={12}
                                    tickFormatter={(value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                                />
                                <YAxis stroke="#9CA3AF" fontSize={12} allowDecimals={false} />
                                <Tooltip
                                    contentStyle={tooltipStyle}
                                    labelFormatter={((label: string) => new Date(`${label}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC' })) as never}
                                />
                                <Line
                                    type="linear"
                                    dataKey="count"
                                    stroke={chartColors.primary}
                                    strokeWidth={2}
                                    name="New accounts"
                                />
                            </LineChart>
                        </ResponsiveContainer>
                        <details className="mt-4 text-sm text-neutral-300">
                            <summary className="cursor-pointer text-neutral-400">Daily counts</summary>
                            {data.newAccountsPerDay.some((d) => d.count > 0) ? (
                                <table className="mt-2 w-full">
                                    <thead>
                                        <tr className="text-left text-neutral-400">
                                            <th className="font-normal">Date (UTC)</th>
                                            <th className="font-normal text-right">New accounts</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.newAccountsPerDay.filter((d) => d.count > 0).map((d) => (
                                            <tr key={d.date} data-figure={`day:${d.date}`}>
                                                <td>{d.date}</td>
                                                <td className="text-right">{d.count.toLocaleString()}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            ) : (
                                <p className="mt-2">No accounts were created in this period.</p>
                            )}
                        </details>
                    </CardContent>
                </Card>

                {/* Subscriptions */}
                <Card className="p-6">
                    <CardHeader className="pb-4">
                        <CardTitle>Active subscriptions by tier</CardTitle>
                    </CardHeader>
                    <CardContent>
                        {data.activeByTier.length ? (
                            <div className="space-y-4">
                                {data.activeByTier.map((tier) => (
                                    <div key={tier.key} className="flex items-center justify-between" data-figure={`tier:${tier.key}`}>
                                        <span className="text-neutral-200">{tier.label}</span>
                                        <span className="text-neutral-0 font-semibold">{tier.count.toLocaleString()}</span>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="text-neutral-400">No active or trialing subscriptions.</p>
                        )}

                        <h3 className="text-sm font-medium text-neutral-400 mt-6 mb-3">All subscriptions by status</h3>
                        {data.allByStatus.length ? (
                            <div className="space-y-2">
                                {data.allByStatus.map((status) => (
                                    <div key={status.key} className="flex items-center justify-between text-sm" data-figure={`status:${status.key}`}>
                                        <span className="text-neutral-300">{status.label}</span>
                                        <span className="text-neutral-0">{status.count.toLocaleString()}</span>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="text-neutral-400 text-sm">No subscriptions.</p>
                        )}
                    </CardContent>
                </Card>
            </div>

            {/* Most-watched videos */}
            <Card className="p-6">
                <CardHeader className="pb-4">
                    <CardTitle className="flex items-center gap-2">
                        <VideoCameraIcon className="h-5 w-5 text-info-400" />
                        Most-watched videos, {period}
                    </CardTitle>
                    <p className="text-sm text-neutral-400 mt-1">
                        Members with saved progress on each video. Saved position is where the player last kept its
                        place, not time spent watching.
                    </p>
                </CardHeader>
                <CardContent>
                    {data.topVideos.length ? (
                        <>
                            <ResponsiveContainer width="100%" height={Math.max(160, data.topVideos.length * 36)}>
                                <BarChart data={data.topVideos.map((v) => ({ ...v, title: shortTitle(v.title) }))} layout="vertical">
                                    <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                                    <XAxis type="number" stroke="#9CA3AF" fontSize={12} allowDecimals={false} />
                                    <YAxis
                                        type="category"
                                        dataKey="title"
                                        stroke="#9CA3AF"
                                        fontSize={12}
                                        width={160}
                                    />
                                    <Tooltip contentStyle={tooltipStyle} />
                                    <Bar dataKey="members" name="Members" fill={chartColors.info} />
                                </BarChart>
                            </ResponsiveContainer>
                            <div className="overflow-x-auto mt-4">
                                <table className="w-full text-sm text-neutral-300">
                                    <thead>
                                        <tr className="text-left text-neutral-400">
                                            <th className="font-normal py-1">Video</th>
                                            <th className="font-normal text-right">Members</th>
                                            <th className="font-normal text-right">Completed</th>
                                            <th className="font-normal text-right">Completed share</th>
                                            <th className="font-normal text-right">Avg. saved position</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.topVideos.map((video) => (
                                            <tr key={video.videoId} data-figure={`video:${video.videoId}`}>
                                                <td className="py-1">{video.title}</td>
                                                <td className="text-right">{video.members.toLocaleString()}</td>
                                                <td className="text-right">{video.completed.toLocaleString()}</td>
                                                <td className="text-right">{video.completedShare.toFixed(1)}%</td>
                                                <td className="text-right">{formatPosition(video.avgSavedSeconds)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    ) : (
                        <p className="text-neutral-400">No saved progress in this period.</p>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}

export const Route = createFileRoute('/analytics')({
    component: AnalyticsPage,
})
