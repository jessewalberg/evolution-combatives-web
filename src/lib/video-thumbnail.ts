/**
 * Video stills, made once and stored in Supabase Storage (README, Video thumbnails).
 *
 * Only Sync Status and the paths that mark an upload ready call this: making a still spends two Cloudflare API calls
 * (a settings write and a token request) on the token that also signs playback, so no public request may do it.
 * The signed Stream URL is a playback bearer token: it never reaches a response, a log line or the stored object.
 */

import type { createAdminClient } from './supabase'
import { isValidStreamVideoId, videoManagement } from '@/src/services/cloudflare-stream'
import { shown } from './shown-error'

type AdminClient = ReturnType<typeof createAdminClient>

export const THUMBNAIL_BUCKET = 'video-thumbnails'
// PostgREST filter: thumbnail_url is null or the empty string.
export const EMPTY_THUMBNAIL_FILTER = 'thumbnail_url.is.null,thumbnail_url.eq.'

const VIDEO_ROW_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// One fixed size, 16:9, at the video's own thumbnail time.
const STILL = { width: 640, height: 360, fit: 'crop' } as const
const MAX_STILL_BYTES = 1024 * 1024
const FETCH_TIMEOUT_MS = 8_000
const TOKEN_LIFETIME_S = 5 * 60

/** Create the public bucket if it is missing. A bucket created meanwhile by another press counts as present. */
export async function ensureThumbnailBucket(supabase: AdminClient): Promise<void> {
    const { data } = await supabase.storage.getBucket(THUMBNAIL_BUCKET)
    if (data) return
    const { error } = await supabase.storage.createBucket(THUMBNAIL_BUCKET, {
        public: true,
        allowedMimeTypes: ['image/jpeg'],
        fileSizeLimit: MAX_STILL_BYTES,
    })
    if (error && !/already exists/i.test(error.message)) throw shown(new Error('Thumbnail bucket could not be created'))
}

/**
 * Make one row's still, store it, then set `thumbnail_url` where it is still empty. Returns true when this call
 * wrote `thumbnail_url`. Throws (with a fixed message) when any step fails; nothing is written for the row then.
 */
export async function storeVideoThumbnail(
    supabase: AdminClient,
    row: { id: string; cloudflare_video_id: string | null },
    signal?: AbortSignal,
): Promise<boolean> {
    const streamId = row.cloudflare_video_id
    if (!VIDEO_ROW_ID_RE.test(row.id) || !streamId || !isValidStreamVideoId(streamId)) return false
    const objectPath = `${row.id.toLowerCase()}.jpg`

    let bytes: ArrayBuffer
    try {
        const signedUrl = await videoManagement.generateThumbnailUrl(
            streamId,
            STILL,
            Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_S,
        )
        const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
        const image = await fetch(signedUrl, {
            redirect: 'manual',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        const contentType = image.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
        if (!image.ok || contentType !== 'image/jpeg') {
            await image.body?.cancel()
            throw new Error('bad answer')
        }
        bytes = await image.arrayBuffer()
    } catch {
        // Never pass the cause on: a fetch error can carry the signed URL.
        throw shown(new Error('Stream still could not be fetched'))
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_STILL_BYTES) throw shown(new Error('Stream still has the wrong size'))

    const upload = () => supabase.storage
        .from(THUMBNAIL_BUCKET)
        .upload(objectPath, bytes, { contentType: 'image/jpeg', upsert: true, cacheControl: '604800' })
    let { error: uploadError } = await upload()
    // The bucket is made on the first failed upload, not checked before each fill: one call less on every run.
    if (uploadError) ({ error: uploadError } = await ensureThumbnailBucket(supabase).then(upload))
    if (uploadError) throw shown(new Error('Still could not be stored'))
    const publicUrl = supabase.storage.from(THUMBNAIL_BUCKET).getPublicUrl(objectPath).data.publicUrl

    let update = supabase
        .from('videos')
        .update({ thumbnail_url: publicUrl })
        .eq('id', row.id)
        .or(EMPTY_THUMBNAIL_FILTER)
        // Return the column the `or` tests: PostgREST answers 42703 when it is missing (docs/video-processing.md).
        .select('id, thumbnail_url')
    if (signal) update = update.abortSignal(signal)
    const { data, error } = await update
    if (error) throw shown(new Error('thumbnail_url could not be saved'))
    return (data || []).length > 0
}

/**
 * For the paths that mark one upload ready (published or not). Best effort: a miss keeps the placeholder and
 * is retried by the next Sync Status press. Skips the API calls when the row already has a thumbnail_url.
 */
export async function tryStoreVideoThumbnail(supabase: AdminClient, videoRowId: string): Promise<void> {
    try {
        const { data: row, error } = await supabase
            .from('videos')
            .select('id, cloudflare_video_id, thumbnail_url')
            .eq('id', videoRowId)
            .maybeSingle()
        if (error || !row || row.thumbnail_url) return
        await storeVideoThumbnail(supabase, row)
    } catch {
        console.error('Could not store the still for video', videoRowId)
    }
}
