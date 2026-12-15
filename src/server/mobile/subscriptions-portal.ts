import { getStripe } from '@/src/lib/stripe'
import { validateMobileAppAuth } from '@/src/lib/mobile-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { resolveMobileBillingUrl } from './billing-urls'
import { z } from 'zod'

const CreatePortalSchema = z.object({ returnUrl: z.string().url().optional() })

async function findStripeCustomerId(userId: string): Promise<string | null> {
    const adminSupabase = createAdminClient()
    const { data: subRow, error: subError } = await adminSupabase
        .from('subscriptions').select('stripe_customer_id').eq('user_id', userId)
        .eq('platform', 'stripe').not('stripe_customer_id', 'is', null)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle()
    if (subError) throw subError
    if (subRow?.stripe_customer_id) return subRow.stripe_customer_id

    const { data: customerRow, error: customerError } = await adminSupabase
        .from('stripe_customers').select('stripe_customer_id').eq('user_id', userId).limit(1).maybeSingle()
    if (customerError) throw customerError
    return customerRow?.stripe_customer_id ?? null
}

export async function POST({ request }: { request: Request }) {
    console.log('📱 [Mobile Billing Portal API] Incoming billing portal request')
    const authResult = await validateMobileAppAuth(request, 'Mobile Billing Portal API')
    if ('error' in authResult) return authResult.error

    try {
        const rawText = await request.text()
        const { returnUrl } = CreatePortalSchema.parse(rawText.trim() ? JSON.parse(rawText) : {})
        const resolvedReturnUrl = resolveMobileBillingUrl(returnUrl, (origin, parsedMobile) =>
            parsedMobile?.pathname.includes('success') ? `${origin}/subscription-success` : `${origin}/subscription-cancel`,
        )
        if (!resolvedReturnUrl) return json({ success: false, error: 'Invalid return URL' }, { status: 400 })

        const customerId = await findStripeCustomerId(authResult.user.id)
        if (!customerId) return json({ success: false, error: 'No billing account found for this user' }, { status: 404 })

        const portalSession = await getStripe().billingPortal.sessions.create({
            customer: customerId,
            return_url: resolvedReturnUrl,
        })
        console.log('✅ [Mobile Billing Portal API] Billing portal session created')
        return json({ success: true, data: { url: portalSession.url } })
    } catch (error) {
        console.error('[Mobile Billing Portal API] Error creating billing portal session:', error)
        if (error instanceof SyntaxError) return json({ success: false, error: 'Invalid JSON request body' }, { status: 400 })
        if (error instanceof z.ZodError) {
            return json(
                { success: false, error: 'Invalid request data', details: `Invalid fields: ${[...new Set(error.issues.map(e => e.path.join('.')))].join(', ')}` },
                { status: 400 },
            )
        }
        return json({ success: false, error: 'Failed to create billing portal session', details: shownText(error, 'Unknown error') }, { status: 500 })
    }
}
