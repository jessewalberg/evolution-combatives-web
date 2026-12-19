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
import { ConfirmedReturn } from '@/src/components/subscription/ConfirmedReturn';
import { NeutralReturn } from '@/src/components/subscription/NeutralReturn';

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
    return (
        <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
            <Card className="max-w-full sm:max-w-lg mx-auto p-6 sm:p-8 text-center shadow-xl">
                {tier && sessionId ? <ConfirmedReturn tier={tier} /> : <NeutralReturn />}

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
