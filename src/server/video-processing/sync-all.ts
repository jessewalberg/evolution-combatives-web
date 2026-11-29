import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { EMPTY_THUMBNAIL_FILTER, fillEmptyThumbnailUrl, publicThumbnailUrl, tryFillEmptyThumbnailUrl } from '@/src/lib/video-thumbnail'
import { isValidStreamVideoId } from '@/src/services/cloudflare-stream'

// Budget of the duration fill below. It starts when the fill starts, after the (unchanged, unbounded) status loop,
// so a slow status pass can never leave the fill without time. The fill starts lookups and database calls only
// inside it, and every one of them is aborted when it runs out.
const FILL_BUDGET_MS = 20_000
// Budget and page size of the thumbnail_url fill, which runs before the duration fill.
const THUMBNAIL_BUDGET_MS = 10_000
const THUMBNAIL_BATCH = 200
const THUMBNAIL_CONCURRENCY = 6
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    // Parse the duration-fill cursor before anything is written. An empty or non-object body means "from the start".
    const rawBody: unknown = await request.json().catch(() => null)
    const rawCursor = rawBody && typeof rawBody === 'object' ? (rawBody as { durationCursor?: unknown }).durationCursor : null
    const cursor = typeof rawCursor === 'string' && UUID_RE.test(rawCursor) ? rawCursor.toLowerCase() : null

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
            // true when the duration scan stopped before its end (deadline, or the page query failed)
            durationsPaused: false,
            thumbnailsFilled: 0,
            // null: not known (APP_URL missing, the recount failed or the budget ran out)
            thumbnailsRemaining: null as number | null,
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
                        if (updateData.processing_status === 'ready') await tryFillEmptyThumbnailUrl(supabase, video.id)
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

        // Published, ready rows with a Stream id and an empty thumbnail_url point at this Worker's own image route
        // (README, Video thumbnails). A set thumbnail_url is never overwritten, so a second press writes nothing.
        // Bounded like the duration fill: one page per press, every write carries the deadline signal.
        if (!publicThumbnailUrl('00000000-0000-0000-0000-000000000000')) {
            results.errors++
            results.details.push({ videoId: '', title: '', error: 'APP_URL is not set; thumbnails were not filled' })
        } else {
            const thumbnailDeadline = AbortSignal.timeout(THUMBNAIL_BUDGET_MS)
            try {
                const { data: rows, count, error: thumbnailError } = await supabase
                    .from('videos')
                    .select('id, cloudflare_video_id, title', { count: 'exact' })
                    .eq('is_published', true)
                    .eq('processing_status', 'ready')
                    .not('cloudflare_video_id', 'is', null)
                    .or(EMPTY_THUMBNAIL_FILTER)
                    .order('id', { ascending: true })
                    .limit(THUMBNAIL_BATCH)
                    .abortSignal(thumbnailDeadline)
                if (thumbnailError) throw thumbnailError
                const queue = (rows || []).filter((row) => row.cloudflare_video_id && isValidStreamVideoId(row.cloudflare_video_id))
                // A row whose Stream id is malformed can never get an image: noted, not counted as remaining.
                const unusable = (rows || []).filter((row) => !queue.includes(row))
                for (const row of unusable) results.details.push({ videoId: row.id, title: row.title, note: 'Invalid Stream id; no thumbnail' })
                const fillNext = async () => {
                    while (queue.length > 0 && !thumbnailDeadline.aborted) {
                        const row = queue.shift()!
                        try {
                            if (await fillEmptyThumbnailUrl(supabase, row.id, thumbnailDeadline)) results.thumbnailsFilled++
                        } catch {
                            if (thumbnailDeadline.aborted) return
                            results.errors++
                            results.details.push({ videoId: row.id, title: row.title, error: 'Failed to save thumbnail_url' })
                        }
                    }
                }
                await Promise.all(Array.from({ length: THUMBNAIL_CONCURRENCY }, fillNext))
                if (typeof count === 'number') {
                    results.thumbnailsRemaining = Math.max(0, count - results.thumbnailsFilled - unusable.length)
                }
            } catch (error) {
                console.error('Failed to fill thumbnail_url:', error)
                results.errors++
                results.details.push({ videoId: '', title: '', error: 'Failed to fetch videos missing a thumbnail' })
            }
        }

        // Ready videos uploaded before the Stream webhook was set up kept duration 0, and the loop above only
        // looks at videos still processing. Fill those durations from Stream; nothing else on the row changes.
        // Stream is reached through the API token, as everywhere in this app (wrangler.jsonc: staging and preview
        // use other Stream accounts), not through a binding.
        //
        // Bounded: at most DURATION_BATCH rows per press, in id order after the client's `durationCursor`, and
        // nothing starts once the fill's budget is spent; every lookup and write carries the deadline signal.
        // The response's `durationCursor` is where the next press continues, or null once the end was reached
        // (the next press then starts over, retrying durations Stream did not know yet).
        const deadline = AbortSignal.timeout(FILL_BUDGET_MS)
        const DURATION_BATCH = 20
        const LOOKUP_TIMEOUT_MS = 8_000
        const missingFilter = 'duration_seconds.is.null,duration_seconds.eq.0'
        const eligible = () =>
            supabase
                .from('videos')
                .select('id, cloudflare_video_id, title', { count: 'exact' })
                .eq('processing_status', 'ready')
                .or(missingFilter)
                .not('cloudflare_video_id', 'is', null)

        let batch: Array<{ id: string; cloudflare_video_id: string | null; title: string }> = []
        let hasMore = false
        let pageLoaded = false
        try {
            // One row of lookahead tells a full last page from a page with more after it.
            let query = eligible().order('id', { ascending: true }).limit(DURATION_BATCH + 1).abortSignal(deadline)
            if (cursor) query = query.gt('id', cursor)
            const { data, error: missingError } = await query
            if (missingError) throw missingError
            hasMore = (data || []).length > DURATION_BATCH
            batch = (data || []).slice(0, DURATION_BATCH)
            pageLoaded = true
        } catch (error) {
            console.error('Failed to fetch videos missing a duration:', error)
            results.errors++
            results.details.push({ videoId: '', title: '', error: 'Failed to fetch videos missing a duration' })
        }

        const { videoManagement } = await import('@/src/services/cloudflare-stream')
        // The cursor only moves past a row that reached an outcome; a row cut off by the deadline is retried.
        let lastDone: string | null = null
        let stoppedEarly = false
        for (const video of batch) {
            if (deadline.aborted) {
                stoppedEarly = true
                break
            }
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
                    lastDone = video.id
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

                if (updateError && deadline.aborted) {
                    // The write may not have committed: stop and retry this row next press.
                    stoppedEarly = true
                    break
                }
                if (updateError) {
                    results.errors++
                    results.details.push({ videoId: video.id, title: video.title, error: `Failed to save duration: ${updateError.message}` })
                } else if ((written || []).length > 0) {
                    results.durationsFilled++
                    results.details.push({ videoId: video.id, title: video.title, durationSeconds: duration })
                }
                lastDone = video.id
            } catch (error) {
                if (deadline.aborted) {
                    stoppedEarly = true
                    break
                }
                lastDone = video.id
                console.error(`Error reading duration for ${video.title} (${video.id}):`, error)
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: error instanceof Error ? error.message : 'Unknown error'
                })
            }
        }
        results.durationsPaused = !pageLoaded || stoppedEarly
        if (!pageLoaded || stoppedEarly) {
            // Nothing proves the scan reached the end: continue after the last finished row (or where it began).
            results.durationCursor = lastDone ?? cursor
        } else if (hasMore) {
            results.durationCursor = lastDone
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
                if (!countError && typeof count === 'number') {
                    results.durationsRemaining = count
                    if (count === 0) {
                        // Nothing is left to continue with, whatever stopped the scan.
                        results.durationCursor = null
                        results.durationsPaused = false
                    }
                }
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
