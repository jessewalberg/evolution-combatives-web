import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import {
    EMPTY_THUMBNAIL_FILTER,
    storeVideoThumbnail,
    tryStoreVideoThumbnail,
} from '@/src/lib/video-thumbnail'
import { CloudflareStreamError, isValidStreamVideoId, streamStateOf } from '@/src/services/cloudflare-stream'

// Budget of the duration fill below. It starts when the fill starts, after the status pass, so a slow status pass can
// never leave the fill without time. The fill starts lookups and database calls only inside it, and every one of them
// is aborted when it runs out. In the hourly run it is shortened by the time the budgeted status check took.
const FILL_BUDGET_MS = 20_000
const DURATION_BATCH = 20
const LOOKUP_TIMEOUT_MS = 8_000
// The hourly run's status check (docs/video-processing.md, How a finished upload becomes ready): no Stream webhook is
// registered, so a finished upload an admin published from the edit page would otherwise stay processing. At most
// STATUSES_PER_RUN rows, newest first, inside STATUS_BUDGET_MS, each lookup at most LOOKUP_TIMEOUT_MS. Its lookups come
// out of DURATION_BATCH and its time out of FILL_BUDGET_MS, so a run stays inside about 30 s and 70 Stream API calls.
const STATUS_BUDGET_MS = 5_000
const STATUSES_PER_RUN = 10
// Stream's answer for a video it does not have: HTTP 404 with error code 10003. getVideoDetails wraps the
// CloudflareStreamError that handleStreamResponse threw (code: the HTTP status of an answer that is not ok; details:
// Stream's `errors`) as its own details. Both are needed: a bare 404 (a wrong account or path answers 404 for every
// video) must not mark them all error, and a 5xx carrying 10003 is a failure to retry, not a missing video.
function streamHasNoSuchVideo(error: unknown): boolean {
    const inner = error instanceof CloudflareStreamError ? error.details : undefined
    if (!(inner instanceof CloudflareStreamError) || inner.code !== 404 || !Array.isArray(inner.details)) return false
    return inner.details.some((e) => (e as { code?: unknown } | null)?.code === 10003)
}
// Budget of the still fill, which runs before the duration fill. Each still spends 2 Cloudflare API calls on the
// token that signs playback (1,200 per 5 minutes per user), so a press makes at most STILLS_PER_PRESS of them,
// counting the ones the status loop makes for uploads it marks ready.
const THUMBNAIL_BUDGET_MS = 10_000
const STILLS_PER_PRESS = 25
const THUMBNAIL_CONCURRENCY = 5
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Settles with `work`, or rejects once `signal` aborts: a stalled Storage or Stream call cannot hold a phase past its budget.
const until = <T>(work: Promise<T>, signal: AbortSignal) => Promise.race([work, new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})])

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    // Parse the duration-fill cursor before anything is written. An empty or non-object body means "from the start".
    const rawBody: unknown = await request.json().catch(() => null)
    const rawCursor = rawBody && typeof rawBody === 'object' ? (rawBody as { durationCursor?: unknown }).durationCursor : null
    const cursor = typeof rawCursor === 'string' && UUID_RE.test(rawCursor) ? rawCursor.toLowerCase() : null
    const answer = await syncVideos({ cursor, statuses: 'every' })
    return json(answer.body, answer.status === 500 ? { status: 500 } : {})
}

/**
 * Sync Status's work, shared with the production Worker's hourly run (src/server.ts, docs/video-processing.md).
 * Sync Status passes `statuses: 'every'` (every processing row, no budget); the hourly run passes `'budgeted'`
 * (at most STATUSES_PER_RUN rows inside STATUS_BUDGET_MS, no still made in that phase).
 * Never reached by HTTP except through POST above, after its content.write check.
 */
