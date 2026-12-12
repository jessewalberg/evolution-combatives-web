/**
 * A link shared from the Bushido app (docs/share-links.md).
 *
 * Reads nothing: no loader, no Supabase, no Stream, no session, no cookie. The id from the URL goes only into the
 * "Open in the app" link, the app's own scheme and a path its linking config already handles. The app has no public
 * store page (checked 2026-12-02), so the page says so and links none.
 */
import type { ReactNode } from 'react'

export type ShareKind = 'video' | 'category' | 'discipline' | 'instructor'

/**
 * A UUID, nothing else: the form of every id the app shares (docs/share-links.md). The id is passed on, never looked
 * up. A looser test would pass the app's own route words, and `instructor/tools` opens its instructor dashboard.
 */
const SHARE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function validShareId(id: string): boolean {
    return SHARE_ID.test(id)
}

const HEADINGS: Readonly<Record<ShareKind, string>> = {
    video: 'A training video on Evolution Combatives',
    category: 'A training category on Evolution Combatives',
    discipline: 'A training discipline on Evolution Combatives',
    instructor: 'An instructor on Evolution Combatives',
}

const DESCRIPTION = 'Shared from the Evolution Combatives app. Open it in the app.'

/** The app's deep link for this kind and id: `evolutioncombatives://<kind>/<id>` in every stage (wrangler.jsonc). */
export function appLink(kind: ShareKind, id: string): string {
    const scheme = import.meta.env.VITE_MOBILE_APP_SCHEME || 'evolutioncombatives'
    return `${scheme}://${kind}/${encodeURIComponent(id)}`
}

/**
 * The preview picture (docs/share-links.md, decision 7): the app's splash logo padded with black to 1566 × 820, served
 * from `public/` by the asset layer. A fixed address on the host the app's links use, in every stage; never the
 * request's. Its size here must match the file (check-share-pages.mjs reads the PNG header).
 */
const SHARE_IMAGE = {
    url: 'https://www.evolutioncombatives.com/evolution-combatives-share.png',
    type: 'image/png',
    width: 1566,
    height: 820,
    alt: 'Evolution Combatives logo',
} as const

/** Fixed head tags; nothing from the URL. Not indexed: the page holds only a link. */
export function shareHead(kind: ShareKind) {
    return {
        meta: [
            { title: 'Evolution Combatives' },
            { name: 'description', content: DESCRIPTION },
            { name: 'robots', content: 'noindex' },
            { property: 'og:title', content: HEADINGS[kind] },
            { property: 'og:description', content: DESCRIPTION },
            { property: 'og:site_name', content: 'Evolution Combatives' },
            { property: 'og:image', content: SHARE_IMAGE.url },
            { property: 'og:image:type', content: SHARE_IMAGE.type },
            { property: 'og:image:width', content: String(SHARE_IMAGE.width) },
            { property: 'og:image:height', content: String(SHARE_IMAGE.height) },
            { property: 'og:image:alt', content: SHARE_IMAGE.alt },
            { name: 'twitter:card', content: 'summary_large_image' },
        ],
    }
}

function Paragraph({ children }: { children: ReactNode }) {
    return <p className="text-muted-foreground">{children}</p>
}

export function SharePage({ kind, id }: { kind: ShareKind; id: string }) {
    return (
        <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6 text-center">
            <h1 className="text-2xl font-semibold text-foreground">{HEADINGS[kind]}</h1>
            <Paragraph>Someone shared this with you from the Evolution Combatives app.</Paragraph>
            <a
                href={appLink(kind, id)}
                data-share-open-app=""
                className="rounded-md bg-primary px-5 py-3 text-base font-medium text-primary-foreground"
            >
                Open in the app
            </a>
            <Paragraph>
                This opens the app if it is on this phone. The app is not in the App Store or on Google Play, so there
                is no store page to link to.
            </Paragraph>
        </main>
    )
}
