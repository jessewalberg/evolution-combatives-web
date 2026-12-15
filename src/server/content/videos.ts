import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentMutations, contentQueries } from '@/src/services/content'
import type { ContentFilters, ProcessingStatus, SubscriptionTier } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

const VALID_STATUSES = new Set<ProcessingStatus>(['uploading', 'processing', 'ready', 'error'])
const VALID_TIERS = new Set<SubscriptionTier>(['none', 'tier1', 'tier2', 'tier3'])

export async function GET({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const { searchParams } = new URL(request.url)
        const filters: ContentFilters = {
            search: (searchParams.get('search') ?? searchParams.get('searchQuery'))?.trim() || undefined,
            categoryId: searchParams.get('categoryId')?.trim() || undefined,
            disciplineId: searchParams.get('disciplineId')?.trim() || undefined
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
        const pagination = {
            page: Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1),
            pageSize: Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '20', 10) || 20)),
            orderBy: searchParams.get('orderBy') || 'created_at',
            orderDirection: searchParams.get('orderDirection') === 'asc' ? ('asc' as const) : ('desc' as const)
        }

        // Fixed text only: the filters hold what was typed into the search box.
        console.log('Fetching videos')
        const result = await contentQueries.fetchVideos(filters, pagination)
        console.log('Videos fetched')
        return json({ success: true, data: result })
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
        const { action, ...data } = await request.json()

        switch (action) {
            case 'create':
                console.log('Creating video')
                const video = await contentMutations.createVideo(data.videoData)
                console.log('Video created successfully:', video.id)
                return json({ success: true, data: video })

            case 'update':
                const updatedVideo = await contentMutations.updateVideo(data.id, data.updateData)
                return json({ success: true, data: updatedVideo })

            default:
                return json(
                    { success: false, error: 'Invalid action' },
                    { status: 400 }
                )
        }
    } catch (error) {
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
