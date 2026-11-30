/**
 * Bearer-token authentication for the mobile API endpoints. Mobile requests
 * carry a Supabase JWT and are exempt from CSRF (no cookie auth involved).
 * Shared by /api/mobile/* server routes.
 */

import { createClient, type User, type SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseConfig } from './supabase'
import { json } from './http'

type MobileAuthSuccess = { user: User; supabase: SupabaseClient }
type MobileAuthError = { error: Response }
export type MobileAuthResult = MobileAuthSuccess | MobileAuthError

// `_label` names the caller; no longer logged (README.md, "The app's own log lines"), kept so callers need not change.
export async function validateMobileAppAuth(request: Request, _label = 'Mobile API'): Promise<MobileAuthResult> {
    try {
        const authHeader = request.headers.get('Authorization')
        const mobileClient = request.headers.get('X-Mobile-Client')
        const userAgent = request.headers.get('User-Agent')

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return {
                error: json(
                    { success: false, error: 'Bearer token required for mobile API' },
                    { status: 401 }
                )
            }
        }

        // Verify this is actually a mobile client request
        if (!mobileClient || !userAgent?.includes('EvolutionCombatives-Mobile')) {
            // Never the header values: a user agent is whatever the caller sends (README.md).
            console.warn('🚨 Non-mobile client accessing mobile endpoint')
            // Allow it but log the warning
        }

        const token = authHeader.replace('Bearer ', '')

        // Create Supabase client with the provided JWT token
        const { url, anonKey } = getSupabaseConfig()
        const supabase = createClient(url, anonKey, {
            global: {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            }
        })

        // Verify the user with the token
        const { data: { user }, error: userError } = await supabase.auth.getUser(token)

        if (userError || !user) {
            console.error('❌ Mobile user validation failed:', userError)
            return {
                error: json(
                    { success: false, error: 'Invalid authentication token' },
                    { status: 401 }
                )
            }
        }

        return { user, supabase }
    } catch (error) {
        console.error('Mobile auth validation error:', error)
        return {
            error: json(
                { success: false, error: 'Authentication failed' },
                { status: 500 }
            )
        }
    }
}
