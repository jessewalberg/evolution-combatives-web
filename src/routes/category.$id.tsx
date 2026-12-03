import { createFileRoute, notFound } from '@tanstack/react-router'
import { SharePage, shareHead, validShareId } from '@/src/components/share/SharePage'

// A category shared from the app (docs/share-links.md): public, reads nothing.
export const Route = createFileRoute('/category/$id')({
    beforeLoad: ({ params }) => {
        if (!validShareId(params.id)) throw notFound()
    },
    head: () => shareHead('category'),
    component: CategoryShare,
})

function CategoryShare() {
    const { id } = Route.useParams()
    return <SharePage kind="category" id={id} />
}
