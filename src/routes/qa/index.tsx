/**
 * Evolution Combatives - Q&A Management Dashboard
 * Comprehensive question and answer management for tactical training platform
 *
 * @description Admin dashboard for managing user questions and providing expert answers
 * @author Evolution Combatives
 */

import { useRef, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '@/src/hooks/useAuth'
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog'
import { Card } from '@/src/components/ui/card'
import { Button } from '@/src/components/ui/button'
import { Input } from '@/src/components/ui/input'
import { Badge } from '@/src/components/ui/badge'
import { Avatar } from '@/src/components/ui/avatar'
import { QaVideoThumbnail } from '@/src/components/video/qa-video-thumbnail'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/src/components/ui/table'
import { LoadingOverlay } from '@/src/components/ui/loading'
import { createClientComponentClient } from '@/src/lib/supabase-browser'
import { getTierPrice, type SubscriptionTier } from '@/src/lib/shared/constants/subscriptionTiers'
import { queryKeys } from '@/src/lib/query-client'

// Icons
import {
    MagnifyingGlassIcon,
    FunnelIcon,
    ChatBubbleLeftIcon,
    ClockIcon,
    CheckCircleIcon,
    ArrowUpIcon,
    ArrowDownIcon,
    EyeIcon,
    PencilIcon,
    XMarkIcon,
    StarIcon,
    TagIcon,
    VideoCameraIcon,
    CreditCardIcon
} from '@heroicons/react/24/outline'

export function normalizeQaUserTier(tier?: string | null): SubscriptionTier {
    switch (tier) {
        case 'tier1':
        case 'basic':
        case 'beginner':
            return 'tier1'
        case 'tier2':
        case 'intermediate':
            return 'tier2'
        case 'tier3':
        case 'advanced':
            return 'tier3'
        default:
            return 'none'
    }
}

const qaTiers = {
    tier1: { label: 'Tier 1', variant: 'info' },
    tier2: { label: 'Tier 2', variant: 'warning' },
    tier3: { label: 'Tier 3', variant: 'success' },
    none: { label: 'None', variant: 'secondary' },
} as const

export function getQaTierBadgeVariant(tier?: string | null) {
    return qaTiers[normalizeQaUserTier(tier)].variant
}

export function getQaTierLabel(tier?: string | null): string {
    return qaTiers[normalizeQaUserTier(tier)].label
}

const tierOptions = (['tier1', 'tier2', 'tier3', 'none'] as const).map(value => ({
    value,
    label: value === 'none' ? getQaTierLabel(value) : `${getQaTierLabel(value)} ($${getTierPrice(value).toFixed(2)}/mo)`,
}))

// TypeScript interfaces
interface QuestionWithRelations {
    id: string
    title: string
    content: string
    status: 'pending' | 'answered' | 'closed'
    priority: 'low' | 'medium' | 'high' | 'urgent'
    category: string
    video_id?: string
    video_timestamp?: number
    upvotes: number
    created_at: string
    updated_at: string
    user_id: string
    user?: {
        id: string
        full_name: string
        email: string
        avatar_url?: string
        subscription_tier?: string | null
        admin_role?: string
    }
    video?: {
        id: string
        title: string
        duration: number
        category?: {
            name: string
            discipline?: {
                name: string
            }
        }
    }
    answers?: Answer[]
    tags?: string[]
}

interface Answer {
    id: string
    content: string
    is_official: boolean
    upvotes: number
    created_at: string
    admin_id: string
    admin?: {
        full_name: string
        email: string
        avatar_url?: string
    }
}

interface QAFilters {
    search: string
    status: string[]
    priority: string[]
    category: string[]
    userTier: string[]
    videoId?: string
    dateRange: {
        start?: string
        end?: string
    }
    hasAnswers: 'all' | 'answered' | 'unanswered'
    sortBy: 'created_at' | 'updated_at' | 'priority' | 'upvotes'
    sortOrder: 'asc' | 'desc'
}

interface QAStats {
    totalQuestions: number
    pendingQuestions: number
    answeredQuestions: number
    avgResponseTime: number
    topCategories: { name: string; count: number }[]
    questionsGrowth: number
}

interface BulkAction {
    id: string
    label: string
    icon: React.ComponentType<{ className?: string }>
    action: (questionIds: string[]) => void
    variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'success' | 'warning'
    requiresConfirmation?: boolean
}

class StatusUpdateError extends Error {}

export function answerErrorMessage(error: Error) {
    return error instanceof StatusUpdateError ? error.message : 'Failed to post answer'
}

// Keep the confirmed insert across automatic and manual status retries in this editor.
export function useSaveAnswer() {
    const pending = useRef(new Map<string, string>())
    const supabase = createClientComponentClient()
    return async (questionId: string, adminId: string, content: string, isOfficial: boolean) => {
        const row = { question_id: questionId, admin_id: adminId, content, is_official: isOfficial }
        const key = JSON.stringify(row)
        let answerId = pending.current.get(key)
        if (!answerId) {
            const { data, error } = await supabase.from('answers').insert(row as never).select('id').single()
            if (error) throw error
            answerId = (data as unknown as { id: string }).id
            pending.current.set(key, answerId)
        }

        const { error } = await supabase.from('questions')
            .update({ status: 'answered', answered: true, updated_at: new Date().toISOString() } as never)
            .eq('id', questionId).select('id').single()
        if (error) throw new StatusUpdateError('Answer saved. Retry the same reply to update the question status.')
        pending.current.delete(key)
        return answerId
    }
}

function QAManagementPage() {
    const navigate = useNavigate()
    const { user, profile, hasPermission, isLoading: authLoading } = useAuth()
    const queryClient = useQueryClient()
    const supabase = createClientComponentClient()

    // State
    const [filters, setFilters] = useState<QAFilters>({
        search: '',
        status: [],
        priority: [],
        category: [],
        userTier: [],
        dateRange: {},
        hasAnswers: 'all',
        sortBy: 'created_at',
        sortOrder: 'desc'
    })
    const [selectedQuestions, setSelectedQuestions] = useState<Set<string>>(new Set())
    const [showFilters, setShowFilters] = useState(false)
    const [bulkActionLoading, setBulkActionLoading] = useState(false)
    const saveAnswer = useSaveAnswer()
    const [selectedQuestion, setSelectedQuestion] = useState<QuestionWithRelations | null>(null)
    const [drafts, setDrafts] = useState<Record<string, string>>({})
    const newAnswer = selectedQuestion ? drafts[selectedQuestion.id] ?? '' : ''

    // Check permissions
    const canAnswerQuestions = hasPermission('qa.write')
    const canViewAnalytics = hasPermission('analytics.read')

    // Fetch Q&A statistics
    const qaStatsQuery = useQuery({
        queryKey: [...queryKeys.all, 'qa', 'stats'],
        queryFn: async (): Promise<QAStats> => {
            const [questionsResult, categoriesResult] = await Promise.all([
                supabase
                    .from('questions')
                    .select('id, status, created_at, category')
                    .order('created_at', { ascending: false }),

                supabase
                    .from('questions')
                    .select('category')
                    .not('category', 'is', null)
            ])

            if (questionsResult.error) throw questionsResult.error
            if (categoriesResult.error) throw categoriesResult.error

            const questions = (questionsResult.data || []) as unknown as Array<{
                id: string
                status: string
                created_at: string
                category: string
            }>
            const categories = (categoriesResult.data || []) as unknown as Array<{ category: string }>

            const now = new Date()
            const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

            // Calculate metrics
            const totalQuestions = questions.length
            const pendingQuestions = questions.filter(q => q.status === 'pending').length
            const answeredQuestions = questions.filter(q => q.status === 'answered').length
            const recentQuestions = questions.filter(q =>
                new Date(q.created_at) >= sevenDaysAgo
            ).length
            const previousWeekQuestions = questions.filter(q => {
                const createdAt = new Date(q.created_at)
                return createdAt >= new Date(sevenDaysAgo.getTime() - 7 * 24 * 60 * 60 * 1000) &&
                    createdAt < sevenDaysAgo
            }).length

            const questionsGrowth = previousWeekQuestions > 0 ?
                ((recentQuestions - previousWeekQuestions) / previousWeekQuestions) * 100 : 0

            // Top categories
            const categoryCount = categories.reduce((acc, item) => {
                acc[item.category] = (acc[item.category] || 0) + 1
                return acc
            }, {} as Record<string, number>)

            const topCategories = Object.entries(categoryCount)
                .map(([name, count]) => ({ name, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 5)

            return {
                totalQuestions,
                pendingQuestions,
                answeredQuestions,
                avgResponseTime: 24, // Would calculate from actual data
                topCategories,
                questionsGrowth
            }
        },
        enabled: !!user && !!profile?.admin_role
    })

    // Fetch questions with relations
    const { search, userTier, hasAnswers, ...serverFilters } = filters
    const allPages = !!search || userTier.length > 0 || hasAnswers !== 'all'
    const questionsQuery = useQuery({
        queryKey: [...queryKeys.all, 'qa', 'list', serverFilters, allPages],
        queryFn: async ({ signal }): Promise<QuestionWithRelations[]> => {
            let query = supabase
                .from('questions')
                .select(`
                    *,
                    user:profiles!questions_user_profile_id_fkey(
                        id,
                        full_name,
                        email,
                        avatar_url,
                        subscription_tier
                    ),
                    video:videos(
                        id,
                        title,
                        duration:duration_seconds,
                        category:categories!videos_category_id_fkey(
                            name,
                            discipline:disciplines!categories_discipline_id_fkey(name)
                        )
                    ),
                    answers(
                        *,
                        admin:profiles!answers_admin_profile_id_fkey(
                            full_name,
                            email,
                            avatar_url
                        )
                    )
                `)

            // Apply filters
            if (filters.status.length > 0) {
                query = query.in('status', filters.status)
            }

            if (filters.priority.length > 0) {
                query = query.in('priority', filters.priority)
            }

            if (filters.category.length > 0) {
                query = query.in('category', filters.category)
            }

            if (filters.videoId) {
                query = query.eq('video_id', filters.videoId)
            }

            if (filters.dateRange.start) {
                query = query.gte('created_at', filters.dateRange.start)
            }

            if (filters.dateRange.end) {
                query = query.lte('created_at', filters.dateRange.end)
            }

            // Apply sorting
            query = query.order(filters.sortBy, { ascending: filters.sortOrder === 'asc' })
                .order('id').abortSignal(signal)
            const rows: QuestionWithRelations[] = []
            const pageSize = 100
            for (;;) {
                const { data, error } = await query.range(rows.length, rows.length + pageSize - 1)
                if (error) throw error
                rows.push(...(data as unknown as QuestionWithRelations[]))
                if (!allPages || data.length < pageSize) return rows
            }
        },
        select: (questions) => {
            // Apply client-side filters
            if (filters.search) {
                const searchLower = filters.search.toLowerCase()
                questions = questions.filter(q =>
                    q.title?.toLowerCase().includes(searchLower) ||
                    q.content?.toLowerCase().includes(searchLower) ||
                    q.user?.full_name?.toLowerCase().includes(searchLower) ||
                    q.user?.email?.toLowerCase().includes(searchLower) ||
                    q.answers?.some(a => a.content?.toLowerCase().includes(searchLower))
                )
            }

            if (filters.userTier.length > 0) {
                questions = questions.filter(q =>
                    filters.userTier.includes(normalizeQaUserTier(q.user?.subscription_tier))
                )
            }

            if (filters.hasAnswers !== 'all') {
                questions = questions.filter(q => {
                    const hasAnswers = q.answers && q.answers.length > 0
                    return filters.hasAnswers === 'answered' ? hasAnswers : !hasAnswers
                })
            }

            return questions
        },
        enabled: !!user && !!profile?.admin_role
    })

    const closeAnswer = () => {
        if (selectedQuestion) setDrafts(previous => {
            const next = { ...previous }
            delete next[selectedQuestion.id]
            return next
        })
        setSelectedQuestion(null)
    }

    // Answer question mutation
    const answerQuestionMutation = useMutation({
        mutationFn: ({ questionId, content, isOfficial }: {
            questionId: string
            content: string
            isOfficial: boolean
        }) => saveAnswer(questionId, user!.id, content, isOfficial),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: [...queryKeys.all, 'qa', 'list'] })
            queryClient.invalidateQueries({ queryKey: [...queryKeys.all, 'qa', 'stats'] })
            closeAnswer()
            toast.success('Answer posted successfully')
        },
        onError: error => { toast.error(answerErrorMessage(error)) }
    })

    // Update question status mutation
    const updateQuestionMutation = useMutation({
        mutationFn: async ({ questionIds, updates }: {
            questionIds: string[]
            updates: Partial<QuestionWithRelations>
        }) => {
            const { error } = await supabase
                .from('questions')
                .update({
                    ...updates,
                    updated_at: new Date().toISOString()
                } as never)
                .in('id', questionIds)

            if (error) throw error
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: [...queryKeys.all, 'qa', 'list'] })
            queryClient.invalidateQueries({ queryKey: [...queryKeys.all, 'qa', 'stats'] })
            setSelectedQuestions(new Set())
            toast.success('Questions updated successfully')
        },
        onError: (error: Error) => {
            toast.error('Failed to update questions', {
                description: error.message
            })
        }
    })

    const questions = questionsQuery.data || []
    const visibleSelected = questions.filter(q => selectedQuestions.has(q.id)).map(q => q.id)
    const stats = qaStatsQuery.data

    // Filter options
    const statusOptions = [
        { value: 'pending', label: 'Pending', color: 'warning' },
        { value: 'answered', label: 'Answered', color: 'success' },
        { value: 'closed', label: 'Closed', color: 'secondary' }
    ]

    const priorityOptions = [
        { value: 'low', label: 'Low', color: 'secondary' },
        { value: 'medium', label: 'Medium', color: 'info' },
        { value: 'high', label: 'High', color: 'warning' },
        { value: 'urgent', label: 'Urgent', color: 'error' }
    ]

    // Bulk actions
    const bulkActions: BulkAction[] = [
        {
            id: 'mark_answered',
            label: 'Mark as Answered',
            icon: CheckCircleIcon,
            action: (questionIds) => updateQuestionMutation.mutate({
                questionIds,
                updates: { status: 'answered' }
            })
        },
        {
            id: 'mark_pending',
            label: 'Mark as Pending',
            icon: ClockIcon,
            action: (questionIds) => updateQuestionMutation.mutate({
                questionIds,
                updates: { status: 'pending' }
            })
        },
        {
            id: 'set_high_priority',
            label: 'Set High Priority',
            icon: ArrowUpIcon,
            action: (questionIds) => updateQuestionMutation.mutate({
                questionIds,
                updates: { priority: 'high' }
            })
        },
        {
            id: 'close_questions',
            label: 'Close Questions',
            icon: XMarkIcon,
            action: (questionIds) => updateQuestionMutation.mutate({
                questionIds,
                updates: { status: 'closed' }
            }),
            variant: 'destructive',
            requiresConfirmation: true
        }
    ]

    // Handle bulk action
    const handleBulkAction = async (action: BulkAction) => {
        if (visibleSelected.length === 0) {
            toast.error('Please select questions first')
            return
        }

        if (action.requiresConfirmation) {
            const confirmed = confirm(`Are you sure you want to ${action.label.toLowerCase()} ${visibleSelected.length} question(s)?`)
            if (!confirmed) return
        }

        setBulkActionLoading(true)
        try {
            action.action(visibleSelected)
        } finally {
            setBulkActionLoading(false)
        }
    }

    // Handle question selection
    const handleSelectQuestion = (questionId: string, selected: boolean) => {
        const newSelected = new Set(selectedQuestions)
        if (selected) {
            newSelected.add(questionId)
        } else {
            newSelected.delete(questionId)
        }
        setSelectedQuestions(newSelected)
    }

    const handleSelectAll = (selected: boolean) => {
        if (selected) {
            setSelectedQuestions(new Set(questions.map(q => q.id)))
        } else {
            setSelectedQuestions(new Set())
        }
    }

    const handleSubmitAnswer = () => {
        if (!selectedQuestion || !newAnswer.trim()) return

        answerQuestionMutation.mutate({
            questionId: selectedQuestion.id,
            content: newAnswer.trim(),
            isOfficial: true
        })
    }

    // Clear filters
    const clearFilters = () => {
        setFilters({
            search: '',
            status: [],
            priority: [],
            category: [],
            userTier: [],
            dateRange: {},
            hasAnswers: 'all',
            sortBy: 'created_at',
            sortOrder: 'desc'
        })
    }

    // Format timestamp for video
    const formatTimestamp = (seconds: number) => {
        const minutes = Math.floor(seconds / 60)
        const remainingSeconds = seconds % 60
        return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
    }

    if (authLoading) {
        return (
            <main id="main-content" className="flex items-center justify-center min-h-screen">
                <LoadingOverlay isVisible={true} />
            </main>
        )
    }

    // Q&A is support_admin + super_admin only — see ROUTE_CONFIG.roleAccess
    if (!user || !profile?.admin_role || profile.admin_role === 'content_admin') {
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
                        Your account does not have permission to manage Q&A.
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

    return (
        <main id="main-content" className="space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-y-3">
                <div>
                    <h1 className="text-3xl font-bold text-white">Q&A Management</h1>
                    <p className="text-neutral-400 mt-1">
                        Manage user questions and provide expert answers
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    <Button
                        variant="outline"
                        onClick={() => setShowFilters(!showFilters)}
                        className="flex items-center gap-2"
                    >
                        <FunnelIcon className="h-4 w-4" />
                        Filters
                    </Button>
                    {canViewAnalytics && (
                        <Button
                            variant="outline"
                            onClick={() => {
                                toast.info('Q&A Analytics coming soon', {
                                    description: 'This feature is under development.'
                                })
                            }}
                            disabled
                        >
                            View Analytics
                        </Button>
                    )}
                </div>
            </div>

            {/* Statistics Cards */}
            {stats && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                    <Card className="p-6">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-neutral-400">Total Questions</p>
                                <p className="text-2xl font-bold text-white">{stats.totalQuestions}</p>
                                <p className={`text-sm ${stats.questionsGrowth >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                    {stats.questionsGrowth >= 0 ? '+' : ''}{stats.questionsGrowth.toFixed(1)}% this week
                                </p>
                            </div>
                            <ChatBubbleLeftIcon className="h-8 w-8 text-neutral-400" />
                        </div>
                    </Card>

                    <Card className="p-6">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-neutral-400">Pending Questions</p>
                                <p className="text-2xl font-bold text-yellow-400">{stats.pendingQuestions}</p>
                                <p className="text-sm text-neutral-400">Need attention</p>
                            </div>
                            <ClockIcon className="h-8 w-8 text-yellow-400" />
                        </div>
                    </Card>

                    <Card className="p-6">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-neutral-400">Answered Questions</p>
                                <p className="text-2xl font-bold text-green-400">{stats.answeredQuestions}</p>
                                <p className="text-sm text-neutral-400">
                                    {stats.totalQuestions > 0 ?
                                        Math.round((stats.answeredQuestions / stats.totalQuestions) * 100) : 0}% response rate
                                </p>
                            </div>
                            <CheckCircleIcon className="h-8 w-8 text-green-400" />
                        </div>
                    </Card>

                    <Card className="p-6">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-neutral-400">Avg Response Time</p>
                                <p className="text-2xl font-bold text-blue-400">{stats.avgResponseTime}h</p>
                                <p className="text-sm text-neutral-400">Target: &lt;24h</p>
                            </div>
                            <StarIcon className="h-8 w-8 text-blue-400" />
                        </div>
                    </Card>
                </div>
            )}

            {/* Search and Filters */}
            <Card className="p-3 max-[360px]:px-1.5 sm:p-6">
                <div className="@container space-y-4">
                    {/* Search Bar */}
                    <div className="grid grid-cols-1 items-center gap-3 @min-[17rem]:grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[minmax(0,1fr)_auto_auto] @xl:gap-4">
                        <div className="relative col-span-full min-w-0 @xl:col-span-1">
                            <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-neutral-400" />
                            <Input
                                aria-label="Search questions, answers, or users"
                                placeholder="Search questions, answers, or users..."
                                value={filters.search}
                                onChange={(e) => setFilters(prev => ({ ...prev, search: e.target.value }))}
                                className="pl-10"
                            />
                        </div>
                        <select
                            aria-label="Sort questions"
                            value={filters.sortBy}
                            onChange={(e) => setFilters(prev => ({
                                ...prev,
                                sortBy: e.target.value as QAFilters['sortBy']
                            }))}
                            className="w-full min-w-0 px-2 py-2 sm:px-3 bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 rounded-md text-neutral-900 dark:text-neutral-50"
                        >
                            <option value="created_at">Sort by Date</option>
                            <option value="priority">Sort by Priority</option>
                            <option value="upvotes">Sort by Upvotes</option>
                            <option value="updated_at">Sort by Last Updated</option>
                        </select>
                        <Button
                            variant="outline"
                            aria-label={filters.sortOrder === 'asc' ? 'Sort descending' : 'Sort ascending'}
                            title={filters.sortOrder === 'asc' ? 'Sort descending' : 'Sort ascending'}
                            onClick={() => setFilters(prev => ({
                                ...prev,
                                sortOrder: prev.sortOrder === 'asc' ? 'desc' : 'asc'
                            }))}
                        >
                            {filters.sortOrder === 'asc' ? <ArrowUpIcon className="h-4 w-4" /> : <ArrowDownIcon className="h-4 w-4" />}
                        </Button>
                    </div>

                    {/* Filter Pills */}
                    {showFilters && (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 p-4 bg-neutral-50 dark:bg-neutral-800 rounded-lg">
                            <div>
                                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">Status</label>
                                <div className="space-y-1">
                                    {statusOptions.map(option => (
                                        <label key={option.value} className="flex items-center gap-2 min-h-6 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={filters.status.includes(option.value)}
                                                onChange={(e) => {
                                                    const newStatus = e.target.checked
                                                        ? [...filters.status, option.value]
                                                        : filters.status.filter(s => s !== option.value)
                                                    setFilters(prev => ({ ...prev, status: newStatus }))
                                                }}
                                                className="rounded border-neutral-600"
                                            />
                                            <span className="text-sm text-neutral-700 dark:text-neutral-300">{option.label}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">Priority</label>
                                <div className="space-y-1">
                                    {priorityOptions.map(option => (
                                        <label key={option.value} className="flex items-center gap-2 min-h-6 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={filters.priority.includes(option.value)}
                                                onChange={(e) => {
                                                    const newPriority = e.target.checked
                                                        ? [...filters.priority, option.value]
                                                        : filters.priority.filter(p => p !== option.value)
                                                    setFilters(prev => ({ ...prev, priority: newPriority }))
                                                }}
                                                className="rounded border-neutral-600"
                                            />
                                            <span className="text-sm text-neutral-700 dark:text-neutral-300">{option.label}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">User Tier</label>
                                <div className="space-y-1">
                                    {tierOptions.map(option => (
                                        <label key={option.value} className="flex items-center gap-2 min-h-6 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={filters.userTier.includes(option.value)}
                                                onChange={(e) => {
                                                    const newTier = e.target.checked
                                                        ? [...filters.userTier, option.value]
                                                        : filters.userTier.filter(t => t !== option.value)
                                                    setFilters(prev => ({ ...prev, userTier: newTier }))
                                                }}
                                                className="rounded border-neutral-600"
                                            />
                                            <span className="text-sm text-neutral-700 dark:text-neutral-300">{option.label}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label htmlFor="qa-filter-answer-status" className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">Answer Status</label>
                                <select
                                    id="qa-filter-answer-status"
                                    value={filters.hasAnswers}
                                    onChange={(e) => setFilters(prev => ({
                                        ...prev,
                                        hasAnswers: e.target.value as QAFilters['hasAnswers']
                                    }))}
                                    className="w-full px-3 py-2 bg-white dark:bg-neutral-700 border border-neutral-300 dark:border-neutral-600 rounded-md text-neutral-900 dark:text-neutral-50"
                                >
                                    <option value="all">All Questions</option>
                                    <option value="answered">Answered Only</option>
                                    <option value="unanswered">Unanswered Only</option>
                                </select>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={clearFilters}
                                    className="w-full mt-2"
                                >
                                    Clear Filters
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </Card>

            {/* Bulk Actions */}
            {visibleSelected.length > 0 && (
                <Card className="p-4">
                    <div className="flex items-center justify-between">
                        <span className="text-sm text-neutral-400">
                            {visibleSelected.length} question(s) selected
                        </span>
                        <div className="flex items-center gap-2">
                            {bulkActions.map(action => (
                                <Button
                                    key={action.id}
                                    variant={action.variant || 'outline'}
                                    size="sm"
                                    onClick={() => handleBulkAction(action)}
                                    disabled={bulkActionLoading || updateQuestionMutation.isPending}
                                    className="flex items-center gap-1"
                                >
                                    <action.icon className="h-3 w-3" />
                                    {action.label}
                                </Button>
                            ))}
                        </div>
                    </div>
                </Card>
            )}

            {/* Questions Table */}
            <Card className="overflow-x-auto overflow-y-visible">
                {questionsQuery.isLoading ? (
                    <div className="p-8">
                        <LoadingOverlay isVisible={true} />
                    </div>
                ) : questions.length === 0 ? (
                    <div className="p-8 text-center">
                        <ChatBubbleLeftIcon className="h-12 w-12 text-neutral-400 mx-auto mb-4" />
                        <h2 className="text-lg font-medium text-white mb-2">No questions found</h2>
                        <p className="text-neutral-400">Try adjusting your filters or search terms.</p>
                    </div>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-12">
                                    <span className="sr-only">Select</span>
                                    <label className="inline-flex -m-1.5 p-1.5 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            aria-label="Select all questions"
                                            checked={questions.length > 0 && questions.every(q => selectedQuestions.has(q.id))}
                                            onChange={(e) => handleSelectAll(e.target.checked)}
                                            className="rounded border-neutral-600"
                                        />
                                    </label>
                                </TableHead>
                                <TableHead>Question</TableHead>
                                <TableHead>User</TableHead>
                                <TableHead>Video Context</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Priority</TableHead>
                                <TableHead>Answers</TableHead>
                                <TableHead>Created</TableHead>
                                <TableHead>Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {questions.map(question => (
                                <TableRow key={question.id}>
                                    <TableCell>
                                        <label className="inline-flex -m-1.5 p-1.5 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                aria-label={`Select question: ${question.title}`}
                                                checked={selectedQuestions.has(question.id)}
                                                onChange={(e) => handleSelectQuestion(question.id, e.target.checked)}
                                                className="rounded border-neutral-600"
                                            />
                                        </label>
                                    </TableCell>
                                    <TableCell>
                                        <div className="max-w-md">
                                            <h2 className="font-medium text-white mb-1">{question.title}</h2>
                                            <p className="text-sm text-neutral-400 line-clamp-2">
                                                {question.content}
                                            </p>
                                            <div className="flex items-center gap-2 mt-2">
                                                <Badge variant="secondary" size="sm">
                                                    <TagIcon className="h-3 w-3 mr-1" />
                                                    {question.category}
                                                </Badge>
                                                {question.upvotes > 0 && (
                                                    <Badge variant="info" size="sm">
                                                        <ArrowUpIcon className="h-3 w-3 mr-1" />
                                                        {question.upvotes}
                                                    </Badge>
                                                )}
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-3">
                                            <Avatar
                                                src={question.user?.avatar_url}
                                                alt={question.user?.full_name || 'User'}
                                                size="sm"
                                                aria-label={undefined}
                                            />
                                            <div>
                                                <p className="font-medium text-white text-sm">
                                                    {question.user?.full_name || 'Unknown User'}
                                                </p>
                                                <div className="flex items-center gap-1">
                                                    <Badge
                                                        variant={getQaTierBadgeVariant(question.user?.subscription_tier)}
                                                        appearance="soft"
                                                        size="sm"
                                                    >
                                                        <CreditCardIcon className="h-3 w-3 mr-1" />
                                                        {getQaTierLabel(question.user?.subscription_tier)}
                                                    </Badge>
                                                </div>
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        {question.video ? (
                                            <div className="flex items-center gap-3">
                                                <div className="relative w-16 h-9 shrink-0">
                                                    <QaVideoThumbnail
                                                        videoId={question.video.id}
                                                        alt={question.video.title}
                                                        width={64}
                                                        height={36}
                                                        className="w-16 h-9 object-cover rounded"
                                                    />
                                                    <div className="absolute inset-0 bg-black bg-opacity-50 flex items-center justify-center rounded">
                                                        <VideoCameraIcon className="h-4 w-4 text-white" />
                                                    </div>
                                                </div>
                                                <div>
                                                    <p className="font-medium text-white text-sm">
                                                        {question.video.title}
                                                    </p>
                                                    {question.video_timestamp && (
                                                        <p className="text-xs text-blue-400">
                                                            @ {formatTimestamp(question.video_timestamp)}
                                                        </p>
                                                    )}
                                                    <p className="text-xs text-neutral-400">
                                                        {question.video.category?.discipline?.name} • {question.video.category?.name}
                                                    </p>
                                                </div>
                                            </div>
                                        ) : (
                                            <span className="text-neutral-400 text-sm">No video context</span>
                                        )}
                                    </TableCell>
                                    <TableCell>
                                        <Badge
                                            variant={
                                                question.status === 'answered' ? 'success' :
                                                    question.status === 'pending' ? 'warning' :
                                                        'secondary'
                                            }
                                        >
                                            {question.status}
                                        </Badge>
                                    </TableCell>
                                    <TableCell>
                                        <Badge
                                            variant={
                                                question.priority === 'urgent' ? 'error' :
                                                    question.priority === 'high' ? 'warning' :
                                                        question.priority === 'medium' ? 'info' :
                                                            'secondary'
                                            }
                                        >
                                            {question.priority}
                                        </Badge>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-1">
                                            <span className="text-white">{question.answers?.length || 0}</span>
                                            {question.answers && question.answers.some(a => a.is_official) && (
                                                <CheckCircleIcon className="h-4 w-4 text-green-400" />
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="text-sm">
                                            <p className="text-white">
                                                {new Date(question.created_at).toLocaleDateString()}
                                            </p>
                                            <p className="text-neutral-400">
                                                {new Date(question.created_at).toLocaleTimeString()}
                                            </p>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-1">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => navigate({ to: `/qa/${question.id}` as never })}
                                                aria-label="View question"
                                                title="View question"
                                            >
                                                <EyeIcon className="h-4 w-4" />
                                            </Button>
                                            {canAnswerQuestions && question.status === 'pending' && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={event => {
                                                        event.currentTarget.focus()
                                                        setSelectedQuestion(question)
                                                    }}
                                                    aria-label="Answer question"
                                                    title="Answer question"
                                                >
                                                    <PencilIcon className="h-4 w-4" />
                                                </Button>
                                            )}
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </Card>

            {/* Answer Modal */}
            {selectedQuestion && (
                <Dialog open onOpenChange={open => { if (!open && !answerQuestionMutation.isPending) closeAnswer() }}>
                    <DialogContent size="xl" scrollable showCloseButton={false} aria-modal="true" aria-describedby={undefined}
                        onPointerDownOutside={event => event.preventDefault()}>
                        <div>
                            <div className="flex items-center justify-between mb-4">
                                <DialogTitle>Answer Question</DialogTitle>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label="Close answer"
                                    onClick={closeAnswer}
                                    disabled={answerQuestionMutation.isPending}
                                >
                                    <XMarkIcon className="h-4 w-4" />
                                </Button>
                            </div>

                            <div className="space-y-4">
                                <div className="p-4 bg-neutral-50 dark:bg-neutral-800 rounded-lg">
                                    <h3 className="font-medium text-white mb-2">{selectedQuestion.title}</h3>
                                    <p className="text-neutral-300 text-sm">{selectedQuestion.content}</p>
                                </div>

                                <div>
                                    <label htmlFor="qa-modal-answer" className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                                        Your Answer
                                    </label>
                                    <textarea
                                        id="qa-modal-answer"
                                        disabled={answerQuestionMutation.isPending}
                                        value={newAnswer}
                                        aria-label="Your Answer"
                                        onChange={e => {
                                            const text = e.target.value
                                            setDrafts(previous => ({ ...previous, [selectedQuestion.id]: text }))
                                        }}
                                        placeholder="Provide a detailed answer to help the user..."
                                        rows={6}
                                        className="w-full px-3 py-2 bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 rounded-md text-neutral-900 dark:text-neutral-50 placeholder-neutral-500 dark:placeholder-neutral-400 resize-none"
                                    />
                                </div>

                                <div className="flex items-center justify-end gap-3">
                                    <Button
                                        variant="outline"
                                        onClick={closeAnswer}
                                        disabled={answerQuestionMutation.isPending}
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        onClick={handleSubmitAnswer}
                                        disabled={!newAnswer.trim() || answerQuestionMutation.isPending}
                                    >
                                        {answerQuestionMutation.isPending ? 'Posting...' : 'Post Answer'}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            )}
        </main>
    )
}

export const Route = createFileRoute('/qa/')({
    component: QAManagementPage,
})
