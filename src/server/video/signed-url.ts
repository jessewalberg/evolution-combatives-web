import { createClient } from '@supabase/supabase-js'
import { getSupabaseConfig, createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { 
    SUBSCRIPTION_TIER_HIERARCHY,
    type SubscriptionTier 
} from '@/src/lib/shared/constants/subscriptionTiers'
import { CloudflareStreamError, isStreamNotFoundError, isStreamUnavailableError, isValidStreamVideoId, streamStateOf } from '@/src/services/cloudflare-stream'
import { getEffectiveTier } from '@/src/server/video/entitlement'

function isValidTier(tier: unknown): tier is SubscriptionTier {
    return typeof tier === 'string' && tier in SUBSCRIPTION_TIER_HIERARCHY
}

function getExpirationSeconds(tier: SubscriptionTier): number {
    switch (tier) {
        case 'none': return 30 * 60        // 30 minutes
        case 'tier1': return 2 * 60 * 60   // 2 hours
        case 'tier2': return 8 * 60 * 60   // 8 hours
        case 'tier3': return 24 * 60 * 60  // 24 hours
    }
}

async function validateBearerAuth(request: Request) {
    try {
        const authHeader = request.headers.get('Authorization')
        // Nothing read from the header itself (README.md, Errors and request records).
        console.log('🔐 Admin API auth check')

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return {
                error: json(
                    { success: false, error: 'Authentication required' },
                    { status: 401 }
                )
            }
        }

        const token = authHeader.replace('Bearer ', '')

        const { url, anonKey } = getSupabaseConfig()
        const supabase = createClient(url, anonKey,
            {
                global: {
                    headers: {
                        Authorization: `Bearer ${token}`
                    }
                }
            }
        )

        const { data: { user }, error: userError } = await supabase.auth.getUser(token)

        console.log('🔐 User validation done')

        if (userError || !user) {
            console.error('❌ User validation failed')
            return {
                error: json(
                    { success: false, error: 'Invalid authentication token' },
                    { status: 401 }
                )
            }
        }

        console.log('✅ User authenticated successfully')
        return { user, supabase }
    } catch (error) {
        console.error('Auth validation error:', error)
        return {
            error: json(
                { success: false, error: 'Authentication failed' },
                { status: 500 }
            )
        }
    }
}

