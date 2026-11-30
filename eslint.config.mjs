import { defineConfig, globalIgnores } from 'eslint/config'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

// The server's own log lines carry fixed text, an Error object and content ids, never an
// error's message, vendor text, a request value or a person (README.md, Errors and request records).
const CONSOLE = "CallExpression[callee.object.name='console']"
const WHY = 'Server log lines carry fixed text, an Error object and content ids only (README.md, Errors and request records)'
const REQUEST_NAMES = 'request|req|requestBody|body|headers|authHeader|userAgent|mobileClient|clientIP|ip|cookie|cookies|searchParams|filters|url|format'
const PERSON_NAMES = 'email|userEmail|userId|user_id|owner|full_name|fullName|name|title|customerId|sessionId'
const serverLogText = [
    { selector: `${CONSOLE} MemberExpression[property.name=/^(message|stack)$/]`, message: `${WHY}: pass the Error itself, not its .message or .stack.` },
    { selector: `${CONSOLE} TemplateLiteral[expressions.length>0]`, message: `${WHY}: fixed text only; pass an id as its own argument.` },
    { selector: `${CONSOLE} BinaryExpression[operator='+']`, message: `${WHY}: fixed text only; pass an id as its own argument.` },
    { selector: `${CONSOLE} Identifier[name=/^(${REQUEST_NAMES}|${PERSON_NAMES})$/]`, message: `${WHY}: no request value or person.` },
    { selector: `${CONSOLE} MemberExpression[property.name=/^(${REQUEST_NAMES}|${PERSON_NAMES})$/]`, message: `${WHY}: no request value or person.` },
    { selector: `${CONSOLE} MemberExpression[object.name='user'][property.name='id']`, message: `${WHY}: no user ID.` },
    { selector: `${CONSOLE} MemberExpression[object.property.name='user'][property.name='id']`, message: `${WHY}: no user ID.` },
    { selector: `${CONSOLE} Property[key.name=/^(${REQUEST_NAMES}|${PERSON_NAMES})$/]`, message: `${WHY}: no request value or person.` },
    // The console wrapper reduces an Error passed as an argument, not one inside an object.
    { selector: `${CONSOLE} > ObjectExpression > Property[key.name=/^(error|err|cause)$/]`, message: `${WHY}: pass the Error as its own argument, not inside an object.` },
]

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
        },
    },
    {
        // Code the Worker runs: its entry, middleware, handlers, and what they import. A new file under
        // src/lib or src/services is covered until it is shown to run only in the browser.
        files: ['src/server.ts', 'src/start.ts', 'src/server/**/*.ts', 'src/routes/api/**/*.ts', 'src/routes/ingest.$.ts',
            'src/lib/**/*.ts', 'src/services/**/*.ts'],
        ignores: [
            // Run only in the browser: PostHog start-up, Supabase realtime and browser auth, the upload form's queue.
            'src/lib/analytics-client.ts', 'src/lib/shared/services/realtime.ts', 'src/lib/shared/services/auth.ts',
            'src/services/video-processing-service.ts',
        ],
        rules: { 'no-restricted-syntax': ['error', ...serverLogText] },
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
