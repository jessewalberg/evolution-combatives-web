import { createFileRoute } from '@tanstack/react-router'
import { Card } from '@/src/components/ui/card'

export const Route = createFileRoute('/subscription-cancel')({ component: SubscriptionCancelPage })

function SubscriptionCancelPage() {
    const deepLink = `${import.meta.env.VITE_MOBILE_APP_SCHEME || 'evolutioncombatives'}://subscription/cancel`
    return (
        <main className="min-h-screen bg-gradient-to-br from-slate-50 to-gray-100 flex items-center justify-center p-4">
            <Card className="max-w-full sm:max-w-lg mx-auto p-6 sm:p-8 text-center shadow-xl">
                <div className="w-20 h-20 mx-auto mb-6 bg-slate-100 rounded-full flex items-center justify-center">
                    <svg className="w-10 h-10 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                </div>
                <h1 className="text-3xl font-bold text-gray-900 mb-4">Checkout Canceled</h1>
                <p className="text-gray-600 mb-6">
                    No changes were made to your subscription. You can return to the Evolution Combatives app anytime.
                </p>
                <a
                    href={deepLink}
                    className="inline-flex w-full items-center justify-center rounded-md bg-blue-600 px-4 py-3 text-base sm:text-lg font-semibold text-white hover:bg-blue-700"
                >
                    Return to Evolution Combatives
                </a>
                <div className="mt-6 pt-4 border-t border-gray-200">
                    <p className="text-sm text-gray-600">
                        Need help? Contact{' '}
                        <a href="mailto:support@evolutioncombatives.com" className="text-blue-600 hover:underline">
                            support@evolutioncombatives.com
                        </a>
                    </p>
                </div>
            </Card>
        </main>
    )
}
