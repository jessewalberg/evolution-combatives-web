/**
 * Evolution Combatives - Worker entry
 *
 * TanStack Start's handler, wrapped so every request (pages, API routes,
 * server functions, unmatched paths) passes through one boundary that writes
 * one allowlisted record (src/server/observability.ts), and the hourly Cron
 * Trigger's run (production only; docs/video-processing.md).
 */

// First: installs the call-site hook (Error.prepareStackTrace) before any other module runs.
import './server/call-sites'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { quietErrorText, runScheduled, serve } from './server/observability'

quietErrorText()

const entry = createServerEntry({
    fetch(request, opts) {
        return serve(request, async () => {
            const url = new URL(request.url)
            if (url.protocol !== 'http:' && (
                url.hostname === 'evolutioncombatives.com' ||
                url.hostname === 'www.evolutioncombatives.com' ||
                url.hostname.endsWith('.workers.dev')
            )) {
                url.protocol = 'https:'
                return new Response(null, { status: 308, headers: { Location: url.href } })
            }
            return handler.fetch(request, opts)
        })
    },
})

export default {
    // createServerEntry returns only `fetch` (@tanstack/start-server-core 1.169.45), so `scheduled` sits beside it.
    fetch: entry.fetch,
    // Sync Status's fill of missing stills and lengths, with a budgeted status check; the runtime awaits the promise.
    async scheduled() {
        await runScheduled('scheduled_fill', async () => {
            const { syncVideos } = await import('./server/video-processing/sync-all')
            const answer = await syncVideos({ cursor: null, statuses: 'budgeted' })
            // A row's failure or a phase cut short by its budget makes the run's record 500 (docs/video-processing.md).
            return answer.body.success && answer.body.results.errors === 0 && !answer.body.results.durationsPaused
        })
    },
}
