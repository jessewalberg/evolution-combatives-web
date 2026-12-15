import { z } from 'zod'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'

const schema = z.object({ email: z.string().trim().min(1).email().transform((v) => v.toLowerCase()) })
const MIN_FORGOT_PASSWORD_WINDOW_MS = 350
const UNIFORM_OK = { success: true, message: 'If an admin account exists with that email, password reset instructions have been sent.' } as const
const isLoopback = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]'

/** Trusted origin for recovery redirect: configured ADMIN_URL/APP_URL only, or loopback in local dev. */
export function resolveResetRedirectOrigin(request: Request, env: { ADMIN_URL?: string; APP_URL?: string } = process.env): string | null {
    const configured = env.ADMIN_URL || env.APP_URL
    if (configured) {
        try {
            const u = new URL(configured)
            return u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback(u.hostname)) ? u.origin : null
        } catch {
            return null
        }
    }
    try {
        const u = new URL(request.url)
        return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopback(u.hostname) ? u.origin : null
    } catch {
        return null
    }
}

const methodNotAllowed = () =>
    json({ success: false, error: 'Method not allowed', message: 'This endpoint only accepts POST requests' }, { status: 405, headers: { Allow: 'POST' } })

export async function POST({ request }: { request: Request }) {
    let body: unknown
    try { body = await request.json() } catch {
        return json({ success: false, error: 'Validation error', message: 'Invalid request data' }, { status: 400 })
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) {
        return json({ success: false, error: 'Validation error', message: 'Invalid request data' }, { status: 400 })
    }
    const origin = resolveResetRedirectOrigin(request)
    if (!origin) {
        console.error('Password reset redirect origin is not configured')
        return json({ success: false, error: 'Internal server error', message: 'An unexpected error occurred. Please try again.' }, { status: 500 })
    }

    const startedAt = performance.now()
    const email = parsed.data.email
    try {
        const admin = createAdminClient()
        const escaped = email.replace(/[\\%_]/g, '\\$&')
        const { data: profiles, error: profileError } = await admin
            .from('profiles')
            .select('email, admin_role')
            .ilike('email', escaped)
            .not('admin_role', 'is', null)
            .limit(5)

        if (profileError) {
            console.warn('Password reset profile lookup failed')
        } else {
            const adminProfile = profiles?.find((r) => typeof r.email === 'string' && r.email.toLowerCase() === email && Boolean(r.admin_role))
            if (adminProfile) {
                const { error: resetError } = await admin.auth.resetPasswordForEmail(adminProfile.email, { redirectTo: `${origin}/reset-password` })
                if (resetError && process.env.NODE_ENV === 'development') console.warn('Password reset email dispatch refused by Supabase Auth')
            }
        }

        const elapsed = performance.now() - startedAt
        const remaining = Math.max(0, MIN_FORGOT_PASSWORD_WINDOW_MS - elapsed)
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining)))
        return json(UNIFORM_OK)
    } catch (error) {
        console.error('Forgot password API error:', error)
        return json({ success: false, error: 'Internal server error', message: 'An unexpected error occurred. Please try again.' }, { status: 500 })
    }
}

export const GET = methodNotAllowed
export const PUT = methodNotAllowed
export const DELETE = methodNotAllowed
export const PATCH = methodNotAllowed
