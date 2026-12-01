import { defineConfig, loadEnv, type Plugin } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Parse wrangler.jsonc (full-line // comments only) and return the vars
 * block for the given CLOUDFLARE_ENV (unset → top-level; staging/preview →
 * env.<name>.vars).
 */
function loadWranglerViteVars(cloudflareEnv: string | undefined): Record<string, string> {
    const raw = readFileSync(resolve(process.cwd(), 'wrangler.jsonc'), 'utf8')
    const stripped = raw.replace(/^\s*\/\/.*$/gm, '')
    const config = JSON.parse(stripped) as {
        vars?: Record<string, string>
        env?: Record<string, { vars?: Record<string, string> }>
    }

    const vars =
        cloudflareEnv && config.env?.[cloudflareEnv]?.vars
            ? config.env[cloudflareEnv].vars!
            : (config.vars ?? {})

    const viteVars: Record<string, string> = {}
    for (const [key, value] of Object.entries(vars)) {
        if (key.startsWith('VITE_') && typeof value === 'string') {
            viteVars[key] = value
        }
    }
    return viteVars
}

/**
 * This build's own client files, for the Worker (docs/browser-errors.md, "A frame's file"): a forged envelope may
 * name only a file the build made. TanStack Start builds the client before the Worker, so the names are known when
 * the Worker's bundle imports `virtual:client-assets`. A Worker build that finds none stops. In `vite dev`, and in
 * the browser's own build (which never imports it), there is no list.
 */
function clientAssets(): Plugin {
    const VIRTUAL = 'virtual:client-assets'
    const files = new Set<string>()
    return {
        name: 'ec-web-client-assets',
        generateBundle(_, bundle) {
            if (this.environment.name !== 'client') return
            for (const name of Object.keys(bundle)) if (/^assets\/[^/]+\.m?js$/.test(name)) files.add(`/${name}`)
        },
        resolveId: (id) => (id === VIRTUAL ? `\0${VIRTUAL}` : undefined),
        load(id) {
            if (id !== `\0${VIRTUAL}`) return undefined
            if (this.environment.config.command === 'serve' || this.environment.name === 'client') return 'export default null;'
            if (files.size === 0) throw new Error('virtual:client-assets: the client was not built before the Worker')
            return `export default ${JSON.stringify([...files].sort())};`
        },
    }
}

export default defineConfig(({ mode }) => {
    // Prefer values already present in Vite env (.env / .env.local / process).
    // Fall back to wrangler.jsonc vars so CI/deploy builds still inline them.
    const existingEnv = loadEnv(mode, process.cwd(), 'VITE_')
    const wranglerVars = loadWranglerViteVars(process.env.CLOUDFLARE_ENV)
    // CI supplies the checked-out commit; local builds resolve it from Git.
    const commitSha = process.env.COMMIT_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    // posthog-js's version, set (never copied) as $lib_version by the analytics allowlist (src/lib/analytics-events.ts).
    const posthogVersion = (JSON.parse(readFileSync(resolve(process.cwd(), 'node_modules/posthog-js/package.json'), 'utf8')) as { version: string }).version
    const define: Record<string, string> = {
        __COMMIT_SHA__: JSON.stringify(commitSha),
        __POSTHOG_JS_VERSION__: JSON.stringify(posthogVersion),
    }
    for (const [key, value] of Object.entries(wranglerVars)) {
        if (existingEnv[key] !== undefined) continue
        define[`import.meta.env.${key}`] = JSON.stringify(value)
    }

    return {
        server: {
            port: 3000,
        },
        resolve: {
            tsconfigPaths: true,
        },
        define,
        plugins: [
            tailwindcss(),
            // The plugin reads CLOUDFLARE_ENV at build time to pick which env
            // block in wrangler.jsonc to flatten into dist/server/wrangler.json:
            //   CLOUDFLARE_ENV unset    → top-level (evolution-combatives-admin, production)
            //   CLOUDFLARE_ENV=staging  → env.staging
            //   CLOUDFLARE_ENV=preview  → env.preview
            cloudflare({ viteEnvironment: { name: 'ssr' } }),
            tanstackStart({
                // Allow colocated page tests inside src/routes without the
                // generator treating them as routes.
                router: { routeFileIgnorePattern: '\\.(test|spec)\\.' },
            }),
            viteReact(),
            clientAssets(),
        ],
    }
})
