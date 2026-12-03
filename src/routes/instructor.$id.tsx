import { createFileRoute, notFound } from '@tanstack/react-router'
import { SharePage, shareHead, validShareId } from '@/src/components/share/SharePage'

// An instructor shared from the app (docs/share-links.md): public, reads nothing.
export const Route = createFileRoute('/instructor/$id')({
    beforeLoad: ({ params }) => {
        if (!validShareId(params.id)) throw notFound()
    },
    head: () => shareHead('instructor'),
    component: InstructorShare,
})

function InstructorShare() {
    const { id } = Route.useParams()
    return <SharePage kind="instructor" id={id} />
}
