import { defineConfig, globalIgnores } from 'eslint/config'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

// The server's own log lines carry only what this allowlist names, at every console level
// (README.md, "The app's own log lines"). Each argument of a console.* call is fixed text; an Error
// value at error or warn (the wrapper reduces those two levels only); or one of ALLOWED_NAMES.
// Anything else (a vendor object, a body field, a count, an object, a computed string) fails.
const ALLOWED_NAMES = new Set([
    'videoId', // a Stream video id, checked by isValidStreamVideoId before it is logged
    'video.id', 'video.cloudflare_video_id', 'videoRowId', // a video row's ids
    'event.id', 'event.type', // a Stripe event, from a signed request
    'streamState', // Stream's state reduced to its fixed list (src/services/cloudflare-stream.ts)
    // A failed still's reason: shownText() of an error thrown with shown() (a string literal, held by
    // scripts/check-visitor-errors.mjs) or a fixed fallback (src/server/video-processing/sync-all.ts).
    'stillFailure',
])
const nameOf = (node) => {
    if (node.type === 'ChainExpression') return nameOf(node.expression)
    if (node.type === 'Identifier') return node.name
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
        const object = nameOf(node.object)
        return object && `${object}.${node.property.name}`
    }
    return undefined
}
const isErrorValue = (node) => {
    const name = nameOf(node)
    if (name && /^(error|err|[A-Za-z]*Error)$|\.error$/.test(name)) return true
    return node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'safeError'
}
const serverLogAllowlist = {
    meta: { type: 'problem', schema: [] },
    create(context) {
        return {
            CallExpression(node) {
                const callee = node.callee
                if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.object.name !== 'console') return
                const level = callee.property.type === 'Identifier' ? callee.property.name : ''
                for (const arg of node.arguments) {
                    if (arg.type === 'Literal' && typeof arg.value === 'string') continue
                    if (arg.type === 'TemplateLiteral' && arg.expressions.length === 0) continue
                    if ((level === 'error' || level === 'warn') && isErrorValue(arg)) continue
                    if (ALLOWED_NAMES.has(nameOf(arg))) continue
                    context.report({
                        node: arg,
                        message: `console.${level}: only fixed text, an Error at error or warn, or ${[...ALLOWED_NAMES].join(', ')} ` +
                            '(README.md, "The app\'s own log lines").',
                    })
                }
            },
        }
    },
}
const local = { rules: { 'server-log-allowlist': serverLogAllowlist } }

export default defineConfig([
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            // Codebase norm: underscore prefix marks intentionally unused
            '@typescript-eslint/no-unused-vars': [
                'error',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
            ],
            // Legacy switch-case style throughout the service layer
            'no-case-declarations': 'off',
            // Deliberate casts bridging the stale shared Database types
            '@typescript-eslint/no-explicit-any': 'warn',
            // A thrown value is always an Error (docs/visitor-errors.md); throw redirect() and notFound() stay allowed.
            'no-throw-literal': 'error',
        },
    },
    {
        // Code the Worker runs: its entry, middleware, handlers, what they import, and the two components whose
        // console calls run during server rendering. A new file under src/lib or src/services is covered until it
        // is shown to run only in the browser.
        files: ['src/server.ts', 'src/start.ts', 'src/server/**/*.ts', 'src/routes/api/**/*.ts', 'src/routes/ingest.$.ts', 'src/routes/errors.ts',
            'src/lib/**/*.ts', 'src/services/**/*.ts', 'src/components/router/DefaultCatchBoundary.tsx',
            'src/routes/dashboard/content/videos/index.tsx'],
        ignores: [
            // Run only in the browser: PostHog and Sentry start-up, Supabase realtime and browser auth, the upload form's queue.
            'src/lib/analytics.ts', 'src/lib/sentry.ts', 'src/lib/shared/services/realtime.ts', 'src/lib/shared/services/auth.ts',
            'src/services/video-processing-service.ts',
        ],
        plugins: { local },
        rules: { 'local/server-log-allowlist': 'error' },
    },
    {
        files: ['scripts/**/*.mjs'],
        languageOptions: {
            globals: {
                console: 'readonly',
                process: 'readonly',
            },
        },
    },
    globalIgnores([
        'node_modules/**',
        'dist/**',
        '.next/**',
        '.output/**',
        '.wrangler/**',
        '.claude/**',
        '.conductor/**',
        '.cursor/**',
        'coverage/**',
        'playwright-report/**',
        'test-results/**',
        'src/routeTree.gen.ts',
        'worker-configuration.d.ts',
        'next-env.d.ts',
    ]),
])
