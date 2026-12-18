/**
 * Evolution Combatives - Subscription Success Page
 * Confirmation page shown after successful subscription
 *
 * @description Success page with redirect back to mobile app
 * @author Evolution Combatives
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Card } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { Badge } from '@/src/components/ui/badge';
import { TIER_DISPLAY_INFO } from '@/src/lib/shared/constants/subscriptionTiers';

type Handoff = 'waiting' | 'opening' | 'fallback' | 'away';

export const Route = createFileRoute('/subscription-success')({
    validateSearch: ({ tier, session_id }: Record<string, unknown>) => ({
        // `undefined` keeps absent values out of the address; `null` was written back as `?tier=null&session_id=null`.
        tier: tier === 'tier1' || tier === 'tier2' || tier === 'tier3' ? tier : undefined,
        session_id: typeof session_id === 'string' ? session_id.trim() || undefined : undefined,
    } as const),
    component: SubscriptionSuccessPage,
});

function SubscriptionSuccessPage() {
    const { tier, session_id: sessionId } = Route.useSearch();
    const [handoff, setHandoff] = useState<Handoff>('waiting');
    const redirecting = handoff === 'opening';
    const attemptedOpen = handoff === 'fallback';
    const timer = useRef<number | undefined>(undefined);

    const redirectToMobileApp = useCallback(() => {
        // An early tap replaces the scheduled attempt.
        window.clearTimeout(timer.current);
        if (document.visibilityState === 'hidden') {
            setHandoff('away');
            return;
        }
        setHandoff('opening');
        timer.current = window.setTimeout(() => {
            setHandoff(document.visibilityState === 'hidden' ? 'away' : 'fallback');
        }, 2000);

        const params = new URLSearchParams();
        if (tier) params.set('tier', tier);
        if (sessionId) params.set('session_id', sessionId);
        const mobileAppScheme = import.meta.env.VITE_MOBILE_APP_SCHEME || 'evolutioncombatives';
        const link = document.createElement('a');
        link.href = `${mobileAppScheme}://subscription/success${params.size ? `?${params}` : ''}`;
        link.click();
    }, [tier, sessionId]);

    useEffect(() => {
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                window.clearTimeout(timer.current);
                setHandoff('away');
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        setHandoff('waiting');
        timer.current = window.setTimeout(redirectToMobileApp, 5000);
        return () => {
            window.clearTimeout(timer.current);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [redirectToMobileApp]);

    // The browser cannot verify payment (docs/subscription-success-handoff.md). Only a Checkout return carries both
    // values; a bare visit or a Billing Portal return shows neutral billing text instead of an activation claim.
    const checkoutReturn = Boolean(tier && sessionId);
    const displayInfo = checkoutReturn && tier ? TIER_DISPLAY_INFO[tier] : null;

    return (
        <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
            <Card className="max-w-full sm:max-w-lg mx-auto p-6 sm:p-8 text-center shadow-xl">
                {checkoutReturn ? (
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
                        {displayInfo && (
                            <div className="bg-muted text-foreground rounded-lg p-4 mb-6">
                                <Badge className="mb-2" variant="secondary">
                                    {displayInfo.name} Tier
                                </Badge>
                                <p className="text-sm">
                                    {displayInfo.description}
                                </p>
                            </div>
                        )}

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
                ) : (
                    <>
                        {/* Neutral icon: nothing was confirmed on this page */}
                        <div className="w-20 h-20 mx-auto mb-6 bg-muted rounded-full flex items-center justify-center">
                            <svg
                                className="w-10 h-10 text-muted-foreground"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                                aria-hidden="true"
                            >
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    strokeWidth={2}
                                    d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
                                />
                            </svg>
                        </div>

                        <h1 className="text-3xl font-bold text-card-foreground mb-4">
                            Subscription billing
                        </h1>

                        <p className="text-muted-foreground mb-6">
                            Check your subscription status in the Evolution Combatives app.
                        </p>
                    </>
                )}

                {/* Return to App Button */}
                <Button
                    onClick={redirectToMobileApp}
                    disabled={redirecting}
                    className="w-full h-auto border-button-primary whitespace-normal py-3 text-base sm:text-lg font-semibold"
                >
                    {redirecting ? 'Opening App...' : attemptedOpen ? 'Return to App' : 'Return to Evolution Combatives'}
                </Button>

                <p role="status" className="text-xs text-muted-foreground mt-4">
                    {attemptedOpen
                        ? "The app didn’t open automatically. Tap Return to App to try again, or open Evolution Combatives directly on your device."
                        : handoff === 'waiting'
                            ? "You'll be automatically redirected to the app in a few seconds"
                            : 'You can open Evolution Combatives directly on your device.'}
                </p>

                {/* Support Link */}
                <div className="mt-6 pt-4 border-t border-border">
                    <p className="text-sm text-muted-foreground">
                        Need help? Contact{' '}
                        <a
                            href="mailto:support@evolutioncombatives.com"
                            className="text-primary-700 dark:text-primary-300 underline underline-offset-2 break-words"
                        >
                            support@evolutioncombatives.com
                        </a>
                    </p>
                </div>
            </Card>
        </main>
    );
}
