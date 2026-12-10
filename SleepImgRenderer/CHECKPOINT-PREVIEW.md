# Checkpoint — Reusable Sleep Screen Preview

Date: 2026-12-10

## Decision implemented
- Preview is a reusable browser module, not a throwaway test page.
- Calendar and image modes call the existing `calendar-renderer.js` and `renderer.js`.
- Preview displays pixels decoded from the generated BMP, not the pre-encoded canvas.
- The component accepts live `calendarData` and a verified `profile` from a future website integration.
- The standalone `preview.html` is a test harness; the website can mount `preview.js` into its own page.
- Responsive layout places controls beside the preview on desktop and stacks them on narrow screens.

## Files
- `preview.js`: reusable mount/destroy component.
- `preview.html`: standalone browser harness.
- `preview.css`: responsive component styling.
- `PREVIEW.md`: local run and website embedding instructions.

## Scope boundary
This patch does not add website routing, user authentication, data fetching, Drive upload,
calendar data generation, or CrossPoint device transfer. Those belong to later integration work.

## Validation
Static syntax and module-level checks should be run after committing. Browser rendering still
requires opening `preview.html` from an HTTP-served checkout and checking both modes.
