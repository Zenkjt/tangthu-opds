# Checkpoint — Note Typography and Default Cover v2

Date: 2026-12-10
Repository: `Zenkjt/tangthu-opds`, branch `main`

## Changes
- Increased note font from 13 px to 16 px.
- Vertically centered the wrapped note text within the remaining lower information-panel area, below the horizontal divider.
- Replaced the first default cover artwork with a new opaque RGB PNG inspired by the user's geometric BOOK COVER mockup:
  - dark upper field with high-contrast BOOK / COVER title;
  - angular gray geometric bands;
  - light central field and a bottom imprint.
- PNG is fully opaque (RGB, no alpha channel), so it remains a solid cover against the light-gray cover panel and survives grayscale/4-bit BMP conversion.

## Files
- `SleepImgRenderer/calendar-renderer.js`
- `SleepImgRenderer/assets/default-story-cover.png`
- `SleepImgRenderer/tests/calendar-renderer.test.mjs`
- `SleepImgRenderer/CHECKPOINT-NOTE-COVER-V2.md`

## Validation
- Confirmed default cover PNG is RGB (opaque), 360x520.
- Calendar model test passes; browser BMP visual check remains pending.
