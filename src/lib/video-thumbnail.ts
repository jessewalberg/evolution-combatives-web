/**
 * Public video thumbnail addresses (README, Video thumbnails).
 *
 * A row's `thumbnail_url` points at this Worker's own image route, never at
 * Stream: Stream thumbnails of signed videos need a token, and a Stream token
 * is also a playback token.
 */

import type { createAdminClient } from './supabase'

type AdminClient = ReturnType<typeof createAdminClient>

export const VIDEO_ROW_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// PostgREST filter: thumbnail_url is null or the empty string.
export const EMPTY_THUMBNAIL_FILTER = 'thumbnail_url.is.null,thumbnail_url.eq.'

/** `<APP_URL>/api/thumbnails/<id>`, or null when APP_URL is not a usable origin. */
export function publicThumbnailUrl(videoRowId: string): string | null {
    if (!VIDEO_ROW_ID_RE.test(videoRowId)) return null
    const appUrl = typeof process !== 'undefined' ? process.env.APP_URL : undefined
    if (!appUrl) return null
    try {
        const origin = new URL(appUrl).origin
        return `${origin}/api/thumbnails/${videoRowId.toLowerCase()}`
    } catch {
        return null
    }
}

/**
 * Set `thumbnail_url` on one row only if it is empty. Returns true when this
 * call wrote it. A set value (an admin's own image) is never overwritten.
 */
export async function fillEmptyThumbnailUrl(
    supabase: AdminClient,
    videoRowId: string,
    signal?: AbortSignal,
): Promise<boolean> {
    const url = publicThumbnailUrl(videoRowId)
    if (!url) return false
    let query = supabase
        .from('videos')
        .update({ thumbnail_url: url })
        .eq('id', videoRowId)
        .or(EMPTY_THUMBNAIL_FILTER)
        .select('id')
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (error) throw error
    return (data || []).length > 0
}

/** Best-effort fill for the paths that mark an upload ready; a miss is filled by the next Sync Status press. */
export async function tryFillEmptyThumbnailUrl(supabase: AdminClient, videoRowId: string): Promise<void> {
    try {
        await fillEmptyThumbnailUrl(supabase, videoRowId)
    } catch {
        console.error('Could not set thumbnail_url for video', videoRowId)
    }
}
