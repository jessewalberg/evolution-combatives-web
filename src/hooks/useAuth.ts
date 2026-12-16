/**
 * Evolution Combatives - Authentication Hook
 * Refactored auth state management for admin dashboard using shared services
 *
 * @description Authentication hook with TanStack Query, Zustand, and shared services
 * @author Evolution Combatives
 */

import { useNavigate } from '@tanstack/react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { createBrowserClient } from '../lib/supabase-browser'
import { hasAccessToDiscipline } from '../lib/shared/constants/subscriptionTiers'
import type { AdminRole, SubscriptionTier } from 'shared/types/database'

/**
 * Explicit row shapes for the profile/subscription queries. The shared
 * Database type predates recent schema migrations, which makes supabase-js
 * infer `never` rows for these tables; these casts keep the hook's public
 * shape typed until the Database types are regenerated.
 */
interface ProfileRow {
    id: string
    email: string | null
    full_name: string | null
    admin_role: AdminRole | null
    avatar_url: string | null
    subscription_tier: SubscriptionTier | null
    last_login_at: string | null
    last_activity_at: string | null
    created_at: string | null
    [key: string]: unknown
}

interface SubscriptionRow {
    tier: SubscriptionTier | null
    status: string | null
    [key: string]: unknown
}

const supabase = createBrowserClient()

const ROLE_PERMISSIONS: Record<NonNullable<AdminRole>, Set<string>> = {
    super_admin: new Set([
        'admin.all',
        'dashboard.read',
        'content.read', 'content.write', 'content.delete',
        'users.read', 'users.write', 'users.delete',
        'analytics.read', 'analytics.write',
        'support.read', 'support.write',
        'qa.read', 'qa.write'
    ]),
    content_admin: new Set([
        'dashboard.read',
        'content.read', 'content.write', 'content.delete',
        'users.read',
        'analytics.read'
    ]),
    support_admin: new Set(['dashboard.read', 'users.read', 'support.read', 'support.write', 'qa.read', 'qa.write']),
}

export function useAuth() {
    const navigate = useNavigate()
    const queryClient = useQueryClient()

    const { data: session } = useQuery({
        queryKey: ['auth', 'session'],
        queryFn: async () => {
            const { data: { session } } = await supabase.auth.getSession()
            return session
        },
        staleTime: 10 * 60 * 1000, // Increased to 10 minutes
        refetchOnWindowFocus: false, // Disabled to prevent excessive requests
        refetchOnMount: false, // Only fetch once per mount
        retry: 1, // Reduce retry attempts
    })

    const { data: profile } = useQuery({
        queryKey: ['auth', 'profile', session?.user.id],
        queryFn: async () => {
            if (!session?.user.id) return null
            const { data } = await supabase
                .from('profiles')
                .select('*')
                .eq('id', session.user.id)
                .single()
            return data as ProfileRow | null
        },
        enabled: !!session?.user.id,
        staleTime: 15 * 60 * 1000, // 15 minutes - profile rarely changes
        refetchOnWindowFocus: false,
        retry: 1,
    })

    // Get user's subscription tier (defaults to 'none' if no subscription)
    const { data: subscription } = useQuery({
        queryKey: ['auth', 'subscription', session?.user.id],
        queryFn: async () => {
            if (!session?.user.id) return null
            const { data } = await supabase
                .from('subscriptions')
                .select('*')
                .eq('user_id', session.user.id)
                .eq('status', 'active')
                .single()
            return data as SubscriptionRow | null
        },
        enabled: !!session?.user.id,
        staleTime: 15 * 60 * 1000,
        refetchOnWindowFocus: false,
        retry: 1,
    })

    // Determine user's subscription tier (defaults to 'none' for free access)
    const userTier = subscription?.tier || 'none'

    const loginMutation = useMutation({
        mutationFn: (credentials: { email: string; password: string }) =>
            supabase.auth.signInWithPassword({
                email: credentials.email,
                password: credentials.password
            }),
        onSuccess: async (result) => {
            if (result.error || !result.data) {
                toast.error('Login failed', { description: result.error?.message })
                return
            }
            toast.success('Login successful')
            await queryClient.invalidateQueries({ queryKey: ['auth'] })
            void navigate({ to: '/dashboard' as never })
        },
    })

    const logoutMutation = useMutation({
        mutationFn: () => supabase.auth.signOut(),
        onSuccess: async (result) => {
            if (result.error) {
                toast.error('Logout failed', { description: result.error.message })
                return
            }
            // Clear auth-related queries
            await queryClient.invalidateQueries({ queryKey: ['auth'] })
            await queryClient.removeQueries({ queryKey: ['auth'] })
            void navigate({ to: '/login' as never })
        },
    })

    const hasPermission = (permission: string) => {
        const permissions = profile?.admin_role
            ? ROLE_PERMISSIONS[profile.admin_role as NonNullable<AdminRole>] || new Set<string>()
            : new Set<string>()

        if (permissions.has('admin.all')) return true
        return permissions.has(permission)
    }

    // Check if user can access a discipline based on subscription tier
    const canAccessDiscipline = (disciplineRequiredTier: SubscriptionTier) => {
        // Super admins can access everything regardless of subscription
        if (profile?.admin_role === 'super_admin') return true
        
        return hasAccessToDiscipline(userTier, disciplineRequiredTier)
    }

    return {
        user: session?.user ?? null,
        profile,
        subscription,
        userTier,
        session,
        isAuthenticated: !!session?.user,
        isLoading: false,
        error: null,
        permissions: profile?.admin_role
            ? ROLE_PERMISSIONS[profile.admin_role as NonNullable<AdminRole>] || new Set<string>()
            : new Set<string>(),
        login: loginMutation.mutateAsync,
        logout: logoutMutation.mutateAsync,
        isLoginLoading: loginMutation.isPending,
        isLogoutLoading: logoutMutation.isPending,
        hasPermission,
        canAccessDiscipline,
    }
}

// Export types and constants
export { ROLE_PERMISSIONS }
export type { AdminRole } 