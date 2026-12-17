import { test, expect, waitForHydration } from '../test'
import { uniqueEmail, uniqueSuffix } from '../helpers/unique'
import { createServiceRoleClient } from '../helpers/supabase-admin'
import { deleteAuthUser } from '../helpers/api'

/**
 * Unauthenticated auth flows - clear storageState so setup admin session is not reused.
 */
test.use({ storageState: { cookies: [], origins: [] } })

test.describe('Auth - login', () => {
  test('rejects invalid credentials with inline error', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel(/email address/i).fill(`invalid-${uniqueSuffix()}@example.com`)
    await page.getByLabel(/^password$/i).fill('WrongPass1!')
    await page.getByRole('button', { name: /^sign in$/i }).click()

    await expect(
      page.getByText(/invalid email or password/i)
    ).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL(/\/login/)
  })

  test('rejects non-admin user after successful password auth', async ({ page }) => {
    const email = uniqueEmail('nonadmin')
    const password = `E2eTemp1!${uniqueSuffix().slice(0, 6)}`
    const supabase = createServiceRoleClient()

    const { data: created, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'E2E Non Admin' },
    })
    expect(error).toBeNull()
    const userId = created.user!.id

    try {
      // Ensure no admin_role on profile
      await supabase
        .from('profiles')
        .upsert({ id: userId, email, full_name: 'E2E Non Admin', admin_role: null })

      await page.goto('/login')
      await page.getByLabel(/email address/i).fill(email)
      await page.getByLabel(/^password$/i).fill(password)
      await page.getByRole('button', { name: /^sign in$/i }).click()

      await expect(
        page.getByText(/does not have admin privileges/i)
      ).toBeVisible({ timeout: 15_000 })
      await expect(page).toHaveURL(/\/login/)
    } finally {
      await deleteAuthUser(userId)
    }
  })
})

test.describe('Auth - sign-up', () => {
  test('submits sign-up form and shows confirmation messaging', async ({ page }) => {
    const email = uniqueEmail('signup')
    const password = `E2eSign1!${uniqueSuffix().slice(0, 6)}`
    let createdUserId: string | undefined

    try {
      await page.goto('/sign-up')
      await page.getByLabel(/full name/i).fill(`E2E Signup ${uniqueSuffix()}`)
      await page.getByLabel(/email address/i).fill(email)
      await page.getByLabel(/^password$/i).fill(password)
      await page.getByLabel(/confirm password/i).fill(password)
      await page.getByRole('button', { name: /create account/i }).click()

      // Track the auth user as soon as it exists server-side, before UI asserts,
      // so finally can clean up even if the confirmation-message assertion fails.
      const supabase = createServiceRoleClient()
      const deadline = Date.now() + 20_000
      while (!createdUserId && Date.now() < deadline) {
        const { data } = await supabase.auth.admin.listUsers({ perPage: 1000 })
        const found = data.users.find((u) => u.email === email)
        if (found) {
          createdUserId = found.id
          break
        }
        await page.waitForTimeout(500)
      }
      expect(createdUserId, `Supabase user for ${email} was not created`).toBeTruthy()

      await expect(
        page.getByText(/check your email|account created|confirm/i).first()
      ).toBeVisible({ timeout: 20_000 })
    } finally {
      if (createdUserId) {
        await deleteAuthUser(createdUserId)
      }
    }
  })
})

