/**
 * Cloudflare Stream Webhook Handler
 * Handles video processing notifications from Cloudflare Stream
 */

import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { tryStoreVideoThumbnail } from '@/src/lib/video-thumbnail'
import { isValidStreamVideoId } from '@/src/services/cloudflare-stream'

// Cloudflare Stream webhook payload is the video object itself
// See: https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/
interface CloudflareStreamWebhookPayload {
    uid: string
    readyToStream: boolean
    status: {
        state: 'queued' | 'inprogress' | 'ready' | 'error' | 'downloading' | 'pendingupload'
        pctComplete?: string
        errorReasonCode?: string
        errReasonCode?: string
    }
    meta?: Record<string, unknown>
    playback?: {
        hls?: string
        dash?: string
    }
    duration?: number
    input?: {
        width?: number
        height?: number
    }
    created?: string
    modified?: string
    size?: number
}

// Database update retry configuration
const RETRY_CONFIG = {
    maxRetries: 3,
    initialDelay: 1000, // 1 second
    maxDelay: 10000, // 10 seconds
    backoffMultiplier: 2
}

// Maximum age for webhook requests (5 minutes) and raw payload cap (256 KiB)
const MAX_TIMESTAMP_AGE_SECONDS = 300
const MAX_PAYLOAD_BYTES = 256 * 1024
const MISSING_RELATION_CODES = new Set(['42P01', 'PGRST205'])
const MISSING_COLUMN_CODES = new Set(['42703', 'PGRST204'])

function isContentLengthTooLarge(request: Request, maxBytes: number): boolean {
    const header = request.headers.get('content-length')?.trim()
    return header !== undefined && /^\d+$/.test(header) && Number(header) > maxBytes
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
    if (isContentLengthTooLarge(request, maxBytes)) return null
    if (!request.body) return new Uint8Array(0)
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value?.byteLength) continue
            totalBytes += value.byteLength
            if (totalBytes > maxBytes) {
                await reader.cancel().catch(() => undefined)
                return null
            }
            chunks.push(value)
        }
    } finally {
        reader.releaseLock()
    }
    const body = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.byteLength
    }
    return body
}

// Constant-time comparison for both Node.js and Cloudflare Workers.
function timingSafeEqual(expected: Uint8Array, received: Uint8Array): boolean {
    const lengthsMatch = expected.byteLength === received.byteLength
    const compareTarget = lengthsMatch ? received : expected
    let diff = 0
    for (let i = 0; i < expected.byteLength; i++) {
        diff |= expected[i] ^ compareTarget[i]
    }
    return lengthsMatch && diff === 0
}

// Webhook signature verification per Cloudflare Stream docs
// Header format: Webhook-Signature: time=<unix_ts>,sig1=<hex_signature>
// Signature source: "<time>.<body>"
async function verifyWebhookSignature(
    payload: Uint8Array,
    signatureHeader: string | null,
    secret: string
): Promise<{ valid: true; deliveryKey: string } | { valid: false }> {
    if (!signatureHeader || !secret) {
        return { valid: false }
    }

    try {
        // Parse "time=<unix_ts>,sig1=<hex_signature>"
        const parts = Object.fromEntries(
            signatureHeader.split(',').map(part => {
                const [key, value] = part.split('=')
                return [key, value]
            })
        )

        const time = parts['time']
        const receivedSig = parts['sig1']

        if (!time || !/^\d+$/.test(time) || !receivedSig) {
            return { valid: false }
        }

        // Validate timestamp (two-sided: reject old AND future requests)
        const timestamp = parseInt(time, 10)
        if (isNaN(timestamp)) {
            return { valid: false }
        }
        const now = Math.floor(Date.now() / 1000)
        const diff = now - timestamp
        if (diff > MAX_TIMESTAMP_AGE_SECONDS || diff < -MAX_TIMESTAMP_AGE_SECONDS) {
            return { valid: false }
        }

        // Build source string: "<time>.<body>"
        const encoder = new TextEncoder()
        const prefix = encoder.encode(`${time}.`)
        const source = new Uint8Array(prefix.length + payload.length)
        source.set(prefix)
        source.set(payload, prefix.length)

        const key = await crypto.subtle.importKey(
            'raw',
            encoder.encode(secret),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign']
        )

        const signature = await crypto.subtle.sign(
            'HMAC',
            key,
            source
        )

        const expectedSig = Array.from(new Uint8Array(signature))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')

        // Use timing-safe comparison
        const expectedBytes = encoder.encode(expectedSig)
        const receivedBytes = encoder.encode(receivedSig)

        if (!timingSafeEqual(expectedBytes, receivedBytes)) {
            return { valid: false }
        }

        const digest = await crypto.subtle.digest('SHA-256', source)
        const deliveryKey = Array.from(new Uint8Array(digest))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')

        return { valid: true, deliveryKey }
    } catch {
        return { valid: false }
    }
}

