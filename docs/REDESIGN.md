# Workspace redesign

The interface is a task workspace first: navigation at the side, a single
composer and a collection with its own tools. The desktop rail becomes a
horizontally scrollable filter strip on smaller screens. There is one set of
filter controls and counters, so their state stays consistent at every size.
On phones, the introductory copy yields to the composer and task collection;
counts and refresh share a row to bring the first task into the initial view.

## Visual direction

- Mist canvas `#f4f6f9`, slate text `#243248`, white working surfaces,
  blue `#3559c7` for actions and selection. Red and green retain their status
  meanings instead of becoming decoration.
- Manrope is the only UI family, with a large, compact heading and quieter
  navigation. Both Latin subsets are self-hosted under `public/fonts/`;
  the original SIL Open Font License is included alongside them.
- The Z mark, navigation icons and empty-state illustration are SVG.
  The favicon, share preview and installation colors follow the same identity.
- Task rows share one collection surface. List and board keep distinct
  structures; advanced tag filters and saved views open when needed.
- Getting-started guidance follows the task collection, keeping the composer
  and current work ahead of instructions. No example tasks are inserted into
  a visitor's account or device by the redesign.

## Behavior and accessibility

Task IDs, handlers, permissions, pagination, conflict recovery and server-wide
counts retain their contracts. The collection title follows the selected
filter. The date uses the device calendar and refreshes when the tab becomes
visible. Signed-in greetings no longer repeat the account email in the header.

Light/dark themes share geometry, respect the OS until a preference is saved,
and react to subsequent OS changes. The reset and 404 pages share the palette.
Keyboard shortcuts, focus traps, reduced-motion handling, live announcements
and the enlarged checkbox hit area remain supported.

## Verification

The existing Chromium suites cover guest WASM tasks, signed-in list/board,
editing, discussions, notifications, templates, saved views and ownership
flows. Responsive checks cover 320, 390, 768 and 1440 pixels in both themes.
`src/main.zig` now serves WOFF2 with `font/woff2` under the existing CSP.

Run `./scripts/check.sh` and the isolated integration harness described in
README.md. Recovery-specific checks additionally use `RUN_RECOVERY_UI=1`.
The dated security audit records the final run and unresolved findings.

No new runtime JavaScript dependency, external font request, schema migration
or production configuration change is required. Stamp assets after building
with `./scripts/stamp-assets.sh` before releasing the app.