test.describe('Auth - forgot / reset password', () => {
  test('forgot-password shows success state without revealing account existence', async ({
    page,
  }) => {
    await page.goto('/forgot-password')
    await page.getByLabel(/admin email address/i).fill(uniqueEmail('forgot'))
    await page.getByRole('button', { name: /send reset email/i }).click()

    await expect(
      page.getByRole('heading', { name: /check your email/i })
    ).toBeVisible({ timeout: 15_000 })
  })

  test('reset-password without recovery tokens shows invalid link state', async ({ page }) => {
    await page.goto('/reset-password')
    await expect(page.getByText(/invalid reset link/i)).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('Auth - confirm branches', () => {
  test('missing params shows invalid verification link error', async ({ page }) => {
    await page.goto('/auth/confirm')
    await expect(
      page.getByText(/invalid verification link/i)
    ).toBeVisible({ timeout: 15_000 })
  })

  test('PKCE code branch surfaces exchange error for invalid code', async ({ page }) => {
    await page.goto('/auth/confirm?code=not-a-real-pkce-code')
    await expect(
      page.getByRole('heading', { name: /verification failed/i })
    ).toBeVisible({ timeout: 15_000 })
  })

  test('OTP token_hash+type branch surfaces verify error for invalid hash', async ({
    page,
  }) => {
    await page.goto('/auth/confirm?token_hash=invalid-hash&type=email')
    await expect(
      page.getByRole('heading', { name: /verification failed/i })
    ).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('Auth - session timeout', () => {
  test('expired last_login_at redirects to login?error=session_expired', async ({
    browser,
  }) => {
    // Dedicated throwaway admin - never mutate the shared E2E_ADMIN account.
    const email = uniqueEmail('session')
    const password = `E2eSess1!${uniqueSuffix().slice(0, 6)}`
    const supabase = createServiceRoleClient()

    const { data: created, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'E2E Session Timeout' },
    })
    expect(error).toBeNull()
    const userId = created.user!.id

    // Create context/page inside try so createUser cleanup always runs if either fails.
    let context: Awaited<ReturnType<typeof browser.newContext>> | undefined
    try {
      context = await browser.newContext()
      const page = await context.newPage()

      await supabase.from('profiles').upsert({
        id: userId,
        email,
        full_name: 'E2E Session Timeout',
        admin_role: 'super_admin',
        last_login_at: new Date().toISOString(),
      })

      // A page of a context made here does not pass through the shared fixture's goto.
      await page.goto('/login')
      await waitForHydration(page)
      await page.getByLabel(/email address/i).fill(email)
      await page.getByLabel(/^password$/i).fill(password)
      await page.getByRole('button', { name: /^sign in$/i }).click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 })

      // Login updates last_login_at - force stale after the session cookie exists
      const stale = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
      const { error: staleError } = await supabase
        .from('profiles')
        .update({ last_login_at: stale })
        .eq('id', userId)
      expect(staleError).toBeNull()

      // The app redirects as soon as it runs; waiting for `load` would fail as an interrupted navigation.
      await page.goto('/dashboard', { waitUntil: 'commit' })
      await expect(page).toHaveURL(/\/login\?error=session_expired/, { timeout: 20_000 })
    } finally {
      const failures: string[] = []
      if (context) {
        try {
          await context.close()
        } catch (err) {
          failures.push(
            `context.close: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
      try {
        await deleteAuthUser(userId)
      } catch (err) {
        failures.push(
          `deleteAuthUser: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (failures.length) {
        // eslint-disable-next-line no-unsafe-finally -- teardown failures must surface
        throw new Error(
          `Session timeout teardown failed: ${failures.join('; ')}`
        )
      }
    }
  })
})

test.describe('Auth - role-based access denial', () => {
  test('support_admin is redirected away from super_admin-only /analytics', async ({
    browser,
  }) => {
    const email = uniqueEmail('support')
    const password = `E2eSupp1!${uniqueSuffix().slice(0, 6)}`
    const supabase = createServiceRoleClient()

    const { data: created, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'E2E Support Admin' },
    })
    expect(error).toBeNull()
    const userId = created.user!.id

    try {
      await supabase.from('profiles').upsert({
        id: userId,
        email,
        full_name: 'E2E Support Admin',
        admin_role: 'support_admin',
        last_login_at: new Date().toISOString(),
      })

      const context = await browser.newContext()
      const page = await context.newPage()

      await page.goto('/login')
      await waitForHydration(page)
      await page.getByLabel(/email address/i).fill(email)
      await page.getByLabel(/^password$/i).fill(password)
      await page.getByRole('button', { name: /^sign in$/i }).click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 })
      await expect(page.getByRole('heading', { name: 'Dashboard Overview', exact: true })).toBeVisible()

      // The app redirects as soon as it runs; waiting for `load` would fail as an interrupted navigation.
      await page.goto('/analytics', { waitUntil: 'commit' })
      await expect(page).toHaveURL(/\/dashboard\?error=insufficient_permissions/, {
        timeout: 15_000,
      })

      await context.close()
    } finally {
      await deleteAuthUser(userId)
    }
  })
})
