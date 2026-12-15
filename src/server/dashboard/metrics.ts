import { json } from '@/src/lib/http';
import { shownText } from '@/src/lib/shown-error';
import { hasPermission, validateApiAuthWithSession } from '@/src/lib/api-auth';
import { tierMonthlyCents } from '@/src/lib/shared/subscription-pricing';
import { createAdminClient } from '@/src/lib/supabase';

const percentGrowth = (curr: number, prev: number) => prev > 0 ? Math.round(((curr - prev) / prev) * 1000) / 10 : 0
async function fetchActiveSubscriptions(supabase: ReturnType<typeof createAdminClient>, canReadRevenue: boolean) {
    if (!canReadRevenue) {
        // A count keeps the dashboard useful without fetching plans or revenue history.
        const { count, error } = await supabase.from('subscriptions')
            .select('id', { count: 'exact', head: true }).eq('status', 'active')
        return { data: [], count, error }
    }
    const all: Array<{ id: string; tier: string; status: string; current_period_end: string | null; created_at: string }> = []
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('subscriptions').select('id, tier, status, current_period_end, created_at').eq('status', 'active').order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, from + 999)
        if (error || !data || data.length < 1000) return error ? { data: null, error } : { data: [...all, ...(data || [])], error: null }
        all.push(...data)
    }
}

export async function GET() {
    console.log('Dashboard metrics API called')

    const authResult = await validateApiAuthWithSession('dashboard.read')
    if ('error' in authResult) {
        console.log('Dashboard metrics auth failed')
        return authResult.error
    }

    console.log('Dashboard metrics auth successful')

    try {
        console.log('Creating admin client...')
        const supabase = createAdminClient()
        console.log('Admin client created successfully')

        const [
            usersResult,
            subscriptionsResult,
            videosResult,
            pendingQuestionsResult,
            progressResult
        ] = await Promise.all([
            // Users metrics
            supabase
                .from('profiles')
                .select('id, created_at')
                .order('created_at', { ascending: false }),

            // Subscriptions metrics
            fetchActiveSubscriptions(supabase, hasPermission(authResult.user.role, 'analytics.read')),

            // Videos metrics
            supabase
                .from('videos')
                .select('id, created_at, processing_status, view_count')
                .order('created_at', { ascending: false }),
            supabase.from('questions').select('id', { count: 'exact' }).eq('status', 'pending'),
            supabase.from('user_progress').select('progress_seconds, last_watched_at')
        ])

        if (usersResult.error) {
            console.error('Users query error:', usersResult.error)
            throw usersResult.error
        }
        if (subscriptionsResult.error) {
            console.error('Subscriptions query error:', subscriptionsResult.error)
            throw subscriptionsResult.error
        }
        if (videosResult.error) {
            console.error('Videos query error:', videosResult.error)
            throw videosResult.error
        }
        if (pendingQuestionsResult.error || progressResult.error) throw pendingQuestionsResult.error || progressResult.error

        console.log('Dashboard API queries done')

        const now = new Date()
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
        const sixtyDaysAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000)

        // Calculate metrics
        const totalUsers = usersResult.data?.length || 0
        const usersThisMonth = usersResult.data?.filter(u =>
            new Date(u.created_at) >= thirtyDaysAgo
        ).length || 0
        const usersLastMonth = usersResult.data?.filter(u =>
            new Date(u.created_at) >= sixtyDaysAgo && new Date(u.created_at) < thirtyDaysAgo
        ).length || 0

        const activeSubs = subscriptionsResult.data || []
        const activeSubscriptions = subscriptionsResult.count ?? activeSubs.length
        const sumCents = (rows: typeof activeSubs) => rows.reduce((sum, sub) => sum + tierMonthlyCents(sub.tier), 0), monthlyRevenue = sumCents(activeSubs) / 100
        const revenueThisMonthCents = sumCents(activeSubs.filter(s => new Date(s.created_at) >= thirtyDaysAgo)), revenueLastMonthCents = sumCents(activeSubs.filter(s => new Date(s.created_at) >= sixtyDaysAgo && new Date(s.created_at) < thirtyDaysAgo))

        const totalVideos = videosResult.data?.length || 0
        const videosThisMonth = videosResult.data?.filter(v =>
            new Date(v.created_at) >= thirtyDaysAgo
        ).length || 0
        const processingVideos = videosResult.data?.filter(v =>
            v.processing_status === 'processing' || v.processing_status === 'uploading'
        ).length || 0
        const videosLastMonth = videosResult.data?.filter(v => new Date(v.created_at) >= sixtyDaysAgo && new Date(v.created_at) < thirtyDaysAgo).length || 0
        const systemAlerts = videosResult.data?.filter(v => v.processing_status === 'error').length || 0

        const progressRows = progressResult.data || [], avgSeconds = (rows: typeof progressRows) => rows.length > 0 ? Math.round(rows.reduce((sum, r) => sum + (r.progress_seconds || 0), 0) / rows.length) : 0
        const avgEngagementTime = avgSeconds(progressRows), pendingQA = pendingQuestionsResult.count ?? pendingQuestionsResult.data?.length ?? 0
        const engagementThisMonth = avgSeconds(progressRows.filter(p => p.last_watched_at && new Date(p.last_watched_at) >= thirtyDaysAgo)), engagementLastMonth = avgSeconds(progressRows.filter(p => p.last_watched_at && new Date(p.last_watched_at) >= sixtyDaysAgo && new Date(p.last_watched_at) < thirtyDaysAgo))

        const metrics = {
            totalUsers,
            totalUsersGrowth: percentGrowth(usersThisMonth, usersLastMonth),
            activeSubscriptions,
            monthlyRevenue,
            revenueBasis: 'estimated_monthly_plan_value' as const,
            revenueGrowth: percentGrowth(revenueThisMonthCents, revenueLastMonthCents),
            totalVideos,
            videosThisMonth,
            videoGrowth: percentGrowth(videosThisMonth, videosLastMonth),
            avgEngagementTime,
            engagementGrowth: percentGrowth(engagementThisMonth, engagementLastMonth),
            processingVideos,
            pendingQA,
            systemAlerts
        }

        return json({
            success: true,
            data: metrics
        })
    } catch (error) {
        console.error('Dashboard metrics API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
