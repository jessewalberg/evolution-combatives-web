# Admin shell at narrow widths

PROD-3501 and PROD-3800 cover the shared header and footer on Dashboard,
its content routes and Users. Below md the controls can move to a second
row. The menu keeps its 2.75rem target (44 CSS pixels at a 16px root).
The Dashboard link and the current section must fit inside the breadcrumb.
Below 376 CSS pixels the footer stacks and status items can wrap.
At 376px and above the original status row stays beside the copyright.
The Users heading and invite button stack when the available content
width falls below 21em. This accounts for larger text and page padding
while preserving the original row at 390px with a 16px root.

## Verify with a disposable admin

Use a clean Linux archive with Docker, Bun and the images pinned in
[e2e/real-admin/run.sh](../e2e/real-admin/run.sh). From a checkout run

```sh
work=$(mktemp -d)
mkdir "$work/app" "$work/proof"
git archive HEAD | tar -x -C "$work/app"
export COMMIT_SHA=$(git rev-parse HEAD)
cd "$work/app"
bun install --frozen-lockfile
SHELL_REFLOW=1 bash e2e/real-admin/run.sh candidate "$work/proof"
```

The runner builds the Worker and signs in through the login form against
disposable GoTrue, PostgREST and Postgres on an isolated Docker network.
It runs Chromium with one worker. For a comparison, use a separate archive
of the base revision with the same runner, config and verification script
and pass `main` instead of `candidate`. Both runs enforce the same limits.

The script measures light and dark at a 16px root, a CSS override of 20px
and a browser default of 20px. The last mode also scales rem media queries.
It checks every integer width from 360 through 375 plus 320, 359, 390, 400, 401
and 1280. It fails on document overflow, shell or footer spill, overlapping
controls, clipped breadcrumbs or undersized phone targets.

For PROD-3953, all 96 authenticated `/users` cases from 360 through 375px
require the visible current section to read exactly `Users`. Its text Range
must have positive width and height and fit inside the label, breadcrumb
and viewport. The label must also have no internal overflow, so truncation
fails even when the Dashboard link and breadcrumb container still fit.

The measurements and cropped header and footer images go under the selected
proof directory.
Only the menu and breadcrumb portion of the header is captured.
At 390px with a 16px root, both themes must retain the horizontal footer,
unwrapped status group and side-by-side Users heading and invite action.
Compare the footer and Users heading crops from those runs against main.