// Retry logic for database operations
async function withRetry<T>(
    operation: () => Promise<T>,
    retryCount = 0
): Promise<T> {
    try {
        return await operation()
    } catch (error) {
        if (retryCount >= RETRY_CONFIG.maxRetries) {
            console.error('Stream webhook processing failed after retries')
            throw error
        }

        const delay = Math.min(
            RETRY_CONFIG.initialDelay * Math.pow(RETRY_CONFIG.backoffMultiplier, retryCount),
            RETRY_CONFIG.maxDelay
        )

        console.warn('Stream webhook processing failed, retrying')

        await new Promise(resolve => setTimeout(resolve, delay))
        return withRetry(operation, retryCount + 1)
    }
}

// Known states that we handle - unknown states are a no-op
const KNOWN_STATES = new Set(['ready', 'inprogress', 'error', 'queued', 'downloading', 'pendingupload'])

// Derive DB status from webhook payload
// Returns null for unknown states (no-op)
// Ready videos stay unpublished until an admin publishes them.
function deriveStatusFromPayload(payload: CloudflareStreamWebhookPayload): {
    processingStatus: string
    metadata: Record<string, unknown>
} | null {
    const state = payload.status?.state
    
    // Unknown state is a no-op
    if (!state || !KNOWN_STATES.has(state)) {
        return null
    }

    const metadata: Record<string, unknown> = {}

    // Derive status based on state and readyToStream
    if (state === 'ready' && payload.readyToStream) {
        // Extract video metadata for ready state
        if (typeof payload.duration === 'number' && payload.duration >= 0 && payload.duration <= 2147483647) {
            metadata.duration = Math.round(payload.duration)
        }
        return { processingStatus: 'ready', metadata }
    }

    if (state === 'error') {
        return { processingStatus: 'error', metadata }
    }

    if (state === 'inprogress' || state === 'queued' || state === 'downloading' || state === 'pendingupload') {
        return { processingStatus: 'processing', metadata }
    }

    // Ready but not readyToStream yet - still processing
    if (state === 'ready' && !payload.readyToStream) {
        return { processingStatus: 'processing', metadata }
    }

    return null
}

// Update video status in Supabase
// Returns false if no update was made (unknown state)
async function updateVideoStatus(
    videoUid: string,
    payload: CloudflareStreamWebhookPayload
): Promise<boolean> {
    const derived = deriveStatusFromPayload(payload)
    
    // Unknown state is a no-op
    if (!derived) {
        return false
    }

    const supabase = createAdminClient()

    // Find video by Cloudflare UID
    const { data: video, error: fetchError } = await supabase
        .from('videos')
        .select('id')
        .eq('cloudflare_video_id', videoUid)
        .single()

    if (fetchError || !video) {
        throw new Error('Stream video lookup failed')
    }

    // Build update data - webhook updates processing_status but never is_published.
    // Admins control publishing; the webhook reflects transcode completion only.
    const updateData: Record<string, unknown> = {
        processing_status: derived.processingStatus,
        updated_at: new Date().toISOString()
    }

    // Add metadata fields if they exist
    const { metadata } = derived
    if (metadata.duration !== undefined) updateData.duration_seconds = metadata.duration
    const { error: updateError } = await supabase
        .from('videos')
        .update(updateData)
        .eq('id', video.id)
        .eq('cloudflare_video_id', videoUid)
        .select('id').single()

    if (updateError) {
        throw new Error('Stream video update failed')
    }

    if (derived.processingStatus === 'ready') await tryStoreVideoThumbnail(supabase, video.id)

    return true
}

