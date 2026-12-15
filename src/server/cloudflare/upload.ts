import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { hasPermission, validateApiAuthWithSession } from '@/src/lib/api-auth'
import { CloudflareStreamError, isValidStreamVideoId } from '@/src/services/cloudflare-stream'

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
    const authResult = await validateApiAuthWithSession('users.read')
    if ('error' in authResult) return authResult.error

    const body = await parseJsonObject(request)
    if (!body) {
        return json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
    }

    try {
        const { action, ...data } = body
        if ((action === 'generateAdminPreviewUrl' || action === 'generateThumbnailUrl') &&
            !hasPermission(authResult.user.role, 'content.read')) {
            return json({ success: false, error: 'Insufficient permissions' }, { status: 403 })
        }
        if (action !== 'generateThumbnailUrl' && !hasPermission(authResult.user.role, 'content.write')) {
            return json({ success: false, error: 'Insufficient permissions' }, { status: 403 })
        }

        // Import cloudflareStreamService inside the function to avoid environment variable issues
        const { cloudflareStreamService } = await import('@/src/services/cloudflare-stream')

        switch (action) {
            case 'getUploadUrl': {
                const uploadOptions: {
                    maxDurationSeconds?: number
                    allowedOrigins?: string[]
                    thumbnailTimestampPct?: number
                    creator?: string
                    expiry?: string
                    scheduledDeletion?: string
                    metadata?: Record<string, string>
                } = {}
                if (typeof data.maxDurationSeconds === 'number') {
                    uploadOptions.maxDurationSeconds = data.maxDurationSeconds
                }
                if (Array.isArray(data.allowedOrigins)) {
                    uploadOptions.allowedOrigins = data.allowedOrigins.filter(
                        (o: unknown): o is string => typeof o === 'string'
                    )
                }
                if (typeof data.thumbnailTimestampPct === 'number') {
                    uploadOptions.thumbnailTimestampPct = data.thumbnailTimestampPct
                }
                if (typeof data.creator === 'string') {
                    uploadOptions.creator = data.creator
                }
                if (typeof data.expiry === 'string') {
                    uploadOptions.expiry = data.expiry
                }
                if (typeof data.scheduledDeletion === 'string') {
                    uploadOptions.scheduledDeletion = data.scheduledDeletion
                }
                if (data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)) {
                    uploadOptions.metadata = {}
                    for (const [k, v] of Object.entries(data.metadata as Record<string, unknown>)) {
                        if (typeof v === 'string') {
                            uploadOptions.metadata[k] = v
                        }
                    }
                }
                const uploadUrl = await cloudflareStreamService.upload.getUploadUrl(uploadOptions)
                return json({ success: true, data: uploadUrl })
            }

            case 'checkUploadStatus': {
                if (typeof data.streamId !== 'string' || !isValidStreamVideoId(data.streamId)) {
                    return json(
                        { success: false, error: 'Invalid video ID format' },
                        { status: 400 }
                    )
                }
                const status = await cloudflareStreamService.upload.checkUploadStatus(data.streamId)
                return json({ success: true, data: status })
            }

            case 'generateAdminPreviewUrl': {
                if (typeof data.videoId !== 'string' || !isValidStreamVideoId(data.videoId)) {
                    return json(
                        { success: false, error: 'Invalid video ID format' },
                        { status: 400 }
                    )
                }
                const previewFormat = data.format === 'iframe' ? 'iframe' : 'hls'
                const previewUrl = await cloudflareStreamService.security.generateAdminPreviewUrl(data.videoId, previewFormat)
                return json({ success: true, data: { previewUrl } })
            }

            case 'generateThumbnailUrl': {
                if (typeof data.videoId !== 'string' || !isValidStreamVideoId(data.videoId)) {
                    return json(
                        { success: false, error: 'Invalid video ID format' },
                        { status: 400 }
                    )
                }
                const thumbnailOptions =
                    data.options && typeof data.options === 'object' && !Array.isArray(data.options)
                        ? (data.options as Parameters<typeof cloudflareStreamService.video.generateThumbnailUrl>[1])
                        : undefined
                const thumbnailUrl = await cloudflareStreamService.video.generateThumbnailUrl(data.videoId, thumbnailOptions)
                return json({ success: true, data: { thumbnailUrl } })
            }

            case 'retryProcessing': {
                if (typeof data.videoId !== 'string' || !isValidStreamVideoId(data.videoId)) {
                    return json(
                        { success: false, error: 'Invalid video ID format' },
                        { status: 400 }
                    )
                }
                await cloudflareStreamService.video.retryProcessing(data.videoId)
                return json({ success: true })
            }

            default:
                return json(
                    { success: false, error: 'Invalid action' },
                    { status: 400 }
                )
        }
    } catch (error) {
        if (error instanceof CloudflareStreamError && (error.code === 400 || error.code === 503)) {
            return json(
                { success: false, error: shownText(error, 'Cloudflare Stream request failed') },
                { status: error.code }
            )
        }
        console.error('Cloudflare API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
