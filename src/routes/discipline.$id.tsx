import { createFileRoute, notFound } from '@tanstack/react-router'
import { SharePage, shareHead, validShareId } from '@/src/components/share/SharePage'

// A discipline shared from the app (docs/share-links.md): public, reads nothing.
export const Route = createFileRoute('/discipline/$id')({
    beforeLoad: ({ params }) => {
        if (!validShareId(params.id)) throw notFound()
    },
    head: () => shareHead('discipline'),
    component: DisciplineShare,
})

function DisciplineShare() {
    const { id } = Route.useParams()
    return <SharePage kind="discipline" id={id} />
}
