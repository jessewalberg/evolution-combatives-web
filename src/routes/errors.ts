import { createFileRoute } from '@tanstack/react-router'
import { errorsTunnel } from '@/src/server/browser-errors'

/**
 * Browser errors' tunnel to Sentry (docs/browser-errors.md), beside /ingest: every method reaches the tunnel, which
 * answers 404 without a DSN, 405 to anything but POST, and forwards a rebuilt event only for the stage's own DSN.
 */
export const Route = createFileRoute('/errors')({
    server: {
        handlers: {
            ANY: ({ request }) => errorsTunnel(request),
        },
    },
})
