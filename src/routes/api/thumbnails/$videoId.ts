import { createFileRoute } from '@tanstack/react-router'
import { GET } from '@/src/server/thumbnails'

export const Route = createFileRoute('/api/thumbnails/$videoId')({
    server: { handlers: { GET } },
})
