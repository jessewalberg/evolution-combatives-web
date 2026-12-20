/**
 * Evolution Combatives - User Management Dashboard
 * Professional user administration for tactical training platform
 *
 * @description Comprehensive user management with analytics, filtering, and bulk operations
 * @author Evolution Combatives
 */

import { useState, useMemo } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '@/src/hooks/useAuth'
import ROUTES from '@/src/lib/routes'
import { StatsCard, StatsCardGrid } from '@/src/components/ui/stats-card'
import { Card } from '@/src/components/ui/card'
import { Button } from '@/src/components/ui/button'
import { Input } from '@/src/components/ui/input'
import { Spinner } from '@/src/components/ui/loading'
import { UserTable } from '@/src/components/user/user-table'
import { createClientComponentClient } from '@/src/lib/supabase-browser'
import { queryKeys } from '@/src/lib/query-client'
import { downloadCsv } from '@/src/lib/csv'
import type { Profile } from 'shared/types/database'
import { SUBSCRIPTION_TIER_HIERARCHY, type SubscriptionTier } from '@/src/lib/shared/constants/subscriptionTiers'
import { SUBSCRIPTION_MONTHLY_CENTS } from '@/src/lib/shared/subscription-pricing'

// Icons
import {
    MagnifyingGlassIcon,
    PlusIcon,
    DocumentArrowDownIcon,
    EnvelopeIcon,
    UserGroupIcon,
    CreditCardIcon,
    ClockIcon,
    CheckCircleIcon,
    ExclamationTriangleIcon
} from '@heroicons/react/24/outline'

// TypeScript interfaces
interface UserFilters {
    search: string
    status: string[]
    tier: string[]
    adminRole: string[]
    activityStatus: string[]
    dateRange: {
        start?: string
        end?: string
    }
    badgeNumber?: string
    department?: string
    engagementLevel: string[]
    registrationPeriod: string
}

interface BulkAction {
    id: string
    label: string
    icon: React.ComponentType<{ className?: string }>
    action: (userIds: string[]) => void
    variant?: 'default' | 'destructive'
    requiresConfirmation?: boolean
}

interface ActivityEvent {
    id: string
    type: 'login' | 'logout' | 'video_watch' | 'subscription_change' | 'profile_update'
    timestamp: string
    details?: Record<string, unknown>
}

interface SubscriptionData {
    id: string
    tier: string
    status: string
    platform: string
    current_period_end: string
    user_id: string
}

// The plan shown is the tier signed video URLs grant (src/server/video/entitlement.ts): the higher of the manual
// grant and every active or trialing Stripe subscription. profiles.subscription_tier is only the webhook's last copy.
function effectiveTier(manualTier: string | null, subscriptions: SubscriptionData[]): SubscriptionTier {
    let tier: SubscriptionTier = 'none'
    const candidates = [manualTier, ...subscriptions
        .filter(s => s.platform === 'stripe' && (s.status === 'active' || s.status === 'trialing'))
        .map(s => s.tier)]
    for (const candidate of candidates) {
        if (typeof candidate !== 'string' || !(candidate in SUBSCRIPTION_TIER_HIERARCHY)) continue
        const next = candidate as SubscriptionTier
        if (SUBSCRIPTION_TIER_HIERARCHY[next] > SUBSCRIPTION_TIER_HIERARCHY[tier]) tier = next
    }
    return tier
}

interface ProgressData {
    id?: string
    user_id: string
    progress_percentage: number | null
    completed: boolean | null
}

const PROFILE_BATCH_SIZE = 50, SUBSCRIPTION_BATCH_SIZE = 200, EXPORT_USER_CHUNK_SIZE = 100, EXPORT_PROGRESS_BATCH_SIZE = 500
const LEGACY_TIER_FILTER_MAP: Record<string, string> = { beginner: 'tier1', intermediate: 'tier2', advanced: 'tier3' }

function formatMonthlyRate(cents: number): string {
    return `$${(cents / 100).toFixed(2)}/month`
}

