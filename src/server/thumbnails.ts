/**
 * GET /api/thumbnails/<video row id>: public JPEG still for the member app's cards (README, Video thumbnails).
 *
 * Only a published, ready row with a valid Stream id gets an image; anything else is an empty 404 and makes no
 * Stream call. The Worker gets a short-lived Stream token server-side and returns only the image bytes: the token
 * and the Stream URL never reach the response, its headers or a log line, because a Stream token is also a
 * playback token. The image is kept in the Workers Cache API under the request's own URL (custom domains only;
 * https://developers.cloudflare.com/workers/runtime-apis/cache/), so Stream is asked once per video per cache period.
 */

import { createAdminClient } from '@/src/lib/supabase'
import { VIDEO_ROW_ID_RE } from '@/src/lib/video-thumbnail'
import { CloudflareStreamError, isValidStreamVideoId, videoManagement } from '@/src/services/cloudflare-stream'

// One fixed size; the client cannot choose one. 16:9, Stream's `fit=crop`, at the video's own thumbnail time.
const STILL = { width: 640, height: 360, fit: 'crop' } as const
const IMAGE_CACHE_CONTROL = 'public, max-age=86400, s-maxage=604800'
const TOKEN_LIFETIME_S = 5 * 60
const UPSTREAM_TIMEOUT_MS = 8_000
const MAX_IMAGE_BYTES = 2_000_000

function emptyResponse(status: number): Response {
    return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}

function edgeCache(): Cache | undefined {
    const storage = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }) : undefined
    return storage?.default
}

// Memoized so the dynamic import is resolved once per isolate, not per request.
let waitUntilPromise: Promise<((promise: Promise<unknown>) => void) | undefined> | undefined

function getWaitUntil() {
    if (!waitUntilPromise) {
        waitUntilPromise = import(/* @vite-ignore */ 'cloudflare:workers')
            .then((mod) => mod.waitUntil)
            .catch(() => undefined)
    }
    return waitUntilPromise
}

export async function GET({ request, params }: { request: Request; params: { videoId: string } }): Promise<Response> {
    if (!params.videoId || !VIDEO_ROW_ID_RE.test(params.videoId)) return emptyResponse(404)
    const videoId = params.videoId.toLowerCase()

    // The key ignores the query string and case, so neither can force a new Stream call.
    const cacheKey = new URL(`/api/thumbnails/${videoId}`, request.url).toString()
    const cache = edgeCache()
    if (cache) {
        const hit = await cache.match(cacheKey)
        // A copy, because a matched response's headers are immutable and the middleware adds headers.
        if (hit) return new Response(hit.body, hit)
    }

    let streamId: string
    try {
        const { data: video, error } = await createAdminClient()
            .from('videos')
            .select('cloudflare_video_id')
            .eq('id', videoId)
            .eq('is_published', true)
            .eq('processing_status', 'ready')
            .maybeSingle()
        if (error) throw error
        if (!video?.cloudflare_video_id || !isValidStreamVideoId(video.cloudflare_video_id)) {
            return emptyResponse(404)
        }
        streamId = video.cloudflare_video_id
    } catch {
        console.error('Thumbnail lookup failed for video', videoId)
        return emptyResponse(502)
    }

    try {
        const signedUrl = await videoManagement.generateThumbnailUrl(
            streamId,
            STILL,
            Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_S,
        )
        const upstream = await fetch(signedUrl, {
            redirect: 'manual',
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        })
        const contentType = upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
        if (!upstream.ok || contentType !== 'image/jpeg') {
            await upstream.body?.cancel()
            console.error('Thumbnail upstream answered', upstream.status, 'for video', videoId)
            return emptyResponse(502)
        }
        const bytes = await upstream.arrayBuffer()
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
            console.error('Thumbnail upstream size out of range for video', videoId)
            return emptyResponse(502)
        }

        const response = new Response(bytes, {
            status: 200,
            headers: {
                'Content-Type': 'image/jpeg',
                'Content-Length': String(bytes.byteLength),
                'Cache-Control': IMAGE_CACHE_CONTROL,
                'X-Content-Type-Options': 'nosniff',
            },
        })
        if (cache) {
            const put = cache.put(cacheKey, response.clone()).catch(() => {
                console.error('Thumbnail cache write failed for video', videoId)
            })
            const waitUntil = await getWaitUntil()
            if (waitUntil) waitUntil(put)
            else await put
        }
        return response
    } catch (error) {
        // Never log the error itself: a fetch error can carry the signed URL.
        console.error('Thumbnail fetch failed for video', videoId)
        return emptyResponse(error instanceof CloudflareStreamError && error.code === 503 ? 503 : 502)
    }
}