type Persistence = 'stored' | 'unavailable' | 'failed' | 'skipped' | 'duplicate'

async function persist(write: () => PromiseLike<{ error: { code?: string } | null }>): Promise<Persistence> {
    try {
        const { error } = await write()
        if (!error) return 'stored'
        return MISSING_RELATION_CODES.has(error.code ?? '') ? 'unavailable' : 'failed'
    } catch {
        return 'failed'
    }
}

// Send admin notifications for important events
async function sendAdminNotification(
    payload: CloudflareStreamWebhookPayload
) {
    const supabase = createAdminClient()
    const state = payload.status?.state
    if (state !== 'error' && !(state === 'ready' && payload.readyToStream)) {
        return { notifications: 'skipped', system_logs: 'skipped' }
    }

    const isError = state === 'error'
    const notificationTitle = isError
        ? 'Video Processing Failed'
        : 'Video Processing Complete'

    const notificationMessage = isError
        ? `Video "${payload.uid}" failed to process`
        : `Video "${payload.uid}" is now ready for viewing`

    // Get admin users to notify
    const notify = async () => {
        const { data: admins, error: adminsError } = await supabase
            .from('profiles')
            .select('id')
            .in('admin_role', ['super_admin', 'content_admin', 'content_support_admin'])
        if (adminsError) return 'failed'

        // Create notification records
        const notifications = admins?.map((admin: { id: string }) => ({
            user_id: admin.id,
            title: notificationTitle,
            message: notificationMessage,
            type: isError ? 'error' : 'success',
            category: 'video_processing',
            metadata: {
                video_uid: payload.uid,
                state: state,
                timestamp: new Date().toISOString()
            },
            created_at: new Date().toISOString()
        })) || []

        if (!notifications.length) return 'skipped'
        return persist(() => supabase.from('notifications').insert(notifications))
    }

    // Also log to system for monitoring
    const system_logs = await persist(() => supabase
        .from('system_logs')
        .insert({
            level: isError ? 'error' : 'info',
            category: 'video_processing',
            message: notificationMessage,
            metadata: {
                video_uid: payload.uid,
                state: state
            },
            created_at: new Date().toISOString()
        }))
    return { notifications: await notify().catch(() => 'failed'), system_logs }
}

// Persist documented reason codes, never Stream's free text, signed URLs, or upload metadata.
const ERROR_CODES = new Set(['ERR_NON_VIDEO', 'ERR_DURATION_EXCEED_CONSTRAINT', 'ERR_FETCH_ORIGIN_ERROR',
    'ERR_MALFORMED_VIDEO', 'ERR_DURATION_TOO_SHORT', 'ERR_UNKNOWN'])

async function hasProcessedDelivery(deliveryKey: string): Promise<boolean> {
    try {
        const { data, error } = await createAdminClient()
            .from('webhook_logs').select('id').eq('delivery_key', deliveryKey).eq('success', true).limit(1)
        return !error && Array.isArray(data) && data.length > 0
    } catch {
        return false
    }
}

async function logWebhookEvent(
    payload: CloudflareStreamWebhookPayload,
    success: boolean,
    deliveryKey?: string
): Promise<Persistence> {
    const { width, height } = payload.input ?? {}
    const state = payload.status?.state
    const reason = payload.status?.errReasonCode || payload.status?.errorReasonCode
    const row = {
        cloudflare_video_id: payload.uid,
        event_type: KNOWN_STATES.has(state) ? state : 'unknown',
        resolution: Number.isInteger(width) && Number.isInteger(height) ? `${width}x${height}` : null,
        error_code: state === 'error' ? (reason && ERROR_CODES.has(reason) ? reason : 'ERR_UNKNOWN') : null,
        error_message: state === 'error' ? 'Stream could not process this video' : null,
        success,
    }
    const supabase = createAdminClient()
    const insert = (record: typeof row & { delivery_key?: string }) => supabase.from('webhook_logs').insert(record)
    try {
        const { error } = await (deliveryKey ? insert({ ...row, delivery_key: deliveryKey }) : insert(row))
        if (!error) return 'stored'
        if (error.code === '23505') return 'duplicate'
        if (deliveryKey && MISSING_COLUMN_CODES.has(error.code ?? '')) return persist(() => insert(row))
        return MISSING_RELATION_CODES.has(error.code ?? '') ? 'unavailable' : 'failed'
    } catch {
        return 'failed'
    }
}

