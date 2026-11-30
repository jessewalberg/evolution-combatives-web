import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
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

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const { cloudflareVideoId, updateData } = await request.json()

        if (!cloudflareVideoId) {
            return json(
                { success: false, error: 'Missing cloudflareVideoId' },
                { status: 400 }
            )
        }

        if (!isValidStreamVideoId(cloudflareVideoId)) {
            return json(
                { success: false, error: 'Invalid video ID format' },
                { status: 400 }
            )
        }

        if (
            updateData &&
            typeof updateData === 'object' &&
            'processing_status' in updateData &&
            updateData.processing_status !== undefined &&
            !isValidProcessingStatus(updateData.processing_status)
        ) {
            return json(
                {
                    success: false,
                    error: 'Invalid processing_status',
                },
                { status: 400 }
            )
        }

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
        // processing_status was checked against the fixed list above.
        console.log('Updating video status (id, from, to):', video.id, video.processing_status, updateData.processing_status)

        // Update video status
        const filteredUpdateData = filterAllowedFields(
            updateData as Record<string, unknown>,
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

        console.log('Successfully updated video status (id, to):', video.id, updateData.processing_status)

        return json({
            success: true,
            video: updatedVideo
        })
    } catch (error) {
        console.error('Video processing update API error:', error)
        return json(
            {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            },
            { status: 500 }
        )
    }
}
