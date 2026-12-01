/**
 * Browser errors (docs/browser-errors.md): the stage's Sentry DSN, read at request time from the Worker's plain
 * variable SENTRY_DSN, which only the production deploy passes (.github/workflows/deploy.yml, `--var`). Empty, absent
 * or any other shape: off, and /errors answers 404.
 */
import type { BrowserErrorsConfig } from '@/src/lib/browser-errors'

/** Sentry's ingest host (https), the only destination on a deployed stage. */
const INGEST_DSN = /^(https:)\/\/([0-9a-f]{16,64})@(o\d{1,20}\.ingest(?:\.(?:us|de))?\.sentry\.io)\/(\d{1,20})$/
/** A local run's stand-in on the loopback (check:sentry), stage local only. */
const STAND_IN_DSN = /^(http:)\/\/([0-9a-f]{16,64})@(127\.0\.0\.1:\d{2,5})\/(\d{1,20})$/

export interface Dsn {
    protocol: string
    key: string
    host: string
    project: string
    text: string
}

export const stage = () => process.env.APP_ENV ?? ''

export function parseDsn(value: unknown): Dsn | undefined {
    if (typeof value !== 'string') return undefined
    const text = value.trim()
    const match = INGEST_DSN.exec(text) ?? (stage() === 'local' ? STAND_IN_DSN.exec(text) : null)
    if (!match) return undefined
    const [, protocol = '', key = '', host = '', project = ''] = match
    return { protocol, key, host, project, text }
}

/** The stage's DSN when it is valid for this stage, else none (off). */
export const boundDsn = () => parseDsn(process.env.SENTRY_DSN)

/** The build's commit (vite.config.ts), when it is one. */
export const release = () => (/^[0-9a-f]{40}$/.test(__COMMIT_SHA__) ? __COMMIT_SHA__ : '')

/** What the page is told (the root route's loader), or nothing: off. */
export function browserErrorsConfig(): BrowserErrorsConfig | undefined {
    const dsn = boundDsn()
    return dsn ? { dsn: dsn.text, environment: stage(), release: release() } : undefined
}
