/** Shown without a Checkout return: nothing was confirmed on this page, so it makes no activation or tier claim. */
export function NeutralReturn() {
    return (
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
    );
}
