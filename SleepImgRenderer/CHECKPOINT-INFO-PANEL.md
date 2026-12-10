# Checkpoint — Sleep Screen Information Panel Layout

Date: 2026-12-10
Repository: `Zenkjt/tangthu-opds`, branch `main`
Module: `SleepImgRenderer/`

## Changes
- Renamed the right lower panel heading from `THÔNG TIN SÁCH` to `THÔNG TIN`.
- Reduced book title typography from 24 px / weight 800 to 19 px / weight 700.
- Reduced author typography to 16 px / weight 400.
- Moved reading progress lower into a stable metadata area so title/author line wrapping cannot collide with it.
- Kept page count below the progress bar.
- Added a dedicated bordered `GHI CHÚ` area below progress/page count.
- Added `data.note` (string or `{text}`) to the renderer data contract. Until the website exposes user editing, the default note is `Máy đọc sách của bs Phương 0843191075`.
- Existing owner data remains accepted for backward compatibility; the new note is rendered in its own dedicated area.

## Layout constraints
- X4 reference profile remains 480x800.
- Calendar panel remains 350 px high.
- Lower panels remain at y=362 with height 428; bottom edge remains y=790.
- No change to BMP encoder, weather icons, fonts, or cover rendering.

## Validation
- Calendar model tests cover default and custom note values and existing date/progress normalization.
- Browser BMP screenshot validation remains required after committing.
