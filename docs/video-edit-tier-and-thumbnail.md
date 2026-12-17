**For Jesse:** Editing a video no longer fails on the Required Tier select, and the thumbnail card says plainly that a custom file can't be saved.<br>
**You:** Nothing right now.<br>
**By:** The draft stays off production until release approval.

## PROD-3485 · Required tier

The edit form's select used `beginner`, `intermediate` and `advanced`. `videoEditSchema` accepts only `none`, `tier1`, `tier2` and `tier3`, so Save failed for any choice. The select now offers the same four options as upload: Free, Tier 1 ($19.99), Tier 2 ($29.99), Tier 3 ($39.99).

Only an explicit `none` means Free. A stored value is mapped like this when the form loads:

| Stored value | Select shows | Sent when the admin picks it |
| --- | --- | --- |
| `none` | Free | `none` |
| `tier1`, `basic`, `beginner` | Tier 1 | `tier1` |
| `tier2`, `intermediate` | Tier 2 | `tier2` |
| `tier3`, `advanced` | Tier 3 | `tier3` |
| missing, `null`, anything else | "Select required tier" (unset) | no tier until one is picked |

An unset tier is never turned into Free. While it is unset, the form says so. Save sends `tier_required` only when the admin picked a tier in the select since the form loaded (or was last reset or saved), including an explicit Free. A title-only edit sends no `tier_required` key, whether the tier is unset, Free or paid, so it cannot change who can watch a video, even when another session changed the tier after this form loaded. The server only writes fields that are present in `updates` (`VIDEO_ALLOWED_UPDATE_FIELDS` filter in `src/server/admin/content.ts`).

Save Changes also did nothing on this page: the shared `Form` wrapper renders its own `<form>`, so the page held a form inside a form. The server-rendered HTML drops the inner one, and the button then submitted the outer form natively (a GET back to the same URL with the fields in the query string), which discarded the edit. The page now uses react-hook-form's `FormProvider`, so there is one form with the `onSubmit` handler.

## PROD-3486 · Thumbnail

The edit form's "Upload Custom Thumbnail" control stored the file in a form value that the save never read, so the choice was dropped without a message. There is no upload endpoint for a custom still: stills are made once from Stream and stored in the `video-thumbnails` bucket ([Video thumbnails](../README.md#video-thumbnails)). The control is removed. The card shows the stored still, then the signed Stream still, then the placeholder, and tells admins that stills are generated automatically or through **Video Processing → Sync Status**. Adding a real upload would be a new file-write path and needs its own PR and security review.

## Verification

Build with the local Supabase stand-ins, then run `bun scripts/verify-video-edit-tier-and-thumbnail.mjs`. It opens the built edit page in Chromium against loopback fixtures and checks each rule above through the real route.
