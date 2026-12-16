# User profile edit seeding, self-demotion guard, and token cache headers

## User profile edit form (`PROD-3463`)

`src/routes/users/$id.tsx` populates controlled edit inputs from `userQuery.data` via `toUserEditForm` inside a [React `useEffect`](https://react.dev/reference/react/useEffect) synchronized on `[userData, isEditing]`, and re-seeds the form whenever entering or cancelling edit mode. This replaces a one-shot `useState` initializer that ran before `userQuery.data` resolved and left edit fields blank.

Before dispatching the `profiles` update, `validateUserProfileSave` trims string fields, rejects an empty email, and prevents a `super_admin` from removing their own `super_admin` role. Each edit field associates its `<label htmlFor>` with the corresponding control `id`.

## Sensitive token response headers (`PROD-3466`)

Per [RFC 9111 §5.2.2.5 (`Cache-Control: no-store`)](https://www.rfc-editor.org/rfc/rfc9111#section-5.2.2.5), `GET /api/csrf-token` (`src/server/csrf-token.ts`), `POST /api/video/signed-url` (`src/server/video/signed-url.ts`), and `POST /api/mobile/video/signed-url` (`src/server/mobile/video-signed-url.ts`) emit `Cache-Control: no-store` on every success and error response so shared or browser caches never retain CSRF tokens, signed playback URLs, or auth failure payloads.

## Verification

Build the preview Worker with `CLOUDFLARE_ENV=preview bun run vite build`, then run `bun scripts/verify-user-edit-and-token-cache-headers.mjs`, `bun scripts/check-user-detail-admin.mjs`, and `bun scripts/verify-signed-url-and-content-guards.mjs`.
