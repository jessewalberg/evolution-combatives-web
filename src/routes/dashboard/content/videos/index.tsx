/**
 * Evolution Combatives - Video Library Management
 * Comprehensive video content management for admin dashboard
 *
 * @description Video library with advanced filtering, bulk operations, and analytics
 * @author Evolution Combatives
 */

import { useState, useMemo, useCallback, useRef } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { cn } from '@/src/lib/utils'
import { downloadCsv } from '@/src/lib/csv'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '@/src/hooks/useAuth'
import { StatsCard, StatsCardGrid } from '@/src/components/ui/stats-card'
import { Card } from '@/src/components/ui/card'
import { tierMonthlyCents } from '@/src/lib/shared/subscription-pricing'
import { Button } from '@/src/components/ui/button'
import { Input } from '@/src/components/ui/input'

import { Spinner } from '@/src/components/ui/loading'
import { VideoTable } from '@/src/components/video/video-table'
import { clientContentService } from '@/src/services/content-client'
import { fetchWithCSRF } from '@/src/lib/csrf-client'
import { queryKeys } from '@/src/lib/query-client'
import type {
    BulkOperationResult,
    ContentFilters,
    PaginationOptions
} from '@/src/services/content'
import type {
    VideoWithRelations,
    CategoryWithRelations,
    DisciplineWithRelations,
    ProcessingStatus,
    SubscriptionTier
} from 'shared/types/database'

// Icons
import {
    MagnifyingGlassIcon,
    PlusIcon,
    DocumentArrowDownIcon,
    CheckIcon,
    TrashIcon,
    VideoCameraIcon,
    EyeIcon,
    ExclamationTriangleIcon,
    ClockIcon,
    ArrowPathIcon
} from '@heroicons/react/24/outline'

// TypeScript interfaces
interface VideoFilters {
    search: string
    category: string[]
    discipline: string[]
    status: string[]
    tier: string[]
    dateRange: {
        start?: string
        end?: string
    }
}

interface BulkAction {
    id: string
    label: string
    icon: React.ComponentType<{ className?: string }>
    action: (videoIds: string[]) => void
    variant?: 'destructive' | 'primary' | 'secondary' | 'success' | 'warning' | 'outline' | 'ghost'
    requiresConfirmation?: boolean
}

const matchesDates = (created: string, { start, end }: VideoFilters['dateRange']) => {
    const date = new Date(created)
    if (start && date < new Date(start)) return false
    if (end && date > new Date(end)) return false
    return true
}

