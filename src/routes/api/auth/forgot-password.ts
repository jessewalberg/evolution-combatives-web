import { createFileRoute } from '@tanstack/react-router'
import { GET, POST, PUT, DELETE, PATCH } from '@/src/server/auth/forgot-password'

export const Route = createFileRoute('/api/auth/forgot-password')({
    server: { handlers: { GET, POST, PUT, DELETE, PATCH } },
})