export async function syncVideos({ cursor, statuses }: { cursor: string | null; statuses: 'every' | 'budgeted' }) {
    try {
        const supabase = createAdminClient()

        // Get all videos currently in processing status
        const { data: processingVideos, error } = statuses === 'budgeted' ? { data: [], error: null } : await supabase
            .from('videos')
            .select('id, cloudflare_video_id, title, processing_status, created_at')
            .eq('processing_status', 'processing')
            .order('created_at', { ascending: false })

        if (error) {
            console.error('Failed to fetch processing videos:', error)
            return { status: 500, body: { success: false, error: 'Failed to fetch processing videos' } } as const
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
            // rows whose still could not be made this press; they keep the placeholder and are retried next press
            thumbnailsFailed: 0,
            // null: not known (the query failed)
            thumbnailsRemaining: null as number | null,
            details: [] as VideoDetail[]
        }

        let stillsLeft = STILLS_PER_PRESS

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

                console.log('Checking video, id and Cloudflare id:', video.id, video.cloudflare_video_id)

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
                        // The answer says which step failed; the error itself goes to the server's log.
                        console.error('Failed to update video:', video.id, updateError)
                        results.errors++
                        results.details.push({
                            videoId: video.id,
                            title: video.title,
                            error: 'Failed to update'
                        })
                    } else {
                        results.updated++
                        if (updateData.processing_status === 'ready' && stillsLeft > 0) {
                            stillsLeft--
                            await tryStoreVideoThumbnail(supabase, video.id)
                        }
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
                console.error('Error checking video:', video.id, error)
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: shownText(error, 'Unknown error')
                })
            }
        }

        // The hourly run's status check, bounded unlike the loop above: processing rows newest first, at most
        // STATUSES_PER_RUN, every lookup and write carrying the phase's deadline. Stream's ready or error is written only
        // where the row is still processing with the same Stream id. It makes no still: the still phase below, in the
        // same run, makes the still of a published row it marked ready.
        let statusLookups = 0
        let statusMs = 0
        if (statuses === 'budgeted') {
            const statusStarted = Date.now()
            const statusDeadline = AbortSignal.timeout(STATUS_BUDGET_MS)
            let statusCut = false
            try {
                const { data: waiting, error: waitingError } = await supabase
                    .from('videos')
                    .select('id, cloudflare_video_id')
                    .eq('processing_status', 'processing')
                    .filter('cloudflare_video_id', 'match', '^[a-f0-9]{32}$')
                    .order('created_at', { ascending: false })
                    .limit(STATUSES_PER_RUN)
                    .abortSignal(statusDeadline)
                if (waitingError) throw waitingError
                const { videoManagement } = await import('@/src/services/cloudflare-stream')
                for (const video of waiting || []) {
                    if (statusDeadline.aborted) {
                        statusCut = true
                        break
                    }
                    const streamId = video.cloudflare_video_id
                    if (!streamId || !isValidStreamVideoId(streamId)) continue
                    statusLookups++
                    results.checked++
                    try {
                        let state: ReturnType<typeof streamStateOf>
                        // A video Stream does not have turns error, as an update, not a failure: else the record would
                        // stay 500 every hour (docs/video-processing.md). Any other lookup failure stays a failure.
                        let gone = false
                        try {
                            state = streamStateOf(await videoManagement.getVideoDetails(streamId, {
                                signal: AbortSignal.any([statusDeadline, AbortSignal.timeout(LOOKUP_TIMEOUT_MS)]),
                            }))
                        } catch (lookupError) {
                            if (!streamHasNoSuchVideo(lookupError)) throw lookupError
                            state = 'error'
                            gone = true
                        }
                        if (state !== 'ready' && state !== 'error') continue
                        const { data: written, error: writeError } = await supabase
                            .from('videos')
                            .update({ processing_status: state, updated_at: new Date().toISOString() })
                            .eq('id', video.id)
                            .eq('processing_status', 'processing')
                            .eq('cloudflare_video_id', streamId)
                            .select('id, processing_status')
                            .abortSignal(statusDeadline)
                        if (writeError) throw writeError
                        if ((written || []).length > 0) {
                            results.updated++
                            if (gone) console.warn('Status set to error for video', video.id, 'Stream has no such video')
                            results.details.push({ videoId: video.id, title: '', oldStatus: 'processing', newStatus: state, cloudflareStatus: state })
                        }
                    } catch {
                        if (statusDeadline.aborted) {
                            statusCut = true
                            break
                        }
                        // The row id only: a lookup's error can carry Stream's text.
                        console.warn('Status not checked for video', video.id)
                        results.errors++
                        results.details.push({ videoId: video.id, title: '', error: 'Status not checked' })
                    }
                }
                if (statusCut) throw statusDeadline.reason
            } catch (error) {
                // Cut short by its budget (a stalled Stream or Supabase call): said once, and reported as the phase failing.
                if (statusDeadline.aborted) console.error('Video statuses cut short by their budget')
                else console.error('Failed to check video statuses:', error)
                results.errors++
                results.details.push({ videoId: '', title: '', error: 'Video statuses were not checked' })
            }
            statusMs = Math.min(STATUS_BUDGET_MS, Date.now() - statusStarted)
        }

        // Published, ready rows with a valid Stream id and an empty thumbnail_url get their still, made once and
        // stored in Supabase Storage (README, Video thumbnails). A set thumbnail_url is never overwritten, so a
        // second press writes nothing new. At most stillsLeft rows, inside the budget; a failed row writes nothing.
        const thumbnailDeadline = AbortSignal.timeout(THUMBNAIL_BUDGET_MS)
        try {
            const { data: rows, count, error: thumbnailError } = await supabase
                .from('videos')
                .select('id, cloudflare_video_id, title', { count: 'exact' })
                .eq('is_published', true)
                .eq('processing_status', 'ready')
                .filter('cloudflare_video_id', 'match', '^[a-f0-9]{32}$')
                .or(EMPTY_THUMBNAIL_FILTER)
                .order('id', { ascending: true })
                .limit(stillsLeft)
                .abortSignal(thumbnailDeadline)
            if (thumbnailError) throw thumbnailError
            const queue = (rows || []).filter((row) => row.cloudflare_video_id && isValidStreamVideoId(row.cloudflare_video_id))
            const fillNext = async () => {
                while (queue.length > 0 && !thumbnailDeadline.aborted) {
                    const row = queue.shift()!
                    try {
                        if (await until(storeVideoThumbnail(supabase, row, thumbnailDeadline), thumbnailDeadline)) results.thumbnailsFilled++
                    } catch (error) {
                        if (thumbnailDeadline.aborted) return
                        // One warn line per failed still: its row id and the fixed text the failing step threw
                        // (src/lib/video-thumbnail.ts), never the vendor's text, a token or a signed URL.
                        const videoRowId = row.id
                        const stillFailure = shownText(error, 'Still could not be made')
                        console.warn('Still not made for video', videoRowId, stillFailure)
                        results.thumbnailsFailed++
                        results.errors++
                        results.details.push({
                            videoId: row.id,
                            title: row.title,
                            error: stillFailure,
                        })
                    }
                }
            }
            await Promise.all(Array.from({ length: THUMBNAIL_CONCURRENCY }, fillNext))
            if (typeof count === 'number') results.thumbnailsRemaining = Math.max(0, count - results.thumbnailsFilled)
            // Cut short by its budget (a stalled Storage or Stream call): reported as the phase failing.
            if (thumbnailDeadline.aborted) throw thumbnailDeadline.reason
        } catch (error) {
            // Said once: the budget, or the query's error class (never its text).
            if (thumbnailDeadline.aborted) console.error('Video stills cut short by their budget')
            else console.error('Failed to fill video stills:', error)
            results.errors++
            results.details.push({ videoId: '', title: '', error: 'Video stills were not made' })
        }

        // Ready videos can lack a length: no Stream webhook is registered (docs/video-processing.md), and the status
        // paths write only the status. Fill those durations from Stream; nothing else on the row changes.
        // Stream is reached through the API token, as everywhere in this app (wrangler.jsonc: staging and preview
        // use other Stream accounts), not through a binding.
        //
        // Bounded: at most DURATION_BATCH rows per press (less the hourly status check's lookups), in id order after the client's `durationCursor`, and
        // nothing starts once the fill's budget is spent; every lookup and write carries the deadline signal.
        // The response's `durationCursor` is where the next press continues, or null once the end was reached
        // (the next press then starts over, retrying durations Stream did not know yet).
        // In the hourly run the status check's lookups and time come out of this phase's (STATUS_BUDGET_MS above).
        const deadline = AbortSignal.timeout(FILL_BUDGET_MS - statusMs)
        const durationBatch = DURATION_BATCH - statusLookups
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
            let query = eligible().order('id', { ascending: true }).limit(durationBatch + 1).abortSignal(deadline)
            if (cursor) query = query.gt('id', cursor)
            const { data, error: missingError } = await query
            if (missingError) throw missingError
            hasMore = (data || []).length > durationBatch
            batch = (data || []).slice(0, durationBatch)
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
                    // Return the column the `or` tests: PostgREST answers 42703 when it is missing (docs/video-processing.md).
                    .select('id, duration_seconds')
                    .abortSignal(deadline)

                if (updateError && deadline.aborted) {
                    // The write may not have committed: stop and retry this row next press.
                    stoppedEarly = true
                    break
                }
                if (updateError) {
                    console.error('Failed to save a video duration:', updateError)
                    results.errors++
                    results.details.push({ videoId: video.id, title: video.title, error: 'Failed to save duration' })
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
                console.error('Error reading a video duration:', error)
                results.errors++
                results.details.push({
                    videoId: video.id,
                    title: video.title,
                    error: shownText(error, 'Unknown error')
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

        // Counts and per-video errors stay in the answer; the fill's lines carry no row id.
        console.log('Sync finished')

        return { status: 200, body: { success: true, results } } as const
    } catch (error) {
        console.error('Video processing sync API error:', error)
        return { status: 500, body: { success: false, error: shownText(error, 'Unknown error') } } as const
    }
}
