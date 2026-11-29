import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'

export async function POST() {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const supabase = createAdminClient()

        // Get all videos currently in processing status
        const { data: processingVideos, error } = await supabase
            .from('videos')
            .select('id, cloudflare_video_id, title, processing_status, created_at')
            .eq('processing_status', 'processing')
            .order('created_at', { ascending: false })

        if (error) {
            console.error('Failed to fetch processing videos:', error)
            return json(
                { success: false, error: 'Failed to fetch processing videos' },
                { status: 500 }
            )
        }

        type VideoDetail = {
            videoId: string
            title: string
            error?: string
            oldStatus?: string
            newStatus?: string
            cloudflareStatus?: string
            durationSeconds?: number
            note?: string
        }

        const results = {
            checked: 0,
            updated: 0,
            errors: 0,
            durationsFilled: 0,
            durationsUnknown: 0,
            durationsRemaining: 0,
            details: [] as VideoDetail[]
        }

        // Check each video with Cloudflare
        for (const video of processingVideos || []) {
            if (!video.cloudflare_video_id) {
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: 'No Cloudflare video ID'
                })
                continue
            }

            try {
                results.checked++

                console.log(`Checking video ${video.title} (${video.id}) with Cloudflare ID: ${video.cloudflare_video_id}`)

                // Import cloudflareStreamService inside the function to avoid environment variable issues
                const { cloudflareStreamService } = await import('@/src/services/cloudflare-stream')

                // Check status with Cloudflare directly
                const cloudflareStatus = await cloudflareStreamService.upload.checkUploadStatus(video.cloudflare_video_id)

                let needsUpdate = false
                const updateData: {
                    updated_at: string
                    processing_status?: 'ready' | 'error'
                    duration_seconds?: number
                } = {
                    updated_at: new Date().toISOString()
                }

                // cloudflareStreamService returns UploadProgress directly
                // Publishing is an admin action; sync only updates processing_status
                if (cloudflareStatus.status === 'ready') {
                    updateData.processing_status = 'ready'
                    needsUpdate = true
                } else if (cloudflareStatus.status === 'error') {
                    updateData.processing_status = 'error'
                    needsUpdate = true
                }

                if (needsUpdate) {
                    const { error: updateError } = await supabase
                        .from('videos')
                        .update(updateData)
                        .eq('id', video.id)

                    if (updateError) {
                        results.errors++
                        results.details.push({
                            videoId: video.id,
                            title: video.title,
                            error: `Failed to update: ${updateError.message}`
                        })
                    } else {
                        results.updated++
                        results.details.push({
                            videoId: video.id,
                            title: video.title,
                            oldStatus: 'processing',
                            newStatus: updateData.processing_status,
                            cloudflareStatus: cloudflareStatus.status
                        })
                    }
                }

            } catch (error) {
                console.error(`Error checking video ${video.title} (${video.id}):`, error)
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: error instanceof Error ? error.message : 'Unknown error'
                })
            }
        }

        // Ready videos uploaded before the Stream webhook was set up kept duration 0, and the loop above only
        // looks at videos still processing. Fill those durations from Stream; nothing else on the row changes.
        // Stream is reached through the API token, as everywhere in this app (wrangler.jsonc: staging and preview
        // use other Stream accounts), not through a binding. Each press handles at most DURATION_BATCH videos and
        // stops starting new lookups after DURATION_DEADLINE_MS, so the request stays small; the response says
        // how many are left, and pressing again continues.
        const DURATION_BATCH = 20
        const DURATION_DEADLINE_MS = 20_000
        const LOOKUP_TIMEOUT_MS = 8_000
        const missingFilter = 'duration_seconds.is.null,duration_seconds.eq.0'
        const startedAt = Date.now()

        const { data: missingDurations, error: missingError, count: missingCount } = await supabase
            .from('videos')
            .select('id, cloudflare_video_id, title', { count: 'exact' })
            .eq('processing_status', 'ready')
            .or(missingFilter)
            .not('cloudflare_video_id', 'is', null)
            .order('created_at', { ascending: true })
            .limit(DURATION_BATCH)

        if (missingError) {
            console.error('Failed to fetch videos missing a duration:', missingError)
            results.errors++
            results.details.push({ videoId: '', title: '', error: 'Failed to fetch videos missing a duration' })
        }

        const { videoManagement } = await import('@/src/services/cloudflare-stream')
        let attempted = 0
        for (const video of missingDurations || []) {
            if (Date.now() - startedAt > DURATION_DEADLINE_MS) break
            attempted++
            const streamId = video.cloudflare_video_id as string
            try {
                const details = await Promise.race([
                    videoManagement.getVideoDetails(streamId),
                    new Promise<never>((_, reject) =>
                        setTimeout(() => reject(new Error('Stream lookup timed out')), LOOKUP_TIMEOUT_MS)
                    ),
                ])
                // Stream reports seconds, possibly fractional, and -1 while it does not know yet.
                const duration = Math.round(details.duration || 0)
                if (duration <= 0) {
                    results.durationsUnknown++
                    results.details.push({ videoId: video.id, title: video.title, note: 'Stream has no duration yet' })
                    continue
                }

                // Write only if the row is still what we selected: a webhook or another sync may have filled it.
                const { data: written, error: updateError } = await supabase
                    .from('videos')
                    .update({ duration_seconds: duration, updated_at: new Date().toISOString() })
                    .eq('id', video.id)
                    .eq('processing_status', 'ready')
                    .eq('cloudflare_video_id', streamId)
                    .or(missingFilter)
                    .select('id')

                if (updateError) {
                    results.errors++
                    results.details.push({ videoId: video.id, title: video.title, error: `Failed to save duration: ${updateError.message}` })
                } else if ((written || []).length > 0) {
                    results.durationsFilled++
                    results.details.push({ videoId: video.id, title: video.title, durationSeconds: duration })
                }
            } catch (error) {
                console.error(`Error reading duration for ${video.title} (${video.id}):`, error)
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: error instanceof Error ? error.message : 'Unknown error'
                })
            }
        }
        results.durationsRemaining = Math.max(0, (missingCount ?? attempted) - results.durationsFilled)

        console.log(`Sync results: checked ${results.checked}, updated ${results.updated}, errors ${results.errors}`)

        // Log detailed error information
        if (results.errors > 0) {
            console.log('Error details:', results.details.filter(d => d.error))
        }

        return json({
            success: true,
            results
        })
    } catch (error) {
        console.error('Video processing sync API error:', error)
        return json(
            {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            },
            { status: 500 }
        )
    }
}