export async function POST({ request }: { request: Request }) {
    const authResult = await validateBearerAuth(request)
    if ('error' in authResult) {
        return authResult.error
    }

    const { user } = authResult
    let videoId: string | undefined

    try {
        let requestBody: unknown
        try {
            requestBody = await request.json()
        } catch {
            return json({ success: false, error: 'Invalid JSON request body' }, { status: 400 })
        }
        if (requestBody === null || typeof requestBody !== 'object' || Array.isArray(requestBody)) {
            return json({ success: false, error: 'Request body must be a JSON object' }, { status: 400 })
        }
        const { videoManagement } = await import('@/src/services/cloudflare-stream')
        const { videoId: requestVideoId, format = 'hls' } = requestBody as { videoId?: unknown; format?: unknown }

        if (!requestVideoId) {
            return json(
                { error: 'Video ID is required' },
                { status: 400 }
            )
        }

        // Validate video ID format BEFORE any DB lookup
        if (typeof requestVideoId !== 'string' || !isValidStreamVideoId(requestVideoId)) {
            return json(
                { error: 'Invalid video ID format' },
                { status: 400 }
            )
        }
        videoId = requestVideoId

        const adminClient = createAdminClient()
        const userTier = await getEffectiveTier(adminClient, user.id)

        // Fetch video metadata from database to get tier_required and is_published
        const { data: video, error: videoError } = await adminClient
            .from('videos')
            .select('id, tier_required, cloudflare_video_id, title, is_published')
            .eq('cloudflare_video_id', videoId)
            .single()

        if (videoError || !video) {
            console.error('❌ Video not found in database')
            return json(
                {
                    error: 'Video not found',
                    videoId
                },
                { status: 404 }
            )
        }

        // Deny access to unpublished videos
        if (!video.is_published) {
            console.warn('🚫 Access denied - video not published:', videoId)
            return json(
                { error: 'Video not available' },
                { status: 403 }
            )
        }

        const dbRequiredTier = video.tier_required
        // Invalid/unknown tier_required treated as denied (highest tier), not free
        const requiredTier: SubscriptionTier = isValidTier(dbRequiredTier) ? dbRequiredTier : 'tier3'

        // Authorization check: verify user's subscription tier >= video's required tier
        if (SUBSCRIPTION_TIER_HIERARCHY[userTier] < SUBSCRIPTION_TIER_HIERARCHY[requiredTier]) {
            console.warn('🚫 Access denied - insufficient entitlement:', videoId)
            return json(
                {
                    error: 'Subscription tier too low',
                    details: `This video requires ${requiredTier} subscription`
                },
                { status: 403 }
            )
        }

        // The Stream id passed isValidStreamVideoId above; the format is whatever the body sent, so it is not logged.
        console.log('🎥 Generating signed URL:', videoId)

        // Verify video exists in Cloudflare Stream; the details are read once and reused below
        let streamDetails: Awaited<ReturnType<typeof videoManagement.getVideoDetails>>
        try {
            streamDetails = await videoManagement.getVideoDetails(videoId)
            // Stream's state as a word from its fixed list, never the status object (its errorReasonText is Stream's text).
            const streamState = streamStateOf(streamDetails)
            console.log('🎥 Video exists in Cloudflare Stream, state:', streamState)
        } catch (error) {
            // Only an actual Stream 404/10003 answers 404; 503s and auth/config faults fall through to the outer catch.
            if (!isStreamNotFoundError(error)) throw error
            console.error('❌ Video not found in Cloudflare Stream:', error)
            return json(
                {
                    error: 'Video not found in Cloudflare Stream',
                    details: `Video ${videoId} does not exist in Cloudflare Stream or is not accessible.`,
                    videoId
                },
                { status: 404 }
            )
        }

        // Generate signed URL using user's ACTUAL subscription tier (not client-provided)
        const expiresAt = Math.floor(Date.now() / 1000) + getExpirationSeconds(userTier)
        const { signedUrl, thumbnailUrl } = await videoManagement.generatePlaybackUrls(
            videoId,
            userTier,
            {
                downloadable: format === 'mp4',
                exp: expiresAt
            },
            format as 'hls' | 'mp4',
            { requireSignedURLs: streamDetails.requireSignedURLs }
        )

        console.log('🎥 Generated signed URL for video:', videoId)

        return json({
            success: true,
            data: {
                signed_url: signedUrl,
                video_id: videoId,
                duration: streamDetails.duration || 0,
                thumbnail_url: thumbnailUrl,
                expires_at: new Date(expiresAt * 1000).toISOString()
            }
        })

    } catch (error) {
        console.error('Error generating signed video URL:', error)

        // Handle video ID validation errors and transient Stream unavailability across details, settings and token calls
        if (error instanceof CloudflareStreamError && error.code === 400) {
            return json(
                { error: shownText(error, 'Cloudflare Stream request failed') },
                { status: 400 }
            )
        }
        if (isStreamUnavailableError(error)) {
            return json(
                { error: shownText(error, 'Cloudflare Stream temporarily unavailable') },
                { status: 503 }
            )
        }

        // Handle specific Cloudflare Stream errors
        if (error instanceof Error && error.message.includes('Not Found')) {
            return json(
                {
                    error: 'Video not found',
                    details: `Video ${videoId || 'unknown'} does not exist in Cloudflare Stream. This may be a development/test video that hasn't been uploaded yet.`,
                    videoId: videoId
                },
                { status: 404 }
            )
        }

        return json(
            {
                error: 'Failed to generate signed video URL',
                details: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
