import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { tryStoreVideoThumbnail } from '@/src/lib/video-thumbnail'
import {
    VIDEO_ALLOWED_WEBHOOK_STATUS_FIELDS,
    filterAllowedFields,
} from '@/src/lib/video-field-allowlists'
import { isValidStreamVideoId } from '@/src/services/cloudflare-stream'
import {
    VIDEO_PROCESSING_FLOW,
    type ProcessingStatus,
} from 'shared/types/database'

const VALID_PROCESSING_STATUSES = new Set<string>(
    Object.keys(VIDEO_PROCESSING_FLOW)
)

function isValidProcessingStatus(value: unknown): value is ProcessingStatus {
    return typeof value === 'string' && VALID_PROCESSING_STATUSES.has(value)
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
    try {
        const parsed: unknown = await request.json()
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null
    } catch {
        return null
    }
}

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    const body = await parseJsonObject(request)
    if (!body) {
        return json(
            { success: false, error: 'Invalid JSON body' },
            { status: 400 }
        )
    }

    const { cloudflareVideoId, updateData } = body

    if (!cloudflareVideoId) {
        return json(
            { success: false, error: 'Missing cloudflareVideoId' },
            { status: 400 }
        )
    }

    if (typeof cloudflareVideoId !== 'string' || !isValidStreamVideoId(cloudflareVideoId)) {
        return json(
            { success: false, error: 'Invalid video ID format' },
            { status: 400 }
        )
    }

    if (!updateData || typeof updateData !== 'object' || Array.isArray(updateData)) {
        return json(
            { success: false, error: 'Invalid updateData' },
            { status: 400 }
        )
    }

    const updateRecord = updateData as Record<string, unknown>
    if (
        'processing_status' in updateRecord &&
        updateRecord.processing_status !== undefined &&
        !isValidProcessingStatus(updateRecord.processing_status)
    ) {
        return json(
            {
                success: false,
                error: 'Invalid processing_status',
            },
            { status: 400 }
        )
    }

    try {
        const supabase = createAdminClient()

        // Find video by Cloudflare video ID
        const { data: videos, error: findError } = await supabase
            .from('videos')
            .select('id, title, processing_status')
            .eq('cloudflare_video_id', cloudflareVideoId)

        if (findError) {
            console.error('Error finding video:', findError)
            return json(
                { success: false, error: 'Failed to find video' },
                { status: 500 }
            )
        }

        if (!videos || videos.length === 0) {
            return json(
                { success: false, error: 'Video not found' },
                { status: 404 }
            )
        }

        const video = videos[0]
        console.log('Updating video status:', video.id)

        // Update video status
        const filteredUpdateData = filterAllowedFields(
            updateRecord,
            VIDEO_ALLOWED_WEBHOOK_STATUS_FIELDS
        )

        const { data: updatedVideo, error: updateError } = await supabase
            .from('videos')
            .update({
                ...filteredUpdateData,
                updated_at: new Date().toISOString()
            })
            .eq('id', video.id)
            .select()
            .single()

        if (updateError) {
            console.error('Error updating video status:', updateError)
            return json(
                { success: false, error: 'Failed to update video status' },
                { status: 500 }
            )
        }

        if (filteredUpdateData.processing_status === 'ready') await tryStoreVideoThumbnail(supabase, video.id)

        console.log('Successfully updated video status:', video.id)

        return json({
            success: true,
            video: updatedVideo
        })
    } catch (error) {
        console.error('Video processing update API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
