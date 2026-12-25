import Link from '@/src/components/compat/link'
import { AuthFooter } from '@/src/components/auth-footer'
import { ThemeToggle } from '@/src/providers/ThemeProvider'
import type { LegalDocument } from '@/src/lib/legal-text'

export function LegalPage({ document }: { document: LegalDocument }) {
    return (
        <main id="main-content" className="min-h-screen bg-background py-12 px-4 sm:px-6 lg:px-8 relative">
            <div className="absolute top-4 right-4 z-10">
                <ThemeToggle />
            </div>
            <div className="mx-auto w-full max-w-2xl">
                <header className="text-center border-b border-border pb-6 mb-6">
                    <h1 className="text-3xl font-bold text-foreground mb-2">{document.title}</h1>
                    <p className="text-muted-foreground text-sm">{document.subtitle}</p>
                </header>

                {document.sections.map((section) => (
                    <section key={section.title} className="mb-6">
                        <h2 className="text-lg font-semibold text-foreground mb-3">{section.title}</h2>
                        {section.blocks.map((block, index) => (
                            <p key={index} className="text-sm leading-5 text-muted-foreground mb-3">
                                {block.p}
                            </p>
                        ))}
                    </section>
                ))}

                <p className="mt-8 text-xs italic text-muted-foreground">{document.updated}</p>

                <p className="mt-6 text-center text-sm text-muted-foreground">
                    <Link href="/login" className="text-primary hover:text-primary/80 transition-colors font-medium">
                        Back to sign in
                    </Link>
                </p>
                <AuthFooter />
            </div>
        </main>
    )
}
