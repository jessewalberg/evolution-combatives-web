/**
 * Evolution Combatives Video Table Component
 * Professional video library management for tactical training content
 * Designed for content administrators managing law enforcement training videos
 * 
 * @description Comprehensive video management table with advanced features
 * @author Evolution Combatives
 */

import * as React from 'react'
import { useState, useCallback, useMemo } from 'react'
import { SignedStreamThumbnail } from '@/src/components/video/signed-stream-thumbnail'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Card } from '../ui/card'
import {
    Table,
    TableHeader,
    TableBody,
    TableRow,
    TableHead,
    TableCell,
    TablePagination
} from '../ui/table'
import { LoadingOverlay, TableSkeleton } from '../ui/loading'
import { NoVideosEmptyState } from '../ui/empty-state'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '../ui/dropdown'
import {
    PlayIcon,
    ChevronUpIcon,
    ChevronDownIcon,
} from '@heroicons/react/24/outline'

/**
 * Video status types
 */
type VideoStatus = 'uploading' | 'processing' | 'ready' | 'error' | 'archived'

/**
 * Video interface
 */
interface Video {
    id: string
    isPublished?: boolean
    slug?: string
    title: string
    description: string
    duration: number // in seconds
    fileSize: number // in bytes
    status: VideoStatus
    subscriptionTier: 'none' | 'tier1' | 'tier2' | 'tier3'
    categoryId: string
    categoryName: string
    disciplineId: string
    disciplineName: string
    uploadDate: string
    lastModified: string
    viewCount: number
    completionRate: number // percentage
    instructor?: string
    tags: string[]
    streamId?: string
}

/**
 * Sort configuration
 */
interface SortConfig {
    key: keyof Video | null
    direction: 'asc' | 'desc'
}


/**
 * Video table props
 */
interface VideoTableProps {
    /**
     * Video data
     */
    videos: Video[]

    /**
     * Loading state
     */
    loading?: boolean

    /**
     * Available categories for filtering
     */
    categories?: Array<{ id: string; name: string; disciplineId: string }>

    /**
     * Available disciplines for filtering
     */
    disciplines?: Array<{ id: string; name: string }>

    /**
     * Page size for pagination
     */
    pageSize?: number
    currentPage?: number; totalPages?: number; totalCount?: number; onPageChange?: (page: number) => void

    /**
     * Selected video IDs (controlled from parent)
     */
    selectedVideos?: Set<string>

    /**
     * Callback when selection changes
     */
    onSelectionChange?: (selectedIds: Set<string>) => void

    /**
     * Video action callbacks
     */
    onEdit?: (video: Video) => void
    onDelete?: (video: Video) => void
    onPreview?: (video: Video) => void
    onDownload?: (video: Video) => void
    onAnalytics?: (video: Video) => void
    onPublish?: (video: Video) => void; onArchive?: (video: Video) => void
    onBulkAction?: (action: string, videos: Video[]) => void

    /**
     * Additional CSS classes
     */
    className?: string
}

/**
 * Subscription tier options
 */
const SUBSCRIPTION_TIERS = [
    { value: 'none', label: 'Free', color: 'secondary' },
    { value: 'tier1', label: 'T1', color: 'info' },
    { value: 'tier2', label: 'T2', color: 'warning' },
    { value: 'tier3', label: 'T3', color: 'success' },
] as const

/**
 * Video status options
 */
const VIDEO_STATUSES = [
    { value: 'uploading', label: 'Uploading', color: 'info' },
    { value: 'processing', label: 'Processing', color: 'warning' },
    { value: 'ready', label: 'Ready', color: 'success' },
    { value: 'error', label: 'Error', color: 'error' },
    { value: 'archived', label: 'Archived', color: 'secondary' },
] as const

/**
 * Professional Video Table Component
 */
