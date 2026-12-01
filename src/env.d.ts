/// <reference types="vite/client" />

/** Git commit embedded by Vite at build time, not a runtime binding. */
declare const __COMMIT_SHA__: string

/** The installed posthog-js version, embedded by Vite at build time (vite.config.ts). */
declare const __POSTHOG_JS_VERSION__: string

/**
 * Typed Vite env exposed via `import.meta.env.VITE_*`. Values come from
 * `.env.local` in dev and the wrangler.jsonc `vars` block at build time.
 * Anything the Worker reads at runtime (non-VITE_*) flows through
 * `process.env` via wrangler.jsonc vars/secrets and is typed in
 * `worker-configuration.d.ts`.
 */
interface ImportMetaEnv {
    readonly VITE_SUPABASE_URL: string
    readonly VITE_SUPABASE_ANON_KEY: string
    readonly VITE_APP_URL: string
    readonly VITE_MOBILE_APP_SCHEME?: string
    readonly VITE_POSTHOG_KEY?: string
    readonly VITE_POSTHOG_HOST?: string
    /** PostHog consent: "on" (default) or "opt-in" (docs/analytics.md). */
    readonly VITE_ANALYTICS_CONSENT?: string
}

interface ImportMeta {
    readonly env: ImportMetaEnv
}

/**
 * Runtime module provided by workerd. worker-configuration.d.ts is generated
 * env-only (--include-runtime=false) so the DOM lib stays authoritative for
 * fetch types; declare the cloudflare:workers surface we use here.
 */
declare module 'cloudflare:workers' {
    export const env: Record<string, unknown>
    export function waitUntil(promise: Promise<unknown>): void
}
