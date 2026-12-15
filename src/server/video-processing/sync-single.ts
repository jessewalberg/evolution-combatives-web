import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { tryStoreVideoThumbnail } from '@/src/lib/video-thumbnail'
import { CloudflareStreamError, isValidStreamVideoId } from '@/src/services/cloudflare-stream'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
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

    const { videoId } = body

    if (!videoId) {
        return json(
            { success: false, error: 'Video ID is required' },
            { status: 400 }
        )
    }

    if (!isUuid(videoId)) {
        return json(
            { success: false, error: 'Invalid video ID' },
            { status: 400 }
        )
    }

    try {
        const supabase = createAdminClient()

        // Get the specific video
        const { data: video, error } = await supabase
            .from('videos')
            .select('id, cloudflare_video_id, title, processing_status, created_at')
            .eq('id', videoId)
            .single()

        if (error || !video) {
            return json(
                { success: false, error: 'Video not found' },
                { status: 404 }
            )
        }

        if (!video.cloudflare_video_id) {
            return json(
                { success: false, error: 'No Cloudflare video ID' },
                { status: 400 }
            )
        }

        // Validate cloudflare video ID format before calling the service
        if (!isValidStreamVideoId(video.cloudflare_video_id)) {
            return json(
                { success: false, error: 'Invalid video ID format' },
                { status: 400 }
            )
        }

        // Import cloudflareStreamService inside the function to avoid environment variable issues
        const { cloudflareStreamService } = await import('@/src/services/cloudflare-stream')

        // Check status with Cloudflare directly
        const cloudflareStatus = await cloudflareStreamService.upload.checkUploadStatus(video.cloudflare_video_id)

        let needsUpdate = false
        const updateData: {
            updated_at: string
            processing_status?: 'ready' | 'error'
        } = {
            updated_at: new Date().toISOString()
        }

        // Update database if status changed (publishing is an admin action)
        if (cloudflareStatus.status === 'ready') {
            updateData.processing_status = 'ready'
            needsUpdate = true
        } else if (cloudflareStatus.status === 'error') {
            updateData.processing_status = 'error'
            needsUpdate = true
        }

        const result = {
            videoId: video.id,
            title: video.title,
            oldStatus: video.processing_status,
            newStatus: updateData.processing_status || video.processing_status,
            cloudflareStatus: cloudflareStatus.status,
            updated: false
        }

        if (needsUpdate) {
            const { error: updateError } = await supabase
                .from('videos')
                .update(updateData)
                .eq('id', video.id)

            if (updateError) {
                console.error('Failed to update video:', video.id, updateError)
                return json(
                    { success: false, error: 'Failed to update video' },
                    { status: 500 }
                )
            } else {
                result.updated = true
                if (updateData.processing_status === 'ready') await tryStoreVideoThumbnail(supabase, video.id)
                console.info('Video sync: updated', video.id)
            }
        }

        return json({
            success: true,
            result
        })
    } catch (error) {
        if (error instanceof CloudflareStreamError && error.code === 400) {
            return json(
                { success: false, error: shownText(error, 'Cloudflare Stream request failed') },
                { status: 400 }
            )
        }
        console.error('Single video sync API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
