export interface AnalyticsData {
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

export interface TimeRange {
    label: string
    value: string
    days: number
}