const VideoTable = React.forwardRef<HTMLDivElement, VideoTableProps>(
    ({
        videos,
        loading = false,
        pageSize = 20,
        currentPage: controlledPage, totalPages: controlledTotalPages, totalCount, onPageChange,
        selectedVideos = new Set(),
        onSelectionChange,
        onEdit,
        onDelete,
        onPreview,
        onDownload,
        onAnalytics,
        onPublish, onArchive,
        onBulkAction,
        className,
        ...props
    }, ref) => {
        // State management
        const [sortConfig, setSortConfig] = useState<SortConfig>({ key: 'uploadDate', direction: 'desc' })
        const [currentPage, setCurrentPage] = useState(1)


        /**
         * Format duration
         */
        const formatDuration = useCallback((seconds: number): string => {
            const hours = Math.floor(seconds / 3600)
            const minutes = Math.floor((seconds % 3600) / 60)
            const remainingSeconds = seconds % 60

            if (hours > 0) {
                return `${hours}:${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`
            }
            return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
        }, [])

        /**
         * Format file size
         */
        const formatFileSize = useCallback((bytes: number): string => {
            if (bytes === 0) return '0 Bytes'
            const k = 1024
            const sizes = ['Bytes', 'KB', 'MB', 'GB']
            const i = Math.floor(Math.log(bytes) / Math.log(k))
            return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
        }, [])

        /**
         * Format date
         */
        const formatDate = useCallback((dateString: string): string => {
            return new Date(dateString).toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
            })
        }, [])

        /**
         * Handle sorting
         */
        const handleSort = useCallback((key: keyof Video) => {
            setSortConfig(prev => ({
                key,
                direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc',
            }))
        }, [])


        /**
         * Handle video selection
         */
        const handleVideoSelect = useCallback((videoId: string, selected: boolean) => {
            const newSet = new Set(selectedVideos)
            if (selected) {
                newSet.add(videoId)
            } else {
                newSet.delete(videoId)
            }
            onSelectionChange?.(newSet)
        }, [selectedVideos, onSelectionChange])

        /**
         * Handle bulk action
         */
        const handleBulkAction = useCallback((action: string) => {
            const byId = new Map(videos.map(v => [v.id, v]))
            const selectedVideoObjects = Array.from(selectedVideos, id => byId.get(id) ?? ({ id } as Video))
            onBulkAction?.(action, selectedVideoObjects)
        }, [videos, selectedVideos, onBulkAction])

        /**
         * Sort videos (filtering is handled by parent component)
         */
        const sortedVideos = useMemo(() => {
            const sorted = [...videos]

            // Apply sorting
            if (sortConfig.key) {
                sorted.sort((a, b) => {
                    const aValue = a[sortConfig.key!]
                    const bValue = b[sortConfig.key!]

                    // Handle undefined/null values
                    if (aValue == null && bValue == null) return 0
                    if (aValue == null) return sortConfig.direction === 'asc' ? 1 : -1
                    if (bValue == null) return sortConfig.direction === 'asc' ? -1 : 1

                    if (aValue < bValue) {
                        return sortConfig.direction === 'asc' ? -1 : 1
                    }
                    if (aValue > bValue) {
                        return sortConfig.direction === 'asc' ? 1 : -1
                    }
                    return 0
                })
            }

            return sorted
        }, [videos, sortConfig])

        /**
         * Handle select all
         */
        const handleSelectAll = (selected: boolean) => {
            if (selected) {
                onSelectionChange?.(new Set(sortedVideos.map(v => v.id)))
            } else {
                onSelectionChange?.(new Set())
            }
        }

        /**
         * Paginated videos
         */
        const activePage = controlledPage ?? currentPage
        const paginatedVideos = useMemo(() => {
            if (onPageChange) return sortedVideos
            const startIndex = (currentPage - 1) * pageSize
            const endIndex = startIndex + pageSize
            return sortedVideos.slice(startIndex, endIndex)
        }, [currentPage, onPageChange, pageSize, sortedVideos])

        /**
         * Pagination info
         */
        const totalItems = totalCount ?? sortedVideos.length
        const totalPages = controlledTotalPages ?? Math.ceil(totalItems / pageSize)

        /**
         * Render sort icon
         */
        const renderSortIcon = (key: keyof Video) => {
            if (sortConfig.key !== key) {
                return <ChevronUpIcon className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
            }
            return sortConfig.direction === 'asc'
                ? <ChevronUpIcon className="h-4 w-4 text-primary" />
                : <ChevronDownIcon className="h-4 w-4 text-primary" />
        }

        /**
         * Render video status badge
         */
        const renderStatusBadge = (status: VideoStatus) => {
            const statusConfig = VIDEO_STATUSES.find(s => s.value === status)
            return (
                <Badge variant={(statusConfig?.color || 'secondary') as 'info' | 'warning' | 'success' | 'error' | 'secondary'}>
                    {statusConfig?.label || status}
                </Badge>
            )
        }

        /**
         * Render subscription tier badge
         */
        const renderTierBadge = (tier: string) => {
            const tierConfig = SUBSCRIPTION_TIERS.find(t => t.value === tier)
            return (
                <Badge variant={(tierConfig?.color || 'secondary') as 'info' | 'warning' | 'success' | 'error' | 'secondary'}>
                    {tierConfig?.label || tier}
                </Badge>
            )
        }

        if (loading) {
            return (
                <Card className={cn('p-6', className)}>
                    <TableSkeleton rows={pageSize} columns={7} showHeader />
                </Card>
            )
        }

        if (videos.length === 0) {
            return (
                <Card className={cn('p-0', className)}>
                    <NoVideosEmptyState
                        onUpload={() => {/* Handle upload */ }}
                        onBrowse={() => {/* Handle browse */ }}
                    />
                </Card>
            )
        }

        return (
            <div ref={ref} className={cn('space-y-4', className)} {...props}>
                {/* Results Summary */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                    <span>
                        Showing {paginatedVideos.length} of {totalItems} videos
                    </span>
                    {selectedVideos.size > 0 && (
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span>{selectedVideos.size} selected</span>
                            {onBulkAction && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                        variant="success"
                                        size="sm"
                                        onClick={() => handleBulkAction('publish')}
                                    >
                                        Publish
                                    </Button>
                                    <Button
                                        variant="warning"
                                        size="sm"
                                        onClick={() => handleBulkAction('archive')}
                                    >
                                        Archive
                                    </Button>
                                    <Button
                                        variant="destructive"
                                        size="sm"
                                        onClick={() => handleBulkAction('delete')}
                                    >
                                        Delete
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Table */}
                <Card className="overflow-x-auto overflow-y-visible">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-12">
                                    <label className="inline-flex -m-1.5 p-1.5 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            aria-label="Select all videos"
                                            checked={paginatedVideos.length > 0 && paginatedVideos.every(v => selectedVideos.has(v.id))}
                                            onChange={(e) => handleSelectAll(e.target.checked)}
                                            className="rounded border-input bg-background text-primary focus:ring-primary"
                                        />
                                    </label>
                                </TableHead>
                                <TableHead
                                    className="cursor-pointer group hover:bg-accent/50 transition-colors"
                                    onClick={() => handleSort('title')}
                                >
                                    <div className="flex items-center gap-2">
                                        Video
                                        {renderSortIcon('title')}
                                    </div>
                                </TableHead>
                                <TableHead
                                    className="cursor-pointer group hover:bg-accent/50 transition-colors"
                                    onClick={() => handleSort('status')}
                                >
                                    <div className="flex items-center gap-2">
                                        Status
                                        {renderSortIcon('status')}
                                    </div>
                                </TableHead>
                                <TableHead
                                    className="cursor-pointer group hover:bg-accent/50 transition-colors w-16"
                                    onClick={() => handleSort('subscriptionTier')}
                                >
                                    <div className="flex items-center gap-2">
                                        Tier
                                        {renderSortIcon('subscriptionTier')}
                                    </div>
                                </TableHead>
                                <TableHead
                                    className="cursor-pointer group hover:bg-accent/50 transition-colors"
                                    onClick={() => handleSort('uploadDate')}
                                >
                                    <div className="flex items-center gap-2">
                                        Upload Date
                                        {renderSortIcon('uploadDate')}
                                    </div>
                                </TableHead>
                                <TableHead
                                    className="cursor-pointer group hover:bg-accent/50 transition-colors"
                                    onClick={() => handleSort('viewCount')}
                                >
                                    <div className="flex items-center gap-2">
                                        Engagement
                                        {renderSortIcon('viewCount')}
                                    </div>
                                </TableHead>
                                <TableHead className="w-32">Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {paginatedVideos.map((video) => (
                                <TableRow key={video.id} className="hover:bg-accent/50">
                                    <TableCell>
                                        <label className="inline-flex -m-1.5 p-1.5 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${video.title}`}
                                                checked={selectedVideos.has(video.id)}
                                                onChange={(e) => handleVideoSelect(video.id, e.target.checked)}
                                                className="rounded border-input bg-background text-primary focus:ring-primary"
                                            />
                                        </label>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-3">
                                            {/* Thumbnail */}
                                            <div className="relative w-16 h-12 rounded-md overflow-hidden bg-muted flex items-center justify-center shrink-0">
                                                <SignedStreamThumbnail
                                                    videoId={video.streamId}
                                                    alt={video.title}
                                                    width={64}
                                                    height={48}
                                                    className="w-full h-full object-cover"
                                                    fallback={<PlayIcon className="h-6 w-6 text-muted-foreground" />}
                                                />
                                                {/* Duration overlay */}
                                                <div className="absolute bottom-1 right-1 px-1 py-0.5 bg-black/80 text-xs text-white rounded">
                                                    {formatDuration(video.duration)}
                                                </div>
                                            </div>

                                            {/* Video info */}
                                            <div className="min-w-0 flex-1">
                                                <h4 className="font-medium text-foreground truncate">
                                                    {video.title}
                                                </h4>
                                                <p className="text-sm text-muted-foreground truncate">
                                                    {video.disciplineName} • {video.categoryName}
                                                </p>
                                                <p className="text-xs text-muted-foreground">
                                                    {formatFileSize(video.fileSize)}
                                                    {video.instructor && ` • ${video.instructor}`}
                                                </p>
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        {renderStatusBadge(video.status)}
                                    </TableCell>
                                    <TableCell className="w-16">
                                        <div className="flex justify-start">
                                            {renderTierBadge(video.subscriptionTier)}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="text-sm">
                                            <div className="text-foreground">{formatDate(video.uploadDate)}</div>
                                            <div className="text-muted-foreground text-xs">
                                                Modified {formatDate(video.lastModified)}
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="text-sm">
                                            <div className="text-foreground">{video.viewCount.toLocaleString()} views</div>
                                            <div className="text-muted-foreground text-xs">
                                                {video.completionRate}% completion
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div><DropdownMenu>
                                            <DropdownMenuTrigger aria-label="Video actions" className="p-2 rounded-md border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" /></svg></DropdownMenuTrigger>
                                            <DropdownMenuContent align="right">
                                                {onPreview && <DropdownMenuItem onClick={() => onPreview(video)}>Preview Video</DropdownMenuItem>}{onEdit && <DropdownMenuItem onClick={() => onEdit(video)}>Edit Metadata</DropdownMenuItem>}
                                                {onPublish && !video.isPublished && <DropdownMenuItem onClick={() => onPublish(video)}>Publish Video</DropdownMenuItem>}{onArchive && video.isPublished && <DropdownMenuItem onClick={() => onArchive(video)}>Archive Video</DropdownMenuItem>}
                                                {onAnalytics && <DropdownMenuItem onClick={() => onAnalytics(video)}>View Analytics</DropdownMenuItem>}{onDownload && <DropdownMenuItem onClick={() => onDownload(video)}>Download Original</DropdownMenuItem>}
                                                {onDelete && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onClick={() => onDelete(video)}>Delete Video</DropdownMenuItem></>}
                                            </DropdownMenuContent>
                                        </DropdownMenu></div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>

                </Card>

                {/* Pagination */}
                {totalPages > 1 && (
                    <TablePagination
                        currentPage={activePage}
                        totalPages={totalPages}
                        pageSize={pageSize}
                        totalItems={totalItems}
                        onPageChange={onPageChange ?? setCurrentPage}
                    />
                )}

                {/* Loading Overlay */}
                <LoadingOverlay
                    isVisible={loading}
                    message="Loading videos..."
                />
            </div>
        )
    }
)

VideoTable.displayName = 'VideoTable'

export default VideoTable
export { VideoTable }
export type { VideoTableProps, Video, VideoStatus }
