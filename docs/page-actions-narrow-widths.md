# Page header actions at narrow widths

PROD-3502 covers these controls at 320 and 375 CSS pixels with both 16px
and 20px root text. Each must remain visible without horizontal scrolling.

| Route | Controls |
|---|---|
| `/dashboard/content/disciplines` | Create Discipline in the header, even when the empty state offers the same action |
| `/dashboard/content/processing` | Auto-refresh checkbox label and interval selector |
| `/users` | Invite User, visible to admins with `users.write` and still disabled |

Disciplines and Processing reserve a 12rem basis for the title and description.
When the action and gap need more space, the action wraps below the description.
The Processing controls can also wrap independently. Users keeps the existing
[21em container rule](admin-shell-narrow-widths.md) from PROD-3800.

## Verification

Use the [Playwright admin setup](../e2e/README.md) with a super-admin who can
manage both content and users. Run Chromium with at most two workers.

```sh
bunx playwright test e2e/tests/page-actions-narrow.spec.ts --project=chromium --workers=2
```

The spec waits for hydration and fonts, applies the root size to the HTML
element and checks the header controls for full viewport intersection,
minimum 24 × 24 CSS pixel boxes, at least 12px text and internal clipping.
It checks document width on each page. At 1280px with 16px text it also
checks that the actions remain beside the title. It does not click the
actions or change any records.
