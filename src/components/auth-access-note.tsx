/**
 * The subtitle of a sign-in page's form plus what it says about admin access (docs/signup-eligibility.md). It lives
 * here, not in the route, so the route's function does not grow. The wording follows what the code does: sign-up is
 * open and gives no admin role (handle_new_user() inserts admin_role NULL), sign-in refuses an account without one, and
 * only a super admin can set it (protect_profile_admin_role, the Admin Role field on a user's page).
 */
export const SIGN_UP_ACCESS_NOTE =
    'Anyone can create an account, but a new account has no admin access. A super admin must give it an admin role before you can sign in to this dashboard.'
export const LOGIN_ACCESS_NOTE = 'A new account has no admin access until a super admin gives it an admin role.'

export function AuthSubtitle({ subtitle, note }: { subtitle: string; note: string }) {
    return (
        <>
            <p className="text-muted-foreground text-sm">{subtitle}</p>
            <p className="text-muted-foreground text-sm mt-2">{note}</p>
        </>
    )
}
