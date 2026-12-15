import { createCheckoutSession, getOrCreateCustomer, getStripe } from '@/src/lib/stripe'
import { readRequiredStripePriceId, STRIPE_PRICE_ENV } from '@/src/lib/stripe-price-config'
import { validateMobileAppAuth } from '@/src/lib/mobile-auth'
import { createAdminClient } from '@/src/lib/supabase'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { recordStripeCustomer } from '@/src/server/stripe-customer'
import { resolveMobileBillingUrl } from './billing-urls'
import type Stripe from 'stripe'
import { z } from 'zod'

const RECOVERY_STATUSES = ['past_due', 'unpaid', 'paused']

// Request validation schema
const CreateCheckoutSchema = z.object({
    tier: z.enum(['none', 'tier1', 'tier2', 'tier3']),
    successUrl: z.string().url().optional(),
    cancelUrl: z.string().url().optional(),
    upgradeFromTier: z.enum(['none', 'tier1', 'tier2', 'tier3']).optional(),
    stripeSubscriptionId: z.string().optional(),
})

/**
 * Mobile-specific subscription checkout API endpoint
 * This endpoint bypasses CSRF protection since mobile apps use Bearer token auth
 * and are not subject to CSRF attacks like web browsers
 */
export async function POST({ request }: { request: Request }) {
    console.log('📱 [Mobile Subscription API] Incoming subscription checkout request');

    const authResult = await validateMobileAppAuth(request, 'Mobile Subscription API')
    if ('error' in authResult) {
        return authResult.error
    }

    const { user, supabase } = authResult

    // Get user profile for additional security verification
    const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('id, email, subscription_tier')
        .eq('id', user.id)
        .single()

    if (profileError || !profile) {
        console.error('❌ [Mobile Subscription API] Profile validation failed:', profileError);
        return json(
            { success: false, error: 'User profile not found' },
            { status: 401 }
        )
    }

    try {
        let requestBody: unknown
        try {
            requestBody = await request.json()
        } catch {
            return json({ success: false, error: 'Invalid JSON request body' }, { status: 400 })
        }
        if (requestBody === null || typeof requestBody !== 'object' || Array.isArray(requestBody)) {
            return json({ success: false, error: 'Request body must be a JSON object' }, { status: 400 })
        }
        const validatedData = CreateCheckoutSchema.parse(requestBody)
        const { tier, successUrl, cancelUrl, upgradeFromTier, stripeSubscriptionId } = validatedData

        // Fixed text only: the tiers are what the app sent in the body (README.md, "The app's own log lines").
        console.log('💳 [Mobile Subscription API] Processing checkout request')

        // Validate tier hierarchy for upgrades
        if (upgradeFromTier) {
            const tierLevels = { none: 0, tier1: 1, tier2: 2, tier3: 3 }
            const currentLevel = tierLevels[upgradeFromTier]
            const newLevel = tierLevels[tier]

            if (newLevel <= currentLevel) {
                return json(
                    {
                        success: false,
                        error: 'Invalid upgrade: Cannot downgrade or switch to same tier',
                        details: `Cannot upgrade from ${upgradeFromTier} to ${tier}`
                    },
                    { status: 400 }
                )
            }
        }

        const priceEnvName = tier === 'tier1' || tier === 'tier2' || tier === 'tier3'
            ? STRIPE_PRICE_ENV[tier]
            : null
        if (!priceEnvName) {
            return json(
                { success: false, error: 'Invalid subscription tier' },
                { status: 400 }
            )
        }

        const resolvedCheckoutSuccessUrl = resolveMobileBillingUrl(successUrl, (origin, parsedMobile) => {
            const isUpgrade = Boolean(upgradeFromTier) || parsedMobile?.searchParams.get('upgrade') === 'true'
            return `${origin}/subscription-success?tier=${encodeURIComponent(tier)}&session_id={CHECKOUT_SESSION_ID}${isUpgrade ? '&upgrade=true' : ''}`
        })
        const resolvedPortalSuccessUrl = resolveMobileBillingUrl(successUrl, (origin, parsedMobile) => {
            const isUpgrade = Boolean(upgradeFromTier) || parsedMobile?.searchParams.get('upgrade') === 'true'
            return `${origin}/subscription-success?tier=${encodeURIComponent(tier)}${isUpgrade ? '&upgrade=true' : ''}`
        })?.replace(/([?&])session_id=\{CHECKOUT_SESSION_ID\}(&?)/, (_, lead: string, trail: string) => (trail ? lead : ''))
        const resolvedCancelUrl = resolveMobileBillingUrl(cancelUrl, (origin) => `${origin}/subscription-cancel`)
        if (!resolvedCheckoutSuccessUrl || !resolvedPortalSuccessUrl || !resolvedCancelUrl) {
            return json({ success: false, error: 'Invalid redirect URL' }, { status: 400 })
        }

        const { data: existingSubscriptions, error: subError } = await createAdminClient()
            .from('subscriptions').select('stripe_subscription_id, stripe_customer_id, tier, status')
            .eq('user_id', user.id).eq('platform', 'stripe').in('status', ['active', 'trialing', ...RECOVERY_STATUSES])
        if (subError) throw subError

        const existingSub = (existingSubscriptions ?? []).find(
            (row) => stripeSubscriptionId ? row.stripe_subscription_id === stripeSubscriptionId : !!row.stripe_subscription_id,
        )
        if (stripeSubscriptionId && !existingSub) {
            return json({ success: false, error: 'Subscription does not belong to authenticated user' }, { status: 403 })
        }

        if (existingSubscriptions?.length && !existingSub) throw new Error('Missing Stripe subscription ID')

        if (existingSub?.stripe_subscription_id) {
            const recovery = RECOVERY_STATUSES.includes(existingSub.status)
            if (!recovery && existingSub.tier === tier) {
                return json({ success: false, error: 'Already subscribed to this tier' }, { status: 400 })
            }
            const stripeSub = await getStripe().subscriptions.retrieve(existingSub.stripe_subscription_id)
            const stripeCustomerId = typeof stripeSub.customer === 'string' ? stripeSub.customer : stripeSub.customer?.id
            if (!stripeCustomerId) throw new Error('Active Stripe subscription missing customer')
            if (
                (existingSub.stripe_customer_id && existingSub.stripe_customer_id !== stripeCustomerId) ||
                (stripeSub.metadata?.userId && stripeSub.metadata.userId !== user.id)
            ) {
                return json({ success: false, error: 'Subscription does not belong to authenticated user' }, { status: 403 })
            }

            if (recovery || RECOVERY_STATUSES.includes(stripeSub.status)) {
                const portal = await getStripe().billingPortal.sessions.create({
                    customer: stripeCustomerId, return_url: resolvedCancelUrl,
                })
                return json({ success: true, data: { sessionId: portal.id, url: portal.url, tier, mode: 'portal_update' } })
            }

            const priceId = readRequiredStripePriceId(priceEnvName)
            const singleItem = stripeSub.items?.data?.length === 1 ? stripeSub.items.data[0] : undefined
            const afterCompletion: Stripe.BillingPortal.SessionCreateParams.FlowData.AfterCompletion = {
                type: 'redirect', redirect: { return_url: resolvedPortalSuccessUrl },
            }
            const flowData: Stripe.BillingPortal.SessionCreateParams.FlowData = singleItem?.id
                ? {
                    type: 'subscription_update_confirm',
                    subscription_update_confirm: {
                        subscription: existingSub.stripe_subscription_id,
                        items: [{ id: singleItem.id, price: priceId, quantity: singleItem.quantity ?? 1 }],
                    },
                    after_completion: afterCompletion,
                }
                : {
                    type: 'subscription_update',
                    subscription_update: { subscription: existingSub.stripe_subscription_id },
                    after_completion: afterCompletion,
                }

            const portalSession = await getStripe().billingPortal.sessions.create({
                customer: stripeCustomerId, return_url: resolvedCancelUrl, flow_data: flowData,
            })
            console.log('✅ [Mobile Subscription API] Billing portal upgrade session created')
            return json({ success: true, data: { sessionId: portalSession.id, url: portalSession.url, tier, mode: 'portal_update' } })
        }

        const priceId = readRequiredStripePriceId(priceEnvName)
        // Get or create Stripe customer
        const customer = await getOrCreateCustomer(user.email!, user.id)

        console.log('👤 [Mobile Subscription API] Stripe customer ready')

        await recordStripeCustomer(customer.id, user.id)

        // Create Stripe checkout session
        const session = await createCheckoutSession({
            customerId: customer.id,
            priceId,
            userId: user.id,
            tier: tier,
            successUrl: resolvedCheckoutSuccessUrl,
            cancelUrl: resolvedCancelUrl,
        })

        // Fixed text only: never the session's id or URL (it opens that member's checkout), nor the tier sent.
        console.log('✅ [Mobile Subscription API] Stripe checkout session created');

        const response = {
            success: true,
            data: {
                sessionId: session.id,
                url: session.url!,
                tier,
                price: (session.amount_total || 0) / 100, // Convert from cents
                currency: session.currency || 'usd',
                expiresAt: new Date(session.expires_at * 1000).toISOString()
            }
        }

        console.log('✅ [Mobile Subscription API] Successfully created checkout session');

        return json(response)

    } catch (error) {
        console.error('[Mobile Subscription API] Error creating checkout session:', error)

        // Handle validation errors
        if (error instanceof z.ZodError) {
            return json(
                {
                    success: false,
                    error: 'Invalid request data',
                    // The schema's own field names, never zod's message text (docs/visitor-errors.md).
                    details: `Invalid fields: ${[...new Set(error.issues.map(e => e.path.join('.')))].join(', ')}`
                },
                { status: 400 }
            )
        }

        // Handle Stripe errors
        if (error instanceof Error && error.message.includes('stripe')) {
            return json(
                {
                    success: false,
                    error: 'Payment processing error',
                    details: 'Unable to create checkout session. Please try again.'
                },
                { status: 500 }
            )
        }

        return json(
            {
                success: false,
                error: 'Failed to create checkout session',
                details: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
