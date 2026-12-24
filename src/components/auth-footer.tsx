import Link from '@/src/components/compat/link'
import { FooterAnalyticsControl } from '@/src/components/FooterControl'
import { CopyrightYear } from '@/src/components/ui/copyright-year'

const linkClass = 'underline underline-offset-2 hover:text-foreground transition-colors'

export function AuthFooter() {
    return (
        <div className="text-center mt-8">
            <nav aria-label="Legal and support" className="mb-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <Link href="/terms" className={linkClass}>
                    Terms
                </Link>
                <Link href="/privacy" className={linkClass}>
                    Privacy
                </Link>
                <a href="mailto:support@evolutioncombatives.com" className={linkClass}>
                    Support
                </a>
            </nav>
            <p className="text-xs text-muted-foreground/60">
                © <CopyrightYear /> Evolution Combatives. All rights reserved.
            </p>
            <FooterAnalyticsControl />
        </div>
    )
}
