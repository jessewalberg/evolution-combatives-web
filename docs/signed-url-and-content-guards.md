# Signed URL requests and content guards

Playback reads Cloudflare Stream details once (`GET /stream/{id}`) and reuses that response. When `requireSignedURLs` is already `true`, `updateVideoSettings` is skipped so private HLS playback takes two Stream calls (`GET /stream/{id}` and `POST /stream/{id}/token`), reusing the non-downloadable token for the thumbnail. MP4 playback mints a separate non-downloadable thumbnail token. Sources: Cloudflare Stream [signed URLs](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/) and [token API](https://developers.cloudflare.com/api/resources/stream/subresources/token/methods/create/).

Transient Stream failures (`429`, `5xx`, or Stream network/timeout errors) answer HTTP `503` across details, settings, and token requests; only Stream `404`/`10003` answers `404`, and non-Stream or auth (`401`/`403`) faults answer `500`.

`POST /api/content/videos` and `POST /api/admin/content` answer HTTP `400` when `videoData`, `updateData`, or `updates` is not a plain JSON object or when creating a published video before `processing_status === 'ready'`. Both `fetchContentStats` paths propagate [PostgREST](https://docs.postgrest.org/en/stable/references/errors.html) errors across all five count queries.

Run `bun scripts/verify-signed-url-and-content-guards.mjs` to verify against loopback Supabase, PostgREST, and Stream servers.
