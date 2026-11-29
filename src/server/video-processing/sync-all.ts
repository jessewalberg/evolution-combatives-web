import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'

// Whole-request budget for the duration fill below: it starts lookups and database calls only inside it,
// and every one of them is aborted when it runs out.
const REQUEST_BUDGET_MS = 25_000

export async function POST({ request }: { request: Request }) {
    const deadline = AbortSignal.timeout(REQUEST_BUDGET_MS)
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
            // null: not known (the recount failed or the budget ran out)
            durationsRemaining: null as number | null,
            durationCursor: null as string | null,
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
        // use other Stream accounts), not through a binding.
        //
        // Bounded: at most DURATION_BATCH rows per press, in id order after the client's `durationCursor`, and
        // nothing starts once the request budget is spent; every lookup and write carries the deadline signal.
        // The response's `durationCursor` is where the next press continues, or null once the end was reached
        // (the next press then starts over, retrying durations Stream did not know yet).
        const DURATION_BATCH = 20
        const LOOKUP_TIMEOUT_MS = 8_000
        const missingFilter = 'duration_seconds.is.null,duration_seconds.eq.0'
        const body = (await request.json().catch(() => ({}))) as { durationCursor?: unknown }
        const cursor = typeof body.durationCursor === 'string' && /^[0-9a-f-]{36}$/i.test(body.durationCursor)
            ? body.durationCursor
            : null

        const eligible = () =>
            supabase
                .from('videos')
                .select('id, cloudflare_video_id, title', { count: 'exact' })
                .eq('processing_status', 'ready')
                .or(missingFilter)
                .not('cloudflare_video_id', 'is', null)

        let batch: Array<{ id: string; cloudflare_video_id: string | null; title: string }> = []
        try {
            let query = eligible().order('id', { ascending: true }).limit(DURATION_BATCH).abortSignal(deadline)
            if (cursor) query = query.gt('id', cursor)
            const { data, error: missingError } = await query
            if (missingError) throw missingError
            batch = data || []
        } catch (error) {
            console.error('Failed to fetch videos missing a duration:', error)
            results.errors++
            results.details.push({ videoId: '', title: '', error: 'Failed to fetch videos missing a duration' })
        }

        const { videoManagement } = await import('@/src/services/cloudflare-stream')
        let lastAttempted: string | null = null
        let stoppedEarly = false
        for (const video of batch) {
            if (deadline.aborted) {
                stoppedEarly = true
                break
            }
            lastAttempted = video.id
            const streamId = video.cloudflare_video_id as string
            try {
                const details = await videoManagement.getVideoDetails(streamId, {
                    signal: AbortSignal.any([deadline, AbortSignal.timeout(LOOKUP_TIMEOUT_MS)]),
                })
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
                    .abortSignal(deadline)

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
        // A full batch may have more rows after it; a deadline stop leaves the rest of this batch.
        if (stoppedEarly) {
            results.durationCursor = lastAttempted ?? cursor
        } else if (batch.length === DURATION_BATCH) {
            results.durationCursor = lastAttempted
        }

        // Recount rather than infer, so a row a webhook filled meanwhile is not reported as missing.
        if (!deadline.aborted) {
            try {
                const { count, error: countError } = await supabase
                    .from('videos')
                    .select('id', { count: 'exact', head: true })
                    .eq('processing_status', 'ready')
                    .or(missingFilter)
                    .not('cloudflare_video_id', 'is', null)
                    .abortSignal(deadline)
                if (!countError && typeof count === 'number') results.durationsRemaining = count
            } catch (error) {
                console.error('Failed to recount videos missing a duration:', error)
            }
        }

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
