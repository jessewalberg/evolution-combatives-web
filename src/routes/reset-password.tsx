/**
 * Evolution Combatives - Reset Password Page
 * Password reset completion interface for admin dashboard
 *
 * @description Secure password reset completion flow for admin users
 * @author Evolution Combatives
 */

import { useState, useEffect, useRef } from 'react'
import { createFileRoute, useLocation, useNavigate } from '@tanstack/react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { resetPasswordSchema, type ResetPasswordFormData } from '@/src/lib/form-schemas/reset-password'
import { createClientComponentClient } from '@/src/lib/supabase-browser'
import { Input } from '@/src/components/ui/input'
import { CopyrightYear } from '@/src/components/ui/copyright-year'
import { Button } from '@/src/components/ui/button'
import { ThemeToggle } from '@/src/providers/ThemeProvider'
import { authErrorText } from '@/src/lib/auth-error-text'

// Icons
import { Shield, Eye, EyeOff, CheckCircle, AlertTriangle, ArrowLeft } from 'lucide-react'

function ResetPasswordPage() {
    const navigate = useNavigate()
    const cleanedEntry = useRef(false)
    const recoveryLocation = useLocation({ select: location => location.href })

    const [isLoading, setIsLoading] = useState(false)
    const [isSuccess, setIsSuccess] = useState(false)
    const [showPassword, setShowPassword] = useState(false)
    const [showConfirmPassword, setShowConfirmPassword] = useState(false)
    const [isValidToken, setIsValidToken] = useState<boolean | null>(null)

    const supabase = createClientComponentClient()

    // Form setup with validation
    const {
        register,
        handleSubmit,
        formState: { errors },
        setError,
        watch
    } = useForm<ResetPasswordFormData>({
        resolver: zodResolver(resetPasswordSchema),
        defaultValues: {
            password: '',
            confirmPassword: ''
        }
    })

    const password = watch('password')

    // Validate reset token across PKCE (?code=), OTP (?token_hash=&type=recovery),
    // implicit hash/query (#access_token=&refresh_token=&type=recovery), and PASSWORD_RECOVERY events.
    useEffect(() => {
        let active = true
        const finish = (valid: boolean) => {
            if (!active) return
            if (window.location.search || window.location.hash) {
                cleanedEntry.current = true
                window.history.replaceState(window.history.state, document.title, window.location.pathname)
            }
            setIsValidToken(valid)
        }

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            if (event === 'PASSWORD_RECOVERY' && session) finish(true)
        })

        const validateToken = async () => {
            try {
                const url = new URL(recoveryLocation, window.location.origin)
                const search = Object.fromEntries(url.searchParams)
                const hash = new URLSearchParams(url.hash.slice(1))
                if (search.error || hash.get('error')) return finish(false)

                const type = search.type || hash.get('type') || undefined
                const accessToken = search.access_token || hash.get('access_token') || undefined
                const refreshToken = search.refresh_token || hash.get('refresh_token') || undefined

                if (search.token_hash && type === 'recovery') {
                    const { data, error } = await supabase.auth.verifyOtp({ token_hash: search.token_hash, type: 'recovery' })
                    return finish(!error && Boolean(data.session))
                }
                if (type === 'recovery' && accessToken && refreshToken) {
                    const { data, error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
                    return finish(!error && Boolean(data.session))
                }

                const { data: existing, error: existingErr } = await supabase.auth.getSession()
                if (!existingErr && existing.session) return finish(true)

                if (search.code) {
                    const { data, error } = await supabase.auth.exchangeCodeForSession(search.code)
                    return finish(!error && Boolean(data.session))
                }
                finish(false)
            } catch {
                finish(false)
            }
        }

        // Replacing the URL notifies the router. Keep the verdict for that entry.
        if (cleanedEntry.current && recoveryLocation === window.location.pathname) cleanedEntry.current = false
        else void validateToken()
        return () => {
            active = false
            subscription.unsubscribe()
        }
    }, [supabase, recoveryLocation])

    // Password reset submission handler
    const onSubmit = async (data: ResetPasswordFormData) => {
        try {
            setIsLoading(true)

            // Update password
            const { error } = await supabase.auth.updateUser({
                password: data.password
            })

            if (error) {
                if (error.message.includes('same')) {
                    setError('password', {
                        message: 'New password must be different from your current password'
                    })
                } else if (error.message.includes('weak')) {
                    setError('password', {
                        message: 'Password is too weak. Please choose a stronger password'
                    })
                } else {
                    // Fixed text per Supabase Auth error code, never its message (src/lib/auth-error-text.ts).
                    setError('root', {
                        message: authErrorText(error, 'Unable to update password. Please try again.')
                    })
                }
                return
            }

            // Verify the user still has admin privileges
            const { data: session } = await supabase.auth.getSession()
            if (session.session) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stale shared Database type reports `never` rows here
                const { data: profile } = await (supabase.from('profiles') as any)
                    .select('admin_role, full_name')
                    .eq('id', session.session.user.id)
                    .single()

                if (!profile || !profile.admin_role) {
                    await supabase.auth.signOut()
                    navigate({ to: '/login', search: { error: 'access_denied' } } as never)
                    return
                }

                // Update last login timestamp
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stale shared Database type reports `never` rows here
                await (supabase.from('profiles') as any)
                    .update({ last_login_at: new Date().toISOString() })
                    .eq('id', session.session.user.id)
            }

            setIsSuccess(true)

        } catch (error) {
            // Log error for debugging in development only
            if (process.env.NODE_ENV === 'development') {
                console.error('Password reset error:', error)
            }
            setError('root', {
                message: 'An unexpected error occurred. Please try again.'
            })
        } finally {
            setIsLoading(false)
        }
    }

    // Loading state while validating token. Its own key makes the state that follows mount as new elements: reused,
    // this spinner's box would grow into the next state's full-page background and count as a layout shift.
    if (isValidToken === null) {
        return (
            <main id="main-content" key="validating" className="min-h-screen bg-background flex items-center justify-center">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                    <p className="text-muted-foreground">Validating reset link...</p>
                </div>
            </main>
        )
    }

    // Invalid token state
    if (isValidToken === false) {
        return (
            <main id="main-content" className="min-h-screen bg-background flex flex-col justify-center py-12 sm:px-6 lg:px-8 relative">
                <div className="absolute inset-0 bg-background">
                    <div className="absolute inset-0 bg-gradient-to-br from-muted/50 via-background to-muted/30" />
                </div>

                {/* Theme toggle */}
                <div className="absolute top-4 right-4 z-10">
                    <ThemeToggle />
                </div>

                <div className="relative sm:mx-auto sm:w-full sm:max-w-md">
                    <div className="bg-card border border-border py-8 px-4 shadow-xl rounded-lg sm:px-10">
                        <div className="text-center">
                            <div className="mx-auto h-16 w-16 bg-red-500/20 rounded-full flex items-center justify-center mb-6">
                                <AlertTriangle className="h-8 w-8 text-red-600 dark:text-red-400" />
                            </div>

                            <h1 className="text-2xl font-semibold text-card-foreground mb-4">
                                Invalid Reset Link
                            </h1>

                            <p className="text-muted-foreground mb-6">
                                This password reset link is invalid or has expired. Please request a new one.
                            </p>

                            <div className="space-y-4">
                                <Button
                                    variant="primary"
                                    size="lg"
                                    className="w-full"
                                    onClick={() => navigate({ to: '/forgot-password' as never })}
                                >
                                    Request New Reset Link
                                </Button>

                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="w-full"
                                    onClick={() => navigate({ to: '/login' as never })}
                                    leftIcon={<ArrowLeft className="h-5 w-5" />}
                                >
                                    Back to Login
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            </main>
        )
    }

    // Success state
    if (isSuccess) {
        return (
            <main id="main-content" className="min-h-screen bg-background flex flex-col justify-center py-12 sm:px-6 lg:px-8">
                <div className="absolute inset-0 bg-background">
                    <div className="absolute inset-0 bg-gradient-to-br from-muted/50 via-background to-muted/30" />
                </div>

                <div className="relative sm:mx-auto sm:w-full sm:max-w-md">
                    <div className="bg-card border border-border py-8 px-4 shadow-xl rounded-lg sm:px-10">
                        <div className="text-center">
                            <div className="mx-auto h-16 w-16 bg-success-500/20 rounded-full flex items-center justify-center mb-6">
                                <CheckCircle className="h-8 w-8 text-success-500" />
                            </div>

                            <h1 className="text-2xl font-semibold text-card-foreground mb-4">
                                Password Reset Successful
                            </h1>

                            <p className="text-muted-foreground mb-8">
                                Your password has been successfully updated. You can now sign in with your new password.
                            </p>

                            <Button
                                variant="primary"
                                size="lg"
                                className="w-full"
                                onClick={() => navigate({ to: '/login' as never })}
                                leftIcon={<Shield className="h-5 w-5" />}
                            >
                                Continue to Login
                            </Button>
                        </div>
                    </div>
                </div>
            </main>
        )
    }

    // Password strength indicator
    const getPasswordStrength = (password: string) => {
        let strength = 0
        if (password.length >= 8) strength++
        if (/[A-Z]/.test(password)) strength++
        if (/[a-z]/.test(password)) strength++
        if (/[0-9]/.test(password)) strength++
        if (/[^A-Za-z0-9]/.test(password)) strength++
        return strength
    }

    const passwordStrength = getPasswordStrength(password)
    const strengthLabels = ['Very Weak', 'Weak', 'Fair', 'Good', 'Strong']
    const strengthColors = ['bg-error-500', 'bg-warning-500', 'bg-warning-400', 'bg-primary-500', 'bg-success-500']

    return (
        <main id="main-content" className="min-h-screen bg-background flex flex-col justify-center py-12 sm:px-6 lg:px-8">
            {/* Background pattern */}
            <div className="absolute inset-0 bg-background">
                <div className="absolute inset-0 bg-gradient-to-br from-muted/50 via-background to-muted/30" />
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_40%,rgba(59,130,246,0.1),transparent_70%)]" />
            </div>

            <div className="relative sm:mx-auto sm:w-full sm:max-w-md">
                {/* Logo and branding */}
                <div className="text-center mb-8">
                    <div className="mx-auto h-16 w-16 bg-primary-600 rounded-full flex items-center justify-center mb-4">
                        <Shield className="h-8 w-8 text-white" />
                    </div>
                    <h1 className="text-3xl font-bold text-foreground mb-2">
                        Evolution Combatives
                    </h1>
                    <p className="text-foreground text-lg">
                        Admin Dashboard
                    </p>
                </div>

                {/* Reset form */}
                <div className="bg-card border border-border py-8 px-4 shadow-xl rounded-lg sm:px-10">
                    <form className="space-y-6" onSubmit={handleSubmit(onSubmit)}>
                        {/* Form title */}
                        <div className="text-center">
                            <h2 className="text-2xl font-semibold text-card-foreground mb-2">
                                Set New Password
                            </h2>
                            <p className="text-muted-foreground text-sm">
                                Choose a strong password for your admin account
                            </p>
                        </div>

                        {/* Error message */}
                        {errors.root && (
                            <div className="bg-error-500/10 border border-error-500/20 rounded-md p-4">
                                <div className="flex items-center">
                                    <AlertTriangle className="h-5 w-5 text-error-500 mr-3" />
                                    <p className="text-error-700 dark:text-error-400 text-sm">
                                        {errors.root.message}
                                    </p>
                                </div>
                            </div>
                        )}

                        {/* Password field */}
                        <div className="space-y-2">
                            <Input
                                {...register('password')}
                                type={showPassword ? 'text' : 'password'}
                                label="New Password"
                                placeholder="Enter your new password"
                                autoComplete="new-password"
                                required
                                disabled={isLoading}
                                error={errors.password?.message}
                                rightIcon={
                                    <button
                                        type="button"
                                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="inline-flex h-8 w-8 -mr-1.5 items-center justify-center rounded bg-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200 transition-colors"
                                        disabled={isLoading}
                                    >
                                        {showPassword ? (
                                            <EyeOff className="h-5 w-5" />
                                        ) : (
                                            <Eye className="h-5 w-5" />
                                        )}
                                    </button>
                                }
                                className="w-full"
                            />

                            {/* Password strength indicator */}
                            {password && (
                                <div className="space-y-2">
                                    <div className="flex justify-between text-xs">
                                        <span className="text-muted-foreground">Password Strength:</span>
                                        <span className={`${passwordStrength >= 4 ? 'text-success-800 dark:text-success-400' : passwordStrength >= 3 ? 'text-primary-700 dark:text-primary-400' : passwordStrength >= 2 ? 'text-warning-800 dark:text-warning-400' : 'text-error-700 dark:text-error-400'}`}>
                                            {strengthLabels[passwordStrength - 1] || 'Very Weak'}
                                        </span>
                                    </div>
                                    <div className="flex space-x-1">
                                        {[1, 2, 3, 4, 5].map((level) => (
                                            <div
                                                key={level}
                                                className={`h-2 flex-1 rounded-full ${level <= passwordStrength
                                                    ? strengthColors[passwordStrength - 1] || 'bg-error-500'
                                                    : 'bg-neutral-700'
                                                    }`}
                                            />
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Confirm password field */}
                        <Input
                            {...register('confirmPassword')}
                            type={showConfirmPassword ? 'text' : 'password'}
                            label="Confirm New Password"
                            placeholder="Confirm your new password"
                            autoComplete="new-password"
                            required
                            disabled={isLoading}
                            error={errors.confirmPassword?.message}
                            rightIcon={
                                <button
                                    type="button"
                                    aria-label={showConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'}
                                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                    className="inline-flex h-8 w-8 -mr-1.5 items-center justify-center rounded bg-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200 transition-colors"
                                    disabled={isLoading}
                                >
                                    {showConfirmPassword ? (
                                        <EyeOff className="h-5 w-5" />
                                    ) : (
                                        <Eye className="h-5 w-5" />
                                    )}
                                </button>
                            }
                            className="w-full"
                        />

                        {/* Submit button */}
                        <Button
                            type="submit"
                            variant="primary"
                            size="lg"
                            loading={isLoading}
                            disabled={passwordStrength < 3}
                            className="w-full"
                            leftIcon={!isLoading ? <Shield className="h-5 w-5" /> : undefined}
                        >
                            {isLoading ? 'Updating Password...' : 'Update Password'}
                        </Button>

                        {/* Password requirements */}
                        <div className="text-xs text-muted-foreground space-y-1">
                            <p className="font-medium">Password must contain:</p>
                            <ul className="space-y-1 ml-4">
                                <li className="flex items-center">
                                    <div className={`w-2 h-2 rounded-full mr-2 ${password.length >= 8 ? 'bg-success-500' : 'bg-neutral-600'}`} />
                                    At least 8 characters
                                </li>
                                <li className="flex items-center">
                                    <div className={`w-2 h-2 rounded-full mr-2 ${/[A-Z]/.test(password) ? 'bg-success-500' : 'bg-neutral-600'}`} />
                                    One uppercase letter
                                </li>
                                <li className="flex items-center">
                                    <div className={`w-2 h-2 rounded-full mr-2 ${/[a-z]/.test(password) ? 'bg-success-500' : 'bg-neutral-600'}`} />
                                    One lowercase letter
                                </li>
                                <li className="flex items-center">
                                    <div className={`w-2 h-2 rounded-full mr-2 ${/[0-9]/.test(password) ? 'bg-success-500' : 'bg-neutral-600'}`} />
                                    One number
                                </li>
                                <li className="flex items-center">
                                    <div className={`w-2 h-2 rounded-full mr-2 ${/[^A-Za-z0-9]/.test(password) ? 'bg-success-500' : 'bg-neutral-600'}`} />
                                    One special character
                                </li>
                            </ul>
                        </div>

                        {/* Security notice */}
                        <div className="text-center pt-4 border-t border-border">
                            <p className="text-xs text-muted-foreground">
                                Your password will be securely encrypted and stored.
                            </p>
                        </div>
                    </form>
                </div>

                {/* Footer */}
                <div className="text-center mt-8">
                    <p className="text-xs text-foreground">
                        © <CopyrightYear /> Evolution Combatives. All rights reserved.
                    </p>
                </div>
            </div>
        </main>
    )
}

export const Route = createFileRoute('/reset-password')({
    component: ResetPasswordPage,
    validateSearch: (search: Record<string, unknown>) => search as {
        code?: string
        token_hash?: string
        access_token?: string
        refresh_token?: string
        type?: string
        error?: string
    },
})