function VideoLibraryPage() {
    const navigate = useNavigate()
    const { user, profile, hasPermission, isLoading: authLoading } = useAuth()
    const queryClient = useQueryClient()

    // State
    const [filters, setFiltersState] = useState<VideoFilters>({
        search: '',
        category: [],
        discipline: [],
        status: [],
        tier: [],
        dateRange: {}
    })
    const [selectedVideos, setSelectedVideos] = useState<Set<string>>(new Set())
    const [bulkActionLoading, setBulkActionLoading] = useState(false)

    // Pagination state
    const [pagination, setPagination] = useState<PaginationOptions>({
        page: 1,
        pageSize: 20,
        orderBy: 'created_at',
        orderDirection: 'desc'
    })
    const setFilters: typeof setFiltersState = useCallback((next) => { setFiltersState(next); setPagination(p => (p.page === 1 ? p : { ...p, page: 1 })) }, [])

    // Convert filters to ContentFilters format
    const rawStatus = filters.status[0]
    const contentFilters: ContentFilters = useMemo(() => ({
        search: filters.search || undefined,
        categoryId: filters.category.length > 0 ? filters.category[0] : undefined,
        disciplineId: filters.discipline.length > 0 ? filters.discipline[0] : undefined,
        processingStatus: rawStatus && rawStatus !== 'published' && rawStatus !== 'draft' ? rawStatus as ProcessingStatus : undefined,
        isPublished: rawStatus === 'published' ? true : rawStatus === 'draft' ? false : undefined,
        subscriptionTier: filters.tier.length > 0 ? filters.tier[0] as SubscriptionTier : undefined,
    }), [filters, rawStatus])

    // Check permissions
    const canManageContent = hasPermission('content.write')
    const canDeleteContent = hasPermission('content.delete')
    const canViewAnalytics = hasPermission('analytics.read')

    // Queries
    type VideoPage = Awaited<ReturnType<typeof clientContentService.fetchVideos>> & {
        summary?: { total: number; published: number; processing: number; error: number }
    }
    const enabled = !!user && !!profile?.admin_role
    const videosQuery = useQuery<VideoPage>({
        queryKey: queryKeys.videosList(contentFilters, pagination),
        queryFn: () => clientContentService.fetchVideos(contentFilters, pagination),
        enabled
    })

    const categoriesQuery = useQuery({
        queryKey: queryKeys.categoriesList(),
        queryFn: () => clientContentService.fetchCategories(),
        enabled
    })

    const disciplinesQuery = useQuery({
        queryKey: queryKeys.disciplinesList(),
        queryFn: () => clientContentService.fetchDisciplines(),
        enabled
    })

    // Mutations
    const deleteVideoMutation = useMutation({
        mutationFn: (videoId: string) => clientContentService.deleteVideo(videoId),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.videos() })
            toast.success('Video deleted successfully')
        },
        onError: (error: Error) => {
            toast.error('Failed to delete video', {
                description: error.message
            })
        }
    })

    const handleBatchOutcome = useCallback((result: BulkOperationResult, pastVerb: 'updated' | 'deleted', verb: 'update' | 'delete', fromSelection = true) => {
        setBulkActionLoading(false)
        if (result.processed > 0) queryClient.invalidateQueries({ queryKey: queryKeys.videos() })
        if (fromSelection) setSelectedVideos(result.failed > 0 ? new Set(result.failedIds) : new Set())
        if (result.processed === 0 && result.failed > 0) toast.error(`Failed to ${verb} videos`, { description: result.errors[0] })
        else if (result.failed > 0) toast.warning(`${result.processed} ${pastVerb}, ${result.failed} failed`, { description: result.errors[0] })
        else toast.success(pastVerb === 'deleted' ? 'Videos deleted successfully' : 'Videos updated successfully')
    }, [queryClient])

    const bulkUpdateMutation = useMutation({
        mutationFn: ({ videoIds, isPublished }: { videoIds: string[]; isPublished: boolean; fromSelection?: boolean }) =>
            clientContentService.bulkUpdateVideoStatus(videoIds, { is_published: isPublished }),
        onSuccess: (result, vars) => handleBatchOutcome(result, 'updated', 'update', vars.fromSelection ?? true),
        onError: (error: Error) => {
            setBulkActionLoading(false)
            toast.error('Failed to update videos', {
                description: error.message
            })
        }
    })

    const bulkDeleteMutation = useMutation({
        mutationFn: (videoIds: string[]) => clientContentService.bulkDeleteVideos(videoIds),
        onSuccess: (result) => handleBatchOutcome(result, 'deleted', 'delete', true),
        onError: (error: Error) => {
            setBulkActionLoading(false)
            toast.error('Failed to delete videos', {
                description: error.message
            })
        }
    })

    // Where the next Sync Status press continues the duration fill (null: from the start).
    const durationCursorRef = useRef<string | null>(null)
    const syncProcessingMutation = useMutation({
        mutationFn: async () => {
            const response = await fetchWithCSRF('/api/video-processing/sync-all', {
                method: 'POST',
                body: JSON.stringify({ durationCursor: durationCursorRef.current }),
            })
            const result = await response.json()
            if (!result.success) {
                throw new Error(result.error)
            }
            return result
        },
        onSuccess: (result) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.videos() })

            const r = result.results
            durationCursorRef.current = r.durationCursor ?? null
            // Status changes and duration fills are reported apart; durations still missing are never a success.
            const plural = (count: number, noun: string) => count === 1 ? noun : noun + 's'
            const parts = [`${r.updated} status ${plural(r.updated, 'change')}`]
            if (r.durationsFilled) parts.push(`${r.durationsFilled} ${plural(r.durationsFilled, 'duration')} filled`)
            if (r.thumbnailsFilled) parts.push(`${r.thumbnailsFilled} ${plural(r.thumbnailsFilled, 'thumbnail')} made`)
            const summary = parts.join(', ')
            const left: string[] = []
            if (r.durationsUnknown) left.push(`${r.durationsUnknown} not known to Stream yet.`)
            if (r.durationsRemaining === null || r.durationsRemaining === undefined) left.push('Videos still missing a duration: unknown.')
            else if (r.durationsRemaining > 0) left.push(`${r.durationsRemaining} still without a duration.`)
            if (r.durationsPaused) left.push('The duration scan paused before the end.')
            if (r.thumbnailsFailed) left.push(`${r.thumbnailsFailed} ${plural(r.thumbnailsFailed, 'thumbnail')} could not be made.`)
            if (r.thumbnailsRemaining > 0) left.push(`${r.thumbnailsRemaining} published ${plural(r.thumbnailsRemaining, 'video')} still without a thumbnail.`)
            if (r.durationCursor || r.durationsPaused || r.thumbnailsRemaining > 0) left.push('Press Sync again to continue with the rest.')
            if (r.errors > 0) {
                // Browser only (a mutation's onSuccess): the admin reads these in their own console, as the toast says.
                // eslint-disable-next-line local/server-log-allowlist
                console.log('Sync errors:', r.details.filter((d: { error?: string }) => d.error))
                toast.warning(`Sync ${r.durationsPaused ? 'paused' : 'completed'} with errors: ${summary}`, {
                    description: [`Checked ${r.checked} processing videos, ${r.errors} errors. Check console for details.`, ...left].join(' ')
                })
            } else if (left.length > 0) {
                toast.warning(`Sync ${r.durationsPaused ? 'paused' : 'completed'}: ${summary}`, { description: left.join(' ') })
            } else {
                toast.success(`Sync completed: ${summary}`, {
                    description: `Checked ${r.checked} processing videos successfully`
                })
            }
        },
        onError: (error: Error) => {
            toast.error('Failed to sync video processing status', {
                description: error.message
            })
        }
    })

    // Get videos data safely (these run during server rendering too, so they log nothing)
    const videosData = useMemo(() => videosQuery.data?.data || [], [videosQuery.data])

    // Without a summary the unfiltered library fits on this page.
    const summary = videosQuery.data?.summary
    const errors = summary?.error ?? videosData.filter(v => v.processing_status === 'error').length
    const showErrors = !!summary || errors > 0
    const totalVideos = useMemo(() => videosQuery.data?.count ?? videosQuery.data?.totalCount ?? videosData.length ?? 0, [videosQuery.data?.count, videosQuery.data?.totalCount, videosData.length])
    const currentPageSize = videosQuery.data?.pageSize ?? pagination.pageSize ?? 20, totalPages = videosQuery.data?.totalPages ?? (totalVideos > 0 ? Math.ceil(totalVideos / currentPageSize) : 0)

    // Helper function to get category data for a video
    const getCategoryData = useCallback((categoryId: string) => {
        return (categoriesQuery.data as CategoryWithRelations[] || []).find(cat => cat.id === categoryId)
    }, [categoriesQuery.data])

    // Helper function to get discipline data for a category
    const getDisciplineData = useCallback((disciplineId: string) => {
        return (disciplinesQuery.data as DisciplineWithRelations[] || []).find(disc => disc.id === disciplineId)
    }, [disciplinesQuery.data])

    // Helper function to get discipline name for a video
    const getDisciplineName = useCallback((categoryId: string) => {
        const category = getCategoryData(categoryId)
        return category ? getDisciplineData(category.discipline_id)?.name || '' : ''
    }, [getCategoryData, getDisciplineData])

    // Filter videos based on current filters
    const filteredVideos = useMemo(() => {
        return videosData.filter((video: VideoWithRelations) => {
            // Search filter
            if (filters.search) {
                const searchLower = filters.search.toLowerCase()
                const matchesSearch =
                    video.title.toLowerCase().includes(searchLower) ||
                    video.description?.toLowerCase().includes(searchLower)

                if (!matchesSearch) return false
            }

            // Category filter
            if (filters.category.length > 0 && !filters.category.includes(video.category_id)) {
                return false
            }

            // Discipline filter
            if (filters.discipline.length > 0) {
                // Get discipline ID by looking up the video's category in the categories data
                const videoCategory = (categoriesQuery.data as CategoryWithRelations[] || []).find(
                    cat => cat.id === video.category_id
                )

                const videoDisciplineId = videoCategory?.discipline_id || (video as { categories?: { discipline_id?: string } }).categories?.discipline_id || ''

                if (!videoDisciplineId || !filters.discipline.includes(videoDisciplineId)) {
                    return false
                }
            }

            // Status filter - using processing_status instead of status
            if (filters.status.length > 0 && (rawStatus === 'published' ? !video.is_published : rawStatus === 'draft' ? Boolean(video.is_published) : !filters.status.includes(video.processing_status || ''))) {
                return false
            }

            // Tier filter
            if (filters.tier.length > 0 && !filters.tier.includes(video.tier_required || '')) {
                return false
            }

            return matchesDates(video.created_at, filters.dateRange)
        })
    }, [videosData, filters, categoriesQuery.data])

    // Bulk actions configuration
    const bulkActions: BulkAction[] = [
        {
            id: 'publish',
            label: 'Publish Selected',
            icon: CheckIcon,
            action: (videoIds) => {
                setBulkActionLoading(true)
                bulkUpdateMutation.mutate({ videoIds, isPublished: true })
            }
        },
        {
            id: 'archive',
            label: 'Archive Selected',
            icon: DocumentArrowDownIcon,
            action: (videoIds) => {
                setBulkActionLoading(true)
                bulkUpdateMutation.mutate({ videoIds, isPublished: false })
            }
        },
        {
            id: 'delete',
            label: 'Delete Selected',
            icon: TrashIcon,
            variant: 'destructive' as const,
            requiresConfirmation: true,
            action: (videoIds) => {
                if (confirm(`Are you sure you want to delete ${videoIds.length} videos? This action cannot be undone.`)) {
                    setBulkActionLoading(true)
                    bulkDeleteMutation.mutate(videoIds)
                }
            }
        }
    ]

    // Handle video actions
    const handleVideoEdit = (video: VideoWithRelations) => {
        navigate({ to: `/dashboard/content/videos/${video.id}/edit` as never })
    }

    const handleVideoPreview = (video: VideoWithRelations) => {
        // Open video preview modal or new tab
        window.open(`/dashboard/content/videos/${video.id}/preview`, '_blank')
    }

    const handleVideoDelete = (video: VideoWithRelations) => {
        if (confirm(`Are you sure you want to delete "${video.title}"? This action cannot be undone.`)) {
            deleteVideoMutation.mutate(video.id)
        }
    }

    const handleVideoAnalytics = (video: VideoWithRelations) => {
        // Analytics coming soon
        toast.info('Analytics coming soon', {
            description: `Video analytics for "${video.title}" is under development.`
        })
    }

    const handleVideoDownload = (video: VideoWithRelations) => {
        // Implement video download logic
        toast.info('Download started', {
            description: `Downloading ${video.title}...`
        })
    }

    // Handle bulk actions
    const handleBulkAction = (action: BulkAction) => {
        const videoIds = Array.from(selectedVideos)
        if (videoIds.length === 0) {
            toast.error('No videos selected')
            return
        }

        action.action(videoIds)
    }

    // Clear filters
    const clearFilters = () => {
        setFilters({
            search: '',
            category: [],
            discipline: [],
            status: [],
            tier: [],
            dateRange: {}
        })
    }

    // Export videos data
    const handleExport = async () => {
        const exportRows: VideoWithRelations[] = []
        try {
            for (let page = 1, pages = 1; page <= pages; page++) {
                const res = await clientContentService.fetchVideos(contentFilters, { page, pageSize: 100, orderBy: pagination.orderBy, orderDirection: pagination.orderDirection })
                exportRows.push(...(res.data || [])); pages = res.totalPages ?? (res.totalCount > 0 ? Math.ceil(res.totalCount / 100) : 1)
            }
        } catch (err) { toast.error('Failed to export videos', { description: err instanceof Error ? err.message : 'Unknown error' }); return }
        const csvData = exportRows.map((video: VideoWithRelations) => {
            const category = (categoriesQuery.data as CategoryWithRelations[] || []).find(cat => cat.id === video.category_id)
            return {
                title: video.title,
                category: category?.name || '',
                instructor: '',
                status: video.processing_status || '',
                tier: video.tier_required || '',
                uploadDate: video.created_at,
                viewCount: video.view_count || 0
            }
        })

        const headers = ['Title', 'Category', 'Instructor', 'Status', 'Tier', 'Upload Date', 'Views']
        const keys: (keyof typeof csvData[0])[] = ['title', 'category', 'instructor', 'status', 'tier', 'uploadDate', 'viewCount']

        downloadCsv(csvData, 'video-library', { headers, keys })
    }

    if (authLoading || !user || !profile?.admin_role) {
        return (
            <div className="flex items-center justify-center min-h-screen">
                <Spinner size="lg" />
            </div>
        )
    }

    const renderLibraryHeader = () => {
        return (
            <>
                {/* Page Header */}
                <div className="bg-card text-card-foreground rounded-lg shadow-sm border border-border">
                    <div className="p-6">
                        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
                            <div className="flex-1 min-w-0">
                                <h1 className="text-2xl sm:text-3xl font-bold text-foreground">
                                    Video Library
                                </h1>
                                <p className="text-muted-foreground mt-2 text-sm sm:text-base">
                                    Manage training videos, organize by categories, and track performance
                                </p>
                            </div>
                            {canManageContent && (
                                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
                                    <Button
                                        variant="outline"
                                        size="default"
                                        onClick={() => syncProcessingMutation.mutate()}
                                        disabled={syncProcessingMutation.isPending}
                                        leftIcon={<ArrowPathIcon className={cn("h-4 w-4", syncProcessingMutation.isPending && "animate-spin")} />}
                                        className="w-full sm:w-auto"
                                    >
                                        <span className="sm:inline">Sync Status</span>
                                    </Button>
                                    <Button
                                        variant="primary"
                                        size="default"
                                        onClick={() => navigate({ to: '/dashboard/content/videos/upload' as never })}
                                        leftIcon={<PlusIcon className="h-4 w-4" />}
                                        className="w-full sm:w-auto"
                                    >
                                        <span className="sm:inline">Upload Video</span>
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Stats Overview */}
                <div className="bg-card text-card-foreground rounded-lg p-6 shadow-sm border border-border">
                    <h2 className="text-xl font-semibold text-foreground mb-4">
                        Library Overview
                    </h2>
                    <StatsCardGrid columns={4}>
                        <StatsCard
                            title="Total Videos"
                            value={summary?.total ?? totalVideos}
                            metricType="count"
                            icon={VideoCameraIcon}
                            variant="metric"
                            isLoading={videosQuery.isLoading}
                        />
                        <StatsCard
                            title="Published"
                            value={summary?.published ?? videosData.filter(v => v.is_published).length}
                            metricType="count"
                            subtitle="Ready to view"
                            icon={CheckIcon}
                            variant="growth"
                            isLoading={videosQuery.isLoading}
                        />
                        <StatsCard
                            title="Processing"
                            value={summary?.processing ?? videosData.filter(v => v.processing_status === 'processing').length}
                            metricType="count"
                            subtitle="Being processed"
                            icon={ClockIcon}
                            variant="engagement"
                            isLoading={videosQuery.isLoading}
                        />
                        <StatsCard
                            title={showErrors ? 'Errors' : 'Total Views'}
                            value={showErrors ? errors : videosData.reduce((sum, v) => sum + (v.view_count || 0), 0)}
                            metricType="count"
                            icon={showErrors ? ExclamationTriangleIcon : EyeIcon}
                            variant="metric"
                            isLoading={videosQuery.isLoading}
                        />
                    </StatsCardGrid>
                </div>

                {/* Search and Filters */}
                <Card className="shadow-sm">
                    <div className="p-6">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-semibold text-card-foreground">
                                Search & Filter
                            </h3>
                            <Button variant="outline" onClick={clearFilters}>
                                Clear All
                            </Button>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
                            <div className="relative">
                                <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                                <Input
                                    aria-label="Search videos"
                                    placeholder="Search videos..."
                                    value={filters.search}
                                    onChange={(e) => setFilters(prev => ({ ...prev, search: e.target.value }))}
                                    className="pl-10"
                                />
                            </div>
                            <div className="relative">
                                <select
                                    aria-label="Filter by category"
                                    value={filters.category[0] || ''}
                                    onChange={(e) => setFilters(prev => ({
                                        ...prev,
                                        category: e.target.value ? [e.target.value] : []
                                    }))}
                                    className="h-10 w-full px-3 py-2 pr-8 bg-background border border-input rounded-md text-foreground text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                                >
                                    <option value="">All Categories</option>
                                    {categoriesQuery.isLoading && <option disabled>Loading...</option>}
                                    {categoriesQuery.error && <option disabled>Error loading categories</option>}
                                    {(categoriesQuery.data as CategoryWithRelations[] || []).map(category => (
                                        <option key={category.id} value={category.id}>
                                            {category.name}
                                        </option>
                                    ))}
                                </select>
                                <div className="absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
                                    <svg className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </div>
                            </div>
                            <div className="relative">
                                <select
                                    aria-label="Filter by discipline"
                                    value={filters.discipline[0] || ''}
                                    onChange={(e) => setFilters(prev => ({
                                        ...prev,
                                        discipline: e.target.value ? [e.target.value] : []
                                    }))}
                                    className="h-10 w-full px-3 py-2 pr-8 bg-background border border-input rounded-md text-foreground text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                                >
                                    <option value="">All Disciplines</option>
                                    {disciplinesQuery.isLoading && <option disabled>Loading...</option>}
                                    {disciplinesQuery.error && <option disabled>Error loading disciplines</option>}
                                    {(disciplinesQuery.data as DisciplineWithRelations[] || []).map(discipline => (
                                        <option key={discipline.id} value={discipline.id}>
                                            {discipline.name}
                                        </option>
                                    ))}
                                </select>
                                <div className="absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
                                    <svg className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </div>
                            </div>
                            <div className="relative">
                                <select
                                    aria-label="Filter by status"
                                    value={filters.status[0] || ''}
                                    onChange={(e) => setFilters(prev => ({
                                        ...prev,
                                        status: e.target.value ? [e.target.value] : []
                                    }))}
                                    className="h-10 w-full px-3 py-2 pr-8 bg-background border border-input rounded-md text-foreground text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                                >
                                    <option value="">All Status</option>
                                    <option value="uploading">Uploading</option>
                                    <option value="processing">Processing</option>
                                    <option value="ready">Ready</option>
                                    <option value="error">Error</option>
                                    <option value="published">Published</option><option value="draft">Draft</option>
                                </select>
                                <div className="absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
                                    <svg className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </div>
                            </div>
                            <div className="relative">
                                <select
                                    aria-label="Filter by tier"
                                    value={filters.tier[0] || ''}
                                    onChange={(e) => setFilters(prev => ({
                                        ...prev,
                                        tier: e.target.value ? [e.target.value] : []
                                    }))}
                                    className="h-10 w-full px-3 py-2 pr-8 bg-background border border-input rounded-md text-foreground text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                                >
                                    <option value="">All Tiers</option>
                                    <option value="none">Free Content</option>
                                    {[1, 2, 3].map(number => {
                                        const tier = `tier${number}`
                                        const price = (tierMonthlyCents(tier) / 100).toFixed(2)
                                        return <option key={tier} value={tier}>Tier {number} (${price}/mo)</option>
                                    })}
                                </select>
                                <div className="absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
                                    <svg className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </div>
                            </div>
                            <Button
                                variant="outline"
                                size="default"
                                onClick={handleExport}
                                leftIcon={<DocumentArrowDownIcon className="h-4 w-4" />}
                                className="h-10"
                            >
                                Export
                            </Button>
                        </div>
                    </div>
                </Card>
            </>
        )
    }

    return (
        <div className="min-h-screen bg-background p-6">
            <div className="max-w-7xl mx-auto space-y-8">
                {renderLibraryHeader()}
                {/* Bulk Actions Toolbar */}
                {selectedVideos.size > 0 && (
                    <Card padding="none" className="bg-primary/10 border-primary/20">
                        <div className="p-4">
                            <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-sm font-medium text-primary">
                                        {selectedVideos.size} video{selectedVideos.size === 1 ? '' : 's'} selected
                                    </span>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setSelectedVideos(new Set())}
                                        className="text-primary border-primary/30 hover:bg-primary/10"
                                    >
                                        Clear Selection
                                    </Button>
                                </div>
                                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
                                    {bulkActions.map((action) => (
                                        <Button
                                            key={action.id}
                                            variant={action.variant === 'destructive' ? 'destructive' : 'outline'}
                                            size="sm"
                                            onClick={() => handleBulkAction(action)}
                                            disabled={bulkActionLoading}
                                            leftIcon={<action.icon className="h-4 w-4" />}
                                        >
                                            {action.label}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </Card>
                )}

                {/* Video Table */}
                <VideoTable
                    videos={filteredVideos.map(video => ({
                        id: video.id,
                        isPublished: Boolean(video.is_published),
                        title: video.title,
                        description: video.description || '',
                        duration: video.duration_seconds || 0,
                        fileSize: 0, // File size not available in current schema
                        status: (video.processing_status || 'ready') as 'uploading' | 'processing' | 'ready' | 'error' | 'archived',
                        subscriptionTier: (video.tier_required || 'none') as 'none' | 'tier1' | 'tier2' | 'tier3',
                        categoryId: video.category_id,
                        disciplineId: getCategoryData(video.category_id)?.discipline_id || '',
                        categoryName: getCategoryData(video.category_id)?.name || '',
                        disciplineName: getDisciplineName(video.category_id),
                        instructor: '',
                        uploadDate: video.created_at,
                        lastModified: video.updated_at,
                        viewCount: video.view_count || 0,
                        completionRate: 0, // This would need to be calculated from user_progress
                        tags: video.tags || [],
                        streamId: video.cloudflare_video_id || undefined
                    }))}
                    selectedVideos={selectedVideos}
                    onSelectionChange={setSelectedVideos}
                    categories={(categoriesQuery.data as CategoryWithRelations[] || []).map(cat => ({
                        id: cat.id,
                        name: cat.name,
                        disciplineId: cat.discipline_id
                    }))}
                    disciplines={(disciplinesQuery.data as DisciplineWithRelations[] || []).map(disc => ({
                        id: disc.id,
                        name: disc.name
                    }))}
                    loading={videosQuery.isLoading}
                    pageSize={currentPageSize} currentPage={pagination.page ?? 1} totalPages={totalPages} totalCount={totalVideos} onPageChange={(page) => setPagination(prev => ({ ...prev, page }))}
                    onPublish={canManageContent ? (v) => bulkUpdateMutation.mutate({ videoIds: [v.id], isPublished: true, fromSelection: false }) : undefined} onArchive={canManageContent ? (v) => bulkUpdateMutation.mutate({ videoIds: [v.id], isPublished: false, fromSelection: false }) : undefined}
                    onEdit={(video) => {
                        const originalVideo = filteredVideos.find(v => v.id === video.id)
                        if (originalVideo) handleVideoEdit(originalVideo)
                    }}
                    onPreview={(video) => {
                        const originalVideo = filteredVideos.find(v => v.id === video.id)
                        if (originalVideo) handleVideoPreview(originalVideo)
                    }}
                    onDelete={canDeleteContent ? (video) => {
                        const originalVideo = filteredVideos.find(v => v.id === video.id)
                        if (originalVideo) handleVideoDelete(originalVideo)
                    } : undefined}
                    onAnalytics={canViewAnalytics ? (video) => {
                        const originalVideo = filteredVideos.find(v => v.id === video.id)
                        if (originalVideo) handleVideoAnalytics(originalVideo)
                    } : undefined}
                    onDownload={(video) => {
                        const originalVideo = filteredVideos.find(v => v.id === video.id)
                        if (originalVideo) handleVideoDownload(originalVideo)
                    }}
                    onBulkAction={(action, videos) => {
                        if (action === 'publish') {
                            setBulkActionLoading(true)
                            bulkUpdateMutation.mutate({ videoIds: videos.map(v => v.id), isPublished: true })
                        } else if (action === 'archive') {
                            setBulkActionLoading(true)
                            bulkUpdateMutation.mutate({ videoIds: videos.map(v => v.id), isPublished: false })
                        } else if (action === 'delete') {
                            if (confirm(`Are you sure you want to delete ${videos.length} videos? This action cannot be undone.`)) {
                                setBulkActionLoading(true)
                                bulkDeleteMutation.mutate(videos.map(v => v.id))
                            }
                        }
                    }}
                />
            </div>
        </div>
    )
}

export const Route = createFileRoute('/dashboard/content/videos/')({
    component: VideoLibraryPage,
})
