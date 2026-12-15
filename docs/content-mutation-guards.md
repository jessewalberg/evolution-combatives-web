# Content mutation guards

Reorder waits for every update and reports failure if a promise rejects or a
[Supabase update](https://supabase.com/docs/reference/javascript/update)
resolves with a non-null `error` in `{ data, error }`. For example,
[PostgREST](https://docs.postgrest.org/en/stable/references/errors.html)
maps a unique constraint violation (`23505`) to HTTP 409. The dashboard gets
a fixed error message. Successful writes in the batch are not rolled back.

Before moving videos or deleting categories, the route and service compare
trimmed, lowercase UUIDs. They reject an empty source list or a target among
the sources and process each distinct source once.

Both video POST endpoints require a JSON object after authentication.
Malformed or non-object bodies and attempts to publish a video still
processing return HTTP 400. A database failure remains a server error.

Run `bun scripts/verify-content-mutation-guards.mjs` to exercise the handlers
and Supabase clients against a temporary loopback HTTP server.
