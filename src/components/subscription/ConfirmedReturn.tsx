import { Badge } from '@/src/components/ui/badge';
import { TIER_DISPLAY_INFO } from '@/src/lib/shared/constants/subscriptionTiers';

type ConfirmedTier = 'tier1' | 'tier2' | 'tier3';

/** Shown only for a Checkout return, which carries both a tier and a session ID (docs/subscription-success-handoff.md). */
export function ConfirmedReturn({ tier }: { tier: ConfirmedTier }) {
    const displayInfo = TIER_DISPLAY_INFO[tier];

    return (
        <>
            {/* Success Icon */}
            <div className="w-20 h-20 mx-auto mb-6 bg-success-500/15 rounded-full flex items-center justify-center">
                <svg
                    className="w-10 h-10 text-success-700 dark:text-success-400"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                >
                    <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M5 13l4 4L19 7"
                    />
                </svg>
            </div>

            {/* Success Message */}
            <h1 className="text-3xl font-bold text-card-foreground mb-4">
                Subscription Activated!
            </h1>

            <p className="text-muted-foreground mb-6">
                Welcome to Evolution Combatives! Your subscription has been successfully activated.
            </p>

            {/* Subscription Details */}
            <div className="bg-muted text-foreground rounded-lg p-4 mb-6">
                <Badge className="mb-2" variant="secondary">
                    {displayInfo.name} Tier
                </Badge>
                <p className="text-sm">
                    {displayInfo.description}
                </p>
            </div>

            {/* What's Next */}
            <div className="text-left mb-6">
                <h2 className="font-semibold text-card-foreground mb-3">What&apos;s next?</h2>
                <ul className="space-y-2 text-sm text-muted-foreground">
                    {[
                        'Access to premium training content',
                        'Progress tracking and analytics',
                        ...(tier === 'tier2' || tier === 'tier3' ? ['Instructor Q&A access'] : []),
                    ].map(benefit => (
                        <li key={benefit} className="flex items-center">
                            <svg className="w-4 h-4 shrink-0 text-success-700 dark:text-success-400 mr-2" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                            </svg>
                            {benefit}
                        </li>
                    ))}
                </ul>
            </div>
        </>
    );
}