function deduplicatedResponse(payload: CloudflareStreamWebhookPayload) {
    return json({ success: true, videoUid: payload.uid, state: payload.status?.state, updated: false, deduplicated: true }, { status: 200 })
}

// Main webhook handler
export async function POST({ request }: { request: Request }) {
    let payload: CloudflareStreamWebhookPayload | undefined

    try {
        // Verify webhook signature
        const signature = request.headers.get('Webhook-Signature')
        const webhookSecret = process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET

        if (!webhookSecret) {
            return json(
                { error: 'Webhook not configured' },
                { status: 503 }
            )
        }

        if (isContentLengthTooLarge(request, MAX_PAYLOAD_BYTES)) return json({ error: 'Payload too large' }, { status: 413 })
        if (!signature) return json({ error: 'Invalid signature' }, { status: 401 })
        const webhookPayload = await readBoundedBody(request, MAX_PAYLOAD_BYTES)
        if (webhookPayload === null) return json({ error: 'Payload too large' }, { status: 413 })
        const verification = await verifyWebhookSignature(
            webhookPayload,
            signature,
            webhookSecret
        )

        if (!verification.valid) {
            return json(
                { error: 'Invalid signature' },
                { status: 401 }
            )
        }

        // Parse JSON
        try {
            payload = JSON.parse(new TextDecoder().decode(webhookPayload))
        } catch {
            return json(
                { error: 'Invalid JSON payload' },
                { status: 400 }
            )
        }

        // Validate uid format before any DB lookup
        if (typeof payload?.uid !== 'string' || !isValidStreamVideoId(payload.uid)) {
            return json(
                { error: 'Invalid video ID format' },
                { status: 400 }
            )
        }

        // Deduplicate repeated signed deliveries within the replay window
        if (await hasProcessedDelivery(verification.deliveryKey)) return deduplicatedResponse(payload)

        // Process the webhook event with retry logic
        const updated = await withRetry(() => updateVideoStatus(payload!.uid, payload!))
        const webhookLogs = await logWebhookEvent(payload, true, verification.deliveryKey)
        if (webhookLogs === 'duplicate') return deduplicatedResponse(payload)
        const notices = await sendAdminNotification(payload)
        const persistence = { ...notices, webhook_logs: webhookLogs }
        if (Object.values(persistence).some(status => status === 'unavailable' || status === 'failed')) {
            console.warn('Stream webhook optional records could not be stored')
        }

        return json(
            {
                success: true,
                videoUid: payload.uid,
                state: payload.status?.state,
                updated,
                persistence
            },
            { status: 200 }
        )

    } catch {

        // Log failed webhook processing
        if (payload && await logWebhookEvent(payload, false) !== 'stored') {
            console.warn('Stream webhook failure record could not be stored')
        }

        return json(
            {
                error: 'Webhook processing failed',
                // Fixed text, never the error's own (docs/visitor-errors.md).
                message: 'The event could not be processed'
            },
            { status: 500 }
        )
    }
}

// Handle other HTTP methods
export async function GET() {
    return json(
        { message: 'Cloudflare Stream webhook endpoint' },
        { status: 200 }
    )
}

export async function PUT() {
    return json(
        { error: 'Method not allowed' },
        { status: 405 }
    )
}

export async function DELETE() {
    return json(
        { error: 'Method not allowed' },
        { status: 405 }
    )
}