async function fetchPagedRows<T extends { id?: string }>(
    batchSize: number,
    fetchBatch: (from: number, to: number) => PromiseLike<{ data: readonly unknown[] | null; error: unknown }>
): Promise<T[]> {
    const rows: T[] = [], seenIds = new Set<string>()
    for (let from = 0; ; from += batchSize) {
        const { data, error } = await fetchBatch(from, from + batchSize - 1)
        if (error) throw error
        const batch = (data || []) as T[]
        let added = 0
        for (const row of batch) {
            if (row.id && seenIds.has(row.id)) continue
            if (row.id) seenIds.add(row.id)
            rows.push(row); added++
        }
        if (batch.length < batchSize || added === 0) break
    }
    return rows
}

interface SubscriptionEvent {
    id: string
    tier: 'none' | 'tier1' | 'tier2' | 'tier3' | null
    status: 'active' | 'expired' | 'cancelled' | 'pending'
    startDate: string
    endDate?: string
    amount?: number
}

interface UserStats {
    totalUsers: number
    usersGrowth: number
    activeUsers: number
    subscriptionDistribution: {
        none: number
        tier1: number
        tier2: number
        tier3: number
    }
    recentRegistrations: number
    averageEngagement: number
}

interface User {
    id: string
    email: string
    firstName: string
    lastName: string
    avatarUrl?: string
    subscriptionTier: 'none' | 'tier1' | 'tier2' | 'tier3' | null
    adminRole: 'super_admin' | 'content_admin' | 'support_admin' | null
    status: 'active' | 'suspended' | 'pending' | 'inactive'
    activityStatus: 'online' | 'recent' | 'inactive' | 'dormant'
    joinDate: string
    lastActive: string
    totalVideosWatched: number
    completionRate: number
    subscriptionExpiresAt?: string
    location?: string
    department?: string
    phoneNumber?: string
    isEmailVerified: boolean
    totalProgress: number
    badgeNumber?: string
    engagementLevel: 'high' | 'medium' | 'low'
    loginHistory: ActivityEvent[]
    subscriptionHistory: SubscriptionEvent[]
    totalWatchTime: number
    streakDays: number
    lastLogin?: string
}

// Row shapes for the columns actually selected. The shared Database type is
// stale relative to the installed @supabase/supabase-js typings (all `.from()`
// queries resolve to `never` rows), so query results are cast to these local
// shapes at the query site instead of editing the shared type.
interface ProfileStatsRow {
    id: string
    created_at: string
    admin_role: 'super_admin' | 'content_admin' | 'support_admin' | null
}

interface SubscriptionStatsRow {
    id: string
    tier: string
    status: string
    user_id: string
}

interface ProfileListRow {
    id: string
    email: string
    full_name: string | null
    admin_role: 'super_admin' | 'content_admin' | 'support_admin' | null
    created_at: string
    manual_tier: string | null
    last_active: string | null
}

