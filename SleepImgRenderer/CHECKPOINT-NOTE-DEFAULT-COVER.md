# Checkpoint — Sleep Screen Note and Default Cover

Date: 2026-12-10
Repository: `Zenkjt/tangthu-opds`, branch `main`

## Changes
- Removed the note border box and the `GHI CHÚ` label.
- Added only a horizontal divider below page/progress information; note text is rendered beneath it.
- Empty or whitespace-only note values fall back to `Máy đọc sách của bs Phương 0843191075`.
- Added `SleepImgRenderer/assets/default-story-cover.png`, a grayscale decorative fallback cover titled `Truyện`.
- A valid supplied book cover always takes precedence. If it is absent or fails image decoding, the renderer loads the bundled default cover.
- The cover is fitted inside the existing reading-cover panel; the surrounding panel is filled light gray.

## Files
- `SleepImgRenderer/calendar-renderer.js`
- `SleepImgRenderer/assets/default-story-cover.png`
- `SleepImgRenderer/tests/calendar-renderer.test.mjs`
- `SleepImgRenderer/CHECKPOINT-NOTE-DEFAULT-COVER.md`

## Validation
- Model tests cover default, custom, and blank note values.
- Browser rendering and final BMP visual validation remain pending after commit.
