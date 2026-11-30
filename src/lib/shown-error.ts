/**
 * Messages written for the person reading an answer (docs/visitor-errors.md).
 *
 * An answer the app builds itself (API JSON, a form message) never carries a
 * caught error's own text: a Supabase, Stripe or Cloudflare Stream message can
 * hold an email, a URL with a token or a query. The few messages a person is
 * meant to read are written in this app's code and marked with shown() where
 * they are thrown; shownText() answers that message, and anything else as the
 * caller's fixed fallback. `bun scripts/check-visitor-errors.mjs` fails on a
 * shown() call whose message is not a string literal.
 */

const marked = new WeakSet<Error>()

/** Marks an error whose message is fixed text written in this app's code. */
export function shown<E extends Error>(error: E): E {
    marked.add(error)
    return error
}

/** Whether `error` was marked with shown(): a service that wraps failures in its own error passes it through. */
export function isShown(error: unknown): error is Error {
    return error instanceof Error && marked.has(error)
}

/** The marked error's own fixed message, or `fallback` for any other value. */
export function shownText(error: unknown, fallback: string): string {
    return error instanceof Error && marked.has(error) ? error.message : fallback
}
