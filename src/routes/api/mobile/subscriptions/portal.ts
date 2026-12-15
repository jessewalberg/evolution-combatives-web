import { createFileRoute } from '@tanstack/react-router'
import { POST } from '@/src/server/mobile/subscriptions-portal'

export const Route = createFileRoute('/api/mobile/subscriptions/portal')({
    server: { handlers: { POST } },
})
