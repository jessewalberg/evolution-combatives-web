import { createFileRoute } from '@tanstack/react-router'
import { Card } from '@/src/components/ui/card'

export const Route = createFileRoute('/subscription-cancel')({ component: SubscriptionCancelPage })

function SubscriptionCancelPage() {
    const deepLink = `${import.meta.env.VITE_MOBILE_APP_SCHEME || 'evolutioncombatives'}://subscription/cancel`
    return (
        <main className="min-h-screen bg-gradient-to-br from-slate-50 to-gray-100 dark:from-slate-950 dark:to-slate-900 flex items-center justify-center p-4">
            <Card className="w-full min-w-0 max-w-full sm:max-w-lg mx-auto p-6 sm:p-8 text-center shadow-xl">
                <div className="w-20 h-20 mx-auto mb-6 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
                    <svg className="w-10 h-10 text-slate-700 dark:text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                    </svg>
                </div>
                <h1 className="text-3xl font-bold text-slate-900 dark:text-slate-50 mb-4">Back from Billing</h1>
                <p className="text-slate-700 dark:text-slate-300 mb-6">
                    Return to the Evolution Combatives app anytime. Any billing updates you completed will sync automatically.
                </p>
                <a
                    href={deepLink}
                    className="inline-flex w-full items-center justify-center rounded-md bg-blue-600 px-4 py-3 text-base sm:text-lg font-semibold text-white hover:bg-blue-700 [overflow-wrap:anywhere]"
                >
                    Return to Evolution Combatives
                </a>
                <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-700">
                    <p className="text-sm text-slate-700 dark:text-slate-300">
                        Need help? Contact{' '}
                        <a href="mailto:support@evolutioncombatives.com" className="text-blue-700 dark:text-blue-400 underline hover:no-underline break-all">
                            support@evolutioncombatives.com
                        </a>
                    </p>
                </div>
            </Card>
        </main>
    )
}
