/**
 * Evolution Combatives - Call sites of errors (README.md, "What a logged error holds")
 *
 * A logged error's code locations come from V8's structured call sites, never from its stack text: an error's
 * message is printed inside that text, and once a message is reassigned no search can tell where the original
 * header ended. V8 calls `Error.prepareStackTrace` on an error's first `.stack` read; this hook records each
 * call site's script name, file name, line, column and eval and native flags, and returns V8's default text,
 * so `error.stack` reads as before. Installed once per isolate (a `Symbol.for` marker); the first import of
 * src/server.ts, so it is in place before TanStack's and the app's other modules run. A library that sets its
 * own hook and puts the previous one back (React DOM's server renderer does) leaves this one in place.
 * Adapted from the jessewalberg.com template (#133, src/server/error-report.ts).
 */

export interface Site {
    script: unknown
    file: unknown
    line: unknown
    column: unknown
    isEval: unknown
    isNative: unknown
}

interface CallSiteLike {
    getScriptNameOrSourceURL(): unknown
    getFileName(): unknown
    getLineNumber(): unknown
    getColumnNumber(): unknown
    isEval(): unknown
    isNative(): unknown
}
type Hook = (error: unknown, callSites: CallSiteLike[]) => unknown

const sites = new WeakMap<object, Site[]>()
const call = (site: CallSiteLike, get: (site: CallSiteLike) => unknown) => {
    try {
        return get(site)
    } catch {
        return undefined
    }
}

const ErrorWithHook = Error as unknown as { prepareStackTrace?: Hook }
const installed = Symbol.for('evolutionCombatives.callSites')
if (!(installed in ErrorWithHook)) {
    const previous = ErrorWithHook.prepareStackTrace
    const hook: Hook = (error, callSites) => {
        try {
            const recorded = callSites.map((site) => ({
                script: call(site, (s) => s.getScriptNameOrSourceURL()),
                file: call(site, (s) => s.getFileName()),
                line: call(site, (s) => s.getLineNumber()),
                column: call(site, (s) => s.getColumnNumber()),
                isEval: call(site, (s) => s.isEval()),
                isNative: call(site, (s) => s.isNative()),
            }))
            if ((typeof error === 'object' && error !== null) || typeof error === 'function') sites.set(error, recorded)
            if (previous) return previous(error, callSites)
            let text = Error.prototype.toString.call(error)
            for (const site of callSites) text += `\n    at ${String(site)}`
            return text
        } catch {
            return 'Error'
        }
    }
    Object.defineProperty(ErrorWithHook, installed, { value: true })
    ErrorWithHook.prepareStackTrace = hook
}

/** The call sites V8 recorded for this error, building its stack first if nothing has read it yet. */
export function callSitesOf(error: Error): Site[] | undefined {
    try {
        void Reflect.get(error, 'stack')
        return sites.get(error)
    } catch {
        return undefined
    }
}
