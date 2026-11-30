/**
 * Evolution Combatives - Worker entry
 *
 * TanStack Start's handler, wrapped so every request (pages, API routes,
 * server functions, unmatched paths) passes through one boundary that writes
 * one allowlisted record (src/server/observability.ts).
 */

// First: installs the call-site hook (Error.prepareStackTrace) before any other module runs.
import './server/call-sites'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { quietErrorText, serve } from './server/observability'

quietErrorText()

export default createServerEntry({
    fetch(request, opts) {
        return serve(request, async () => handler.fetch(request, opts))
    },
})