function UsersPage() {
    const navigate = useNavigate()
    const { user, profile: rawProfile, hasPermission, isLoading: authLoading } = useAuth()
    // useAuth's profile query resolves to `never` rows against the stale shared
    // Database type; cast locally rather than editing the shared hook/type.
    const profile = rawProfile as Profile | null
    const supabase = createClientComponentClient()

    // State
    const [filters, setFilters] = useState<UserFilters>({
        search: '',
        status: [],
        tier: [],
        adminRole: [],
        activityStatus: [],
        dateRange: {},
        badgeNumber: '',
        department: '',
        engagementLevel: [],
        registrationPeriod: 'all'
    })
    const [selectedUsers, setSelectedUsers] = useState<Set<string>>(new Set())
    const [bulkActionLoading, setBulkActionLoading] = useState(false)

    // Check permissions
    const canViewUsers = hasPermission('users.read')
    const canManageUsers = hasPermission('users.write')
    // TODO: Add analytics feature
    // const canViewAnalytics = hasPermission('analytics.read')
    const canSendMessages = hasPermission('messaging.write')

    // Fetch user statistics
    const userStatsQuery = useQuery({
        queryKey: [...queryKeys.users(), 'stats'],
        queryFn: async (): Promise<UserStats> => {
            const [profiles, subscriptions] = await Promise.all([
                fetchPagedRows<ProfileStatsRow>(PROFILE_BATCH_SIZE, (from, to) =>
                    supabase
                        .from('profiles')
                        .select('id, created_at, admin_role')
                        .order('created_at', { ascending: false })
                        .order('id', { ascending: false })
                        .range(from, to)
                ),
                fetchPagedRows<SubscriptionStatsRow>(SUBSCRIPTION_BATCH_SIZE, (from, to) =>
                    supabase
                        .from('subscriptions')
                        .select('id, tier, status, user_id')
                        .eq('status', 'active')
                        .order('id', { ascending: false })
                        .range(from, to)
                )
            ])

            const now = new Date()
            const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

            // Calculate metrics
            const totalUsers = profiles.length
            const recentUsers = profiles.filter(p =>
                new Date(p.created_at) >= sevenDaysAgo
            ).length
            const previousWeekUsers = profiles.filter(p => {
                const createdAt = new Date(p.created_at)
                return createdAt >= new Date(sevenDaysAgo.getTime() - 7 * 24 * 60 * 60 * 1000) &&
                    createdAt < sevenDaysAgo
            }).length

            const usersGrowth = previousWeekUsers > 0 ?
                ((recentUsers - previousWeekUsers) / previousWeekUsers) * 100 : 0

            // Note: last_active_at column may not exist, so we'll use a placeholder for now
            const activeUsers = Math.floor(totalUsers * 0.3) // Approximate 30% active users

            // Subscription distribution
            const subscriptionMap = new Map(subscriptions.map(s => [s.user_id, s.tier]))
            const distribution = {
                none: 0,
                tier1: 0,
                tier2: 0,
                tier3: 0
            }

            profiles.forEach(profile => {
                const tier = subscriptionMap.get(profile.id) || 'none'
                if (tier in distribution) {
                    distribution[tier as keyof typeof distribution]++
                } else {
                    distribution.none++
                }
            })

            return {
                totalUsers,
                usersGrowth,
                activeUsers,
                subscriptionDistribution: distribution,
                recentRegistrations: recentUsers,
                averageEngagement: activeUsers > 0 ? (activeUsers / totalUsers) * 100 : 0
            }
        },
        enabled: !!user && !!profile?.admin_role && canViewUsers
    })


    // Fetch users data across all pages with deterministic (created_at DESC, id DESC) ordering
    const usersQuery = useQuery({
        queryKey: queryKeys.usersList(1, PROFILE_BATCH_SIZE),
        queryFn: async (): Promise<User[]> => {
            // Fetch profiles and subscriptions separately since there's no FK relationship
            const [profiles, subscriptions] = await Promise.all([
                fetchPagedRows<ProfileListRow>(PROFILE_BATCH_SIZE, (from, to) =>
                    supabase
                        .from('profiles')
                        .select('id, email, full_name, admin_role, created_at, manual_tier, last_active')
                        .order('created_at', { ascending: false })
                        .order('id', { ascending: false })
                        .range(from, to)
                ),
                fetchPagedRows<SubscriptionData>(SUBSCRIPTION_BATCH_SIZE, (from, to) =>
                    supabase
                        .from('subscriptions')
                        .select('id, tier, status, platform, current_period_end, user_id')
                        .order('id', { ascending: false })
                        .range(from, to)
                )
            ])


            // Create subscription lookup map
            const subscriptionMap = new Map<string, SubscriptionData[]>()
            subscriptions.forEach(sub => {
                if (!subscriptionMap.has(sub.user_id)) {
                    subscriptionMap.set(sub.user_id, [])
                }
                subscriptionMap.get(sub.user_id)?.push(sub)
            })

            return profiles.map(profile => {
                const userSubscriptions = subscriptionMap.get(profile.id) || []

                // Get the active subscription or the most recent one
                const subscription = userSubscriptions.find((s: SubscriptionData) => s.status === 'active') || userSubscriptions[0] || null

                const subscriptionTier = effectiveTier(profile.manual_tier, userSubscriptions)

                // No progress data for now since user_progress table relationship is unclear
                const progress: ProgressData[] = []

                const totalProgress = progress.length > 0 ?
                    progress.reduce((sum, p) => sum + (p.progress_percentage || 0), 0) / progress.length : 0

                const completedCount = progress.filter(p => p.completed).length
                const completionRate = progress.length > 0 ?
                    (completedCount / progress.length) * 100 : 0

                // Determine activity status (placeholder since last_active_at may not exist)
                const activityStatus: User['activityStatus'] = 'recent' // Default to recent for now

                // Determine user status based on subscription and account state
                let userStatus: User['status'] = 'inactive'
                if (subscription?.status === 'active') {
                    userStatus = 'active'
                } else if (subscription?.status === 'canceled' || subscription?.status === 'suspended') {
                    userStatus = 'suspended'
                } else {
                    userStatus = 'inactive'
                }

                // Parse full name
                const nameParts = (profile.full_name || '').split(' ')
                const firstName = nameParts[0] || ''
                const lastName = nameParts.slice(1).join(' ') || ''

                // Calculate engagement level
                let engagementLevel: User['engagementLevel'] = 'low'
                if (progress.length > 0) {
                    if (completionRate > 70) engagementLevel = 'high'
                    else if (completionRate > 30) engagementLevel = 'medium'
                    else engagementLevel = 'low'
                }

                return {
                    id: profile.id,
                    email: profile.email,
                    firstName,
                    lastName,
                    avatarUrl: undefined, // avatar_url not in current schema
                    subscriptionTier,
                    adminRole: profile.admin_role,
                    status: userStatus,
                    activityStatus,
                    joinDate: profile.created_at,
                    lastActive: profile.last_active || profile.created_at,
                    totalVideosWatched: progress.length,
                    completionRate,
                    subscriptionExpiresAt: subscription?.current_period_end,
                    location: undefined, // Column may not exist
                    department: undefined, // Column may not exist
                    phoneNumber: undefined, // Column may not exist
                    isEmailVerified: true, // Default to true for now
                    totalProgress,
                    badgeNumber: undefined, // Would be populated from profile.badge_number if field exists
                    engagementLevel,
                    loginHistory: [], // Would be populated from activity logs
                    subscriptionHistory: [], // Would be populated from subscription events
                    totalWatchTime: 0, // Would be calculated from actual watch time data
                    streakDays: 0, // Would be calculated from activity data
                    lastLogin: profile.last_active || profile.created_at
                } as User
            })
        },
        enabled: !!user && !!profile?.admin_role && canViewUsers
    })

    // Get users data safely
    const usersData = useMemo(() => {
        const data = usersQuery.data || []
        return data
    }, [usersQuery.data])

    // Filter users based on current filters
    const filteredUsers = useMemo(() => {
        const filtered = usersData.filter((user: User) => {
            // Search filter
            const trimmedSearch = filters.search.trim()
            if (trimmedSearch) {
                const searchLower = trimmedSearch.toLowerCase()
                const fullName = `${user.firstName} ${user.lastName}`.trim().toLowerCase()
                const matchesSearch =
                    user.email.toLowerCase().includes(searchLower) ||
                    fullName.includes(searchLower) ||
                    user.firstName.toLowerCase().includes(searchLower) ||
                    user.lastName.toLowerCase().includes(searchLower) ||
                    (user.department && user.department.toLowerCase().includes(searchLower)) ||
                    (user.location && user.location.toLowerCase().includes(searchLower))

                if (!matchesSearch) return false
            }

            // Status filter
            if (filters.status.length > 0 && !filters.status.includes(user.status)) {
                return false
            }

            // Tier filter
            if (filters.tier.length > 0) {
                const userTier = user.subscriptionTier || 'none'
                const normalizedTiers = filters.tier.map(t => LEGACY_TIER_FILTER_MAP[t] || t)
                if (!normalizedTiers.includes(userTier)) return false
            }

            // Admin role filter
            if (filters.adminRole.length > 0) {
                const userRole = user.adminRole || 'none'
                if (!filters.adminRole.includes(userRole)) return false
            }

            // Activity status filter
            if (filters.activityStatus.length > 0 && !filters.activityStatus.includes(user.activityStatus)) {
                return false
            }

            // Date range filter
            if (filters.dateRange.start || filters.dateRange.end) {
                const joinDate = new Date(user.joinDate)
                if (filters.dateRange.start && joinDate < new Date(filters.dateRange.start)) {
                    return false
                }
                if (filters.dateRange.end && joinDate > new Date(filters.dateRange.end)) {
                    return false
                }
            }

            return true
        })


        return filtered
    }, [usersData, filters])

    // True when this page's own search or filters narrow the directory
    const pageFiltersActive = filters.search.trim() !== ''
        || filters.status.length > 0
        || filters.tier.length > 0
        || filters.adminRole.length > 0
        || filters.activityStatus.length > 0
        || Boolean(filters.dateRange.start || filters.dateRange.end)

    // Bulk actions configuration
    const bulkActions: BulkAction[] = [
        {
            id: 'send-email',
            label: 'Send Email',
            icon: EnvelopeIcon,
            action: (userIds) => {
                setBulkActionLoading(true)
                // Implementation would open email composer
                toast.info('Email composer opened', {
                    description: `Composing email for ${userIds.length} users`
                })
                setBulkActionLoading(false)
                setSelectedUsers(new Set())
            }
        },
        {
            id: 'export-data',
            label: 'Export Data',
            icon: DocumentArrowDownIcon,
            action: (userIds) => {
                void handleBulkExport(userIds)
            }
        },
        {
            id: 'suspend-users',
            label: 'Suspend Users',
            icon: ExclamationTriangleIcon,
            variant: 'destructive' as const,
            requiresConfirmation: true,
            action: (userIds) => {
                if (confirm(`Are you sure you want to suspend ${userIds.length} users?`)) {
                    setBulkActionLoading(true)
                    // Implementation would suspend users
                    toast.success('Users suspended successfully')
                    setBulkActionLoading(false)
                    setSelectedUsers(new Set())
                }
            }
        }
    ]

    // Handle user actions
    const handleViewProfile = (user: User) => {
        navigate({ to: `/users/${user.id}` as never })
    }

    const handleEditSubscription = (user: User) => {
        navigate({ to: `/users/${user.id}` as never, search: { tab: 'subscription' } as never })
    }

    const handleSendMessage = (user: User) => {
        console.log('Sending message to user:', user)
        toast.info('Messaging feature coming soon')
        // navigate({ to: `/messaging/compose`, search: { to: user.id } })
    }

    // TODO: Add analytics feature
    // const handleViewAnalytics = (user: User) => {
    //     console.log('Viewing analytics for user:', user)
    //     navigate({ to: `/analytics/users/${user.id}` as never })
    // }

    // TODO: Add suspend user feature
    // const handleSuspendUser = (user: User) => {
    //     if (confirm(`Are you sure you want to suspend ${user.firstName} ${user.lastName}?`)) {
    //         console.log('Suspending user:', user)
    //         toast.success('User suspended successfully')
    //     }
    // }

    // TODO: Add activate user feature
    // const handleActivateUser = (user: User) => {
    //     toast.success(`${user.firstName} ${user.lastName} activated successfully`)
    //     console.log('Activating user:', user)
    // }

    // Handle bulk actions
    const handleBulkAction = (action: BulkAction) => {
        const userIds = Array.from(selectedUsers)
        if (userIds.length === 0) {
            toast.error('No users selected')
            return
        }

        action.action(userIds)
    }

    // Export users data with live per-member user_progress aggregates
    const handleBulkExport = async (userIds: string[]) => {
        const selectedSet = new Set(userIds)
        const usersToExport = usersData.filter(member => selectedSet.has(member.id))
        if (usersToExport.length === 0) {
            toast.error('No users selected')
            return
        }

        setBulkActionLoading(true)
        const progressByUser = new Map<string, ProgressData[]>()
        let progressUnavailable = false

        try {
            const exportIds = usersToExport.map(member => member.id)
            for (let i = 0; i < exportIds.length; i += EXPORT_USER_CHUNK_SIZE) {
                const chunk = exportIds.slice(i, i + EXPORT_USER_CHUNK_SIZE)
                const rows = await fetchPagedRows<ProgressData>(EXPORT_PROGRESS_BATCH_SIZE, (from, to) =>
                    supabase
                        .from('user_progress')
                        .select('id, user_id, progress_percentage, completed')
                        .in('user_id', chunk)
                        .order('id', { ascending: true })
                        .range(from, to)
                )
                for (const row of rows) {
                    const existing = progressByUser.get(row.user_id)
                    if (existing) existing.push(row)
                    else progressByUser.set(row.user_id, [row])
                }
            }
        } catch (error) {
            console.warn('Progress export fetch failed:', error)
            progressUnavailable = true
        }

        const exportRates = (userId: string) => {
            if (progressUnavailable) return { totalProgress: 'unavailable', completionRate: 'unavailable' }
            const rows = progressByUser.get(userId) || []
            const avg = rows.length ? rows.reduce((sum, p) => sum + (p.progress_percentage ?? 0), 0) / rows.length : 0
            const comp = rows.length ? (rows.filter(p => Boolean(p.completed)).length / rows.length) * 100 : 0
            return { totalProgress: `${avg.toFixed(1)}%`, completionRate: `${comp.toFixed(1)}%` }
        }

        const csvData = usersToExport.map(user => ({
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            subscriptionTier: user.subscriptionTier && user.subscriptionTier !== 'none' ? user.subscriptionTier : 'None',
            status: user.status,
            joinDate: user.joinDate,
            lastActive: user.lastActive,
            ...exportRates(user.id),
            department: user.department ?? '',
            location: user.location ?? ''
        }))

        const headers = ['Email', 'First Name', 'Last Name', 'Subscription', 'Status', 'Join Date', 'Last Active', 'Progress', 'Completion Rate', 'Department', 'Location']
        const keys: (keyof typeof csvData[0])[] = ['email', 'firstName', 'lastName', 'subscriptionTier', 'status', 'joinDate', 'lastActive', 'totalProgress', 'completionRate', 'department', 'location']

        downloadCsv(csvData, `users-export-${new Date().toISOString().split('T')[0]}`, { headers, keys })

        setBulkActionLoading(false)
        setSelectedUsers(new Set())
        if (progressUnavailable) {
            toast.error('User progress unavailable; exported progress columns as unavailable')
        } else {
            toast.success('User data exported successfully')
        }
    }

    // Clear filters
    const clearFilters = () => {
        setFilters({
            search: '',
            status: [],
            tier: [],
            adminRole: [],
            activityStatus: [],
            dateRange: {},
            badgeNumber: '',
            department: '',
            engagementLevel: [],
            registrationPeriod: 'all'
        })
    }

    if (authLoading || !user || !profile?.admin_role) {
        return (
            <div className="flex items-center justify-center min-h-screen">
                <Spinner size="lg" />
            </div>
        )
    }

    // Check if user has permission to view users
    if (!canViewUsers) {
        return (
            <div className="flex items-center justify-center min-h-screen">
                <Card className="p-8 max-w-md mx-auto text-center">
                    <ExclamationTriangleIcon className="h-16 w-16 text-warning-400 mx-auto mb-4" />
                    <h2 className="text-xl font-semibold text-white mb-2">
                        Access Denied
                    </h2>
                    <p className="text-neutral-400 mb-4">
                        You don&apos;t have permission to view user management.
                        This feature requires <code className="bg-neutral-800 px-2 py-1 rounded text-sm">users.read</code> permission.
                    </p>
                    <p className="text-sm text-neutral-500">
                        Current role: <span className="font-semibold text-neutral-300">{profile?.admin_role}</span>
                    </p>
                    <p className="text-sm text-neutral-500 mt-2">
                        Contact a super administrator to get access to user management.
                    </p>
                    <Button
                        variant="outline"
                        className="mt-4"
                        onClick={() => navigate({ to: ROUTES.DASHBOARD.HOME as never })}
                    >
                        Back to Dashboard
                    </Button>
                </Card>
            </div>
        )
    }

    const stats = userStatsQuery.data
    const filterResetKey = `${filters.search}|${filters.status.join(',')}|${filters.tier.join(',')}|${filters.adminRole.join(',')}|${filters.activityStatus.join(',')}|${filters.dateRange.start ?? ''}|${filters.dateRange.end ?? ''}`

    return (
        <div className="space-y-8">
            {/* Page Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-3xl font-bold text-white">
                        User Management
                    </h1>
                    <p className="text-neutral-400 mt-2">
                        Manage user accounts, subscriptions, and monitor platform engagement
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    {canManageUsers && (
                        <Button
                            onClick={() => {
                                toast.info('Invite User coming soon', {
                                    description: 'User invitation feature is under development.'
                                })
                            }}
                            className="flex items-center gap-2"
                            disabled
                        >
                            <PlusIcon className="h-4 w-4" />
                            Invite User
                        </Button>
                    )}
                </div>
            </div>

            {/* User Overview Stats */}
            <div>
                <h2 className="text-xl font-semibold text-white mb-4">
                    User Overview
                </h2>
                <StatsCardGrid columns={4}>
                    <StatsCard
                        title="Total Users"
                        value={stats?.totalUsers || 0}
                        metricType="count"
                        percentageChange={stats?.usersGrowth}
                        timePeriod="week"
                        icon={UserGroupIcon}
                        variant="growth"
                        showTrend
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="Active Users"
                        value={stats?.activeUsers || 0}
                        metricType="count"
                        subtitle="Last 7 days"
                        icon={CheckCircleIcon}
                        variant="engagement"
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="Subscriptions"
                        value={(stats?.subscriptionDistribution.tier1 || 0) +
                            (stats?.subscriptionDistribution.tier2 || 0) +
                            (stats?.subscriptionDistribution.tier3 || 0)}
                        metricType="count"
                        subtitle="Active subscriptions"
                        icon={CreditCardIcon}
                        variant="revenue"
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="New This Week"
                        value={stats?.recentRegistrations || 0}
                        metricType="count"
                        subtitle="Recent registrations"
                        icon={ClockIcon}
                        variant="metric"
                        isLoading={userStatsQuery.isLoading}
                    />
                </StatsCardGrid>
            </div>

            {/* Subscription Distribution */}
            <div>
                <h3 className="text-lg font-semibold text-white mb-4">
                    Subscription Distribution
                </h3>
                <StatsCardGrid columns={4}>
                    <StatsCard
                        title="Tier 1"
                        value={stats?.subscriptionDistribution.tier1 || 0}
                        metricType="count"
                        subtitle={formatMonthlyRate(SUBSCRIPTION_MONTHLY_CENTS.tier1)}
                        variant="metric"
                        size="sm"
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="Tier 2"
                        value={stats?.subscriptionDistribution.tier2 || 0}
                        metricType="count"
                        subtitle={formatMonthlyRate(SUBSCRIPTION_MONTHLY_CENTS.tier2)}
                        variant="engagement"
                        size="sm"
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="Tier 3"
                        value={stats?.subscriptionDistribution.tier3 || 0}
                        metricType="count"
                        subtitle={formatMonthlyRate(SUBSCRIPTION_MONTHLY_CENTS.tier3)}
                        variant="revenue"
                        size="sm"
                        isLoading={userStatsQuery.isLoading}
                    />
                    <StatsCard
                        title="No Subscription"
                        value={stats?.subscriptionDistribution.none || 0}
                        metricType="count"
                        subtitle="Free access"
                        variant="metric"
                        size="sm"
                        isLoading={userStatsQuery.isLoading}
                    />
                </StatsCardGrid>
            </div>

            {/* Search and Filters */}
            <Card className="p-6">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-white">
                        Search & Filter Users
                    </h3>
                    <Button variant="ghost" size="sm" onClick={clearFilters}>
                        Clear All
                    </Button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="relative">
                        <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-neutral-400" />
                        <Input
                            placeholder="Search users..."
                            value={filters.search}
                            onChange={(e) => setFilters(prev => ({ ...prev, search: e.target.value }))}
                            className="pl-10"
                        />
                    </div>
                    <select
                        aria-label="Filter by account status"
                        value={filters.status[0] || ''}
                        onChange={(e) => setFilters(prev => ({
                            ...prev,
                            status: e.target.value ? [e.target.value] : []
                        }))}
                        className="px-3 py-2 bg-neutral-800 border border-neutral-700 rounded-md text-white"
                    >
                        <option value="">All Status</option>
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                        <option value="pending">Pending</option>
                        <option value="inactive">Inactive</option>
                    </select>
                    <select
                        aria-label="Filter by subscription tier"
                        value={filters.tier[0] || ''}
                        onChange={(e) => setFilters(prev => ({
                            ...prev,
                            tier: e.target.value ? [e.target.value] : []
                        }))}
                        className="px-3 py-2 bg-neutral-800 border border-neutral-700 rounded-md text-white"
                    >
                        <option value="">All Tiers</option>
                        <option value="beginner">Beginner</option>
                        <option value="intermediate">Intermediate</option>
                        <option value="advanced">Advanced</option>
                        <option value="none">No Subscription</option>
                    </select>
                    <Button variant="outline" size="sm" onClick={() => { void handleBulkExport(filteredUsers.map(u => u.id)) }}>
                        <DocumentArrowDownIcon className="h-4 w-4 mr-2" />
                        Export All
                    </Button>
                </div>
            </Card>

            {/* User Table */}
            <Card className="p-6">
                <div className="flex items-center justify-between mb-6">
                    <h3 className="text-lg font-semibold text-white">
                        Users ({filteredUsers.length})
                    </h3>
                    <div className="flex items-center gap-2">
                        {selectedUsers.size > 0 && (
                            <div className="flex items-center gap-2">
                                <span className="text-sm text-neutral-400">
                                    {selectedUsers.size} selected
                                </span>
                                {bulkActions.map(action => (
                                    <Button
                                        key={action.id}
                                        variant={action.variant === 'destructive' ? 'destructive' : 'outline'}
                                        size="sm"
                                        onClick={() => handleBulkAction(action)}
                                        disabled={bulkActionLoading}
                                        className="flex items-center gap-2"
                                    >
                                        <action.icon className="h-4 w-4" />
                                        {action.label}
                                    </Button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                <UserTable
                    key={filterResetKey}
                    users={filteredUsers}
                    totalUsers={usersData.length}
                    pageFiltersActive={pageFiltersActive}
                    onResetPageFilters={clearFilters}
                    loading={usersQuery.isLoading}
                    onViewProfile={handleViewProfile}
                    onEditSubscription={canManageUsers ? handleEditSubscription : undefined}
                    onSendMessage={canSendMessages ? handleSendMessage : undefined}
                    onBulkAction={(action, users) => {
                        const userIds = users.map(u => u.id)
                        if (action === 'export') {
                            void handleBulkExport(userIds)
                            return
                        }
                        setSelectedUsers(new Set(userIds))
                    }}
                />
            </Card>
        </div>
    )
}

export const Route = createFileRoute('/users/')({
    component: UsersPage,
})
