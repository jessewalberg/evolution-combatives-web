import { parseJsonObject } from './categories-reorder'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentMutations, contentQueries, ContentValidationError, isPlainObject } from '@/src/services/content'
import type { VideoCreateData, VideoUpdate, ContentFilters, ProcessingStatus, SubscriptionTier } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

const VALID_STATUSES = new Set<ProcessingStatus>(['uploading', 'processing', 'ready', 'error'])
const VALID_TIERS = new Set<SubscriptionTier>(['none', 'tier1', 'tier2', 'tier3'])

export function isVideoUuid(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

async function librarySummary(unfilteredTotal?: number) {
    const db = createAdminClient()
    const count = () => db.from('videos').select('id', { count: 'exact', head: true })
    const [total, published, processing, error] = await Promise.all([
        unfilteredTotal === undefined ? count() : { count: unfilteredTotal, error: null },
        count().eq('is_published', true),
        count().eq('processing_status', 'processing'),
        count().eq('processing_status', 'error'),
    ])
    for (const result of [total, published, processing, error]) {
        if (result.error || result.count == null) throw new Error('Video count unavailable')
    }
    return { total: total.count, published: published.count, processing: processing.count, error: error.count }
}

function videoFilters(searchParams: URLSearchParams) {
    const filters: ContentFilters = {
        search: (searchParams.get('search') ?? searchParams.get('searchQuery'))?.trim() || undefined,
        categoryId: searchParams.get('categoryId')?.trim() || undefined,
        disciplineId: searchParams.get('disciplineId')?.trim() || undefined,
        instructorId: searchParams.get('instructorId')?.trim() || undefined
    }
    const rawStatus = (searchParams.get('processingStatus') ?? searchParams.get('status'))?.trim()
    const rawPublished = searchParams.get('isPublished')?.trim()
    const rawTier = (searchParams.get('requiredTier') ?? searchParams.get('subscriptionTier') ?? searchParams.get('tier'))?.trim()
    if (rawStatus) {
        if (VALID_STATUSES.has(rawStatus as ProcessingStatus)) filters.processingStatus = rawStatus as ProcessingStatus
        else if (rawStatus === 'published') filters.isPublished = true
        else if (rawStatus === 'draft' || rawStatus === 'unpublished' || rawStatus === 'archived') filters.isPublished = false
        else return json({ success: false, error: 'Invalid status filter' }, { status: 400 })
    }
    if (rawPublished === 'true' || rawPublished === 'false') filters.isPublished = rawPublished === 'true'
    if (rawTier) {
        if (!VALID_TIERS.has(rawTier as SubscriptionTier)) return json({ success: false, error: 'Invalid tier filter' }, { status: 400 })
        filters.subscriptionTier = rawTier as SubscriptionTier
    }
    return filters
}

export async function GET({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    const { searchParams } = new URL(request.url)
    for (const key of ['categoryId', 'disciplineId', 'instructorId']) {
        if (!searchParams.getAll(key).every(isVideoUuid)) {
            return json({ success: false, error: 'Invalid video filter ID' }, { status: 400 })
        }
    }

    try {
        const filters = videoFilters(searchParams)
        if (filters instanceof Response) return filters
        const pagination = {
            page: Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1),
            pageSize: Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '20', 10) || 20)),
            orderBy: searchParams.get('orderBy') || 'created_at',
            orderDirection: searchParams.get('orderDirection') === 'asc' ? ('asc' as const) : ('desc' as const)
        }

        // Fixed text only: the filters hold what was typed into the search box.
        console.log('Fetching videos')
        const result = await contentQueries.fetchVideos(filters, pagination)
        const filtered = Object.values(filters).some(value => value !== undefined)
        const summary = filtered || result.totalCount > result.data.length
            ? await librarySummary(filtered ? undefined : result.totalCount)
            : undefined
        console.log('Videos fetched')
        return json({ success: true, data: { ...result, summary } })
    } catch (error) {
        console.error('Videos GET API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const data = await parseJsonObject(request)
        if (!data) return json({ success: false, error: 'Invalid JSON body' }, { status: 400 })

        switch (data.action) {
            case 'create':
                if (!isPlainObject(data.videoData)) return json({ success: false, error: 'Invalid videoData payload' }, { status: 400 })
                console.log('Creating video')
                const video = await contentMutations.createVideo(data.videoData as VideoCreateData)
                console.log('Video created successfully:', video.id)
                return json({ success: true, data: video })

            case 'update':
                if (!isVideoUuid(data.id)) return json({ success: false, error: 'Invalid video ID' }, { status: 400 })
                if (!isPlainObject(data.updateData)) return json({ success: false, error: 'Invalid updateData payload' }, { status: 400 })
                const updatedVideo = await contentMutations.updateVideo(data.id, data.updateData as VideoUpdate)
                return json({ success: true, data: updatedVideo })

            default:
                return json(
                    { success: false, error: 'Invalid action' },
                    { status: 400 }
                )
        }
    } catch (error) {
        if (error instanceof ContentValidationError) {
            return json({ success: false, error: shownText(error, 'Invalid video update') }, { status: 400 })
        }
        // The Error carries its code locations; its raw stack would repeat its message.
        console.error('Content API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
