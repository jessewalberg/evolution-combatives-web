/**
 * Canonical monthly plan value in integer cents, matching
 * evolution-combatives-mobile/src/constants/subscriptionTiers.ts.
 */
export const SUBSCRIPTION_MONTHLY_CENTS = {
    none: 0,
    free: 0,
    tier1: 1999,
    tier2: 2999,
    tier3: 3999,
    beginner: 1999,
    intermediate: 2999,
    advanced: 3999,
} as const satisfies Record<string, number>

export type PricedSubscriptionTier = keyof typeof SUBSCRIPTION_MONTHLY_CENTS

export function tierMonthlyCents(tier: string | null | undefined): number {
    if (!tier || !Object.hasOwn(SUBSCRIPTION_MONTHLY_CENTS, tier)) return 0
    return SUBSCRIPTION_MONTHLY_CENTS[tier as PricedSubscriptionTier]
}
