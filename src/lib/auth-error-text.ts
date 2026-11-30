/**
 * What a person reads when Supabase Auth refuses a sign-up, a sign-in or a password change: fixed text for each
 * error code we can name, never Supabase's own message (docs/visitor-errors.md). Supabase's "Auth error codes"
 * page (https://supabase.com/docs/guides/auth/debugging/error-codes, read 2026-11-30) says to "always use
 * `error.code` and `error.name` to identify errors, not string matching on error messages"; the codes are those
 * of the installed @supabase/auth-js 2.112.2 (dist/module/lib/error-codes.d.ts).
 */

const TEXT: Readonly<Record<string, string>> = {
    // "User with this information (email address, phone number) cannot be created again as it already exists."
    user_already_exists: 'An account with this email already exists. Please sign in instead.',
    // "Email address already exists in the system."
    email_exists: 'An account with this email already exists. Please sign in instead.',
    // "User is signing up or changing their password without meeting the password strength criteria."
    weak_password: 'Password is too weak. Please choose a stronger password.',
    // "Example and test domains are currently not supported. Use a different email address."
    email_address_invalid: 'This email address cannot be used. Please use a different email address.',
    // "Too many emails have been sent to this email address."
    over_email_send_rate_limit: 'Too many emails have been sent to this address. Please wait a few minutes and try again.',
    // "Too many requests have been sent by this client (IP address)."
    over_request_rate_limit: 'Too many attempts. Please wait a few minutes and try again.',
    // "Sign ups (new account creation) are disabled on the server." / "Signups are disabled for email and password."
    signup_disabled: 'Account registration is currently disabled. Please contact support.',
    email_provider_disabled: 'Account registration is currently disabled. Please contact support.',
    // "Login credentials or grant type not recognized."
    invalid_credentials: 'Invalid email or password. Please check your credentials and try again.',
    // "Signing in is not allowed for this user as the email address is not confirmed."
    email_not_confirmed: 'Please check your email and click the confirmation link before signing in.',
    // "A user that is updating their password must use a different password than the one currently used."
    same_password: 'New password must be different from your current password.',
}

/** The fixed text for a Supabase Auth error's code, or `fallback` for any other error or value. */
export function authErrorText(error: unknown, fallback: string): string {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    return typeof code === 'string' && Object.hasOwn(TEXT, code) ? TEXT[code] : fallback
}
