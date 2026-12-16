# Signed URL requests and content guards

Playback asks Cloudflare Stream for a video once (`GET /stream/{id}`) and
reuses that answer. When it already has `requireSignedURLs: true` the settings
update is skipped, so a private HLS video costs two Stream calls: the details
and one `POST /stream/{id}/token`. The same non-downloadable token signs the
thumbnail. An MP4 playback token is downloadable, so its thumbnail gets its own
token. Sources: Cloudflare Stream
[signed URLs](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/)
and the
[token API](https://developers.cloudflare.com/api/resources/stream/subresources/token/methods/create/)
(read 2026-12-12; the app signs with Stream's own `/token` endpoint).

A Stream answer of 429, 5xx, or a failed or timed-out request means Stream is
unavailable, so both signed-URL endpoints answer HTTP 503 and the app can
retry. Only a Stream 404 answers 404.

`POST /api/content/videos` and `POST /api/admin/content` answer HTTP 400 when
`videoData` or `updateData` is not a JSON object, and when a new video is
created published before processing is `ready`.

Content statistics run five count queries. A
[PostgREST](https://docs.postgrest.org/en/stable/references/errors.html)
failure on any of them is thrown, never shown as a library of zero videos.

Run `bun scripts/verify-signed-url-and-content-guards.mjs` to check all of this
against loopback Supabase, PostgREST and Stream servers.
