# Sleep Screen — Bokerlam font checkpoint

## Decision
- Replace the remote Google Fonts Ubuntu dependency with the supplied Bokerlam font files bundled locally.
- Store font binaries under `SleepImgRenderer/assets/fonts/`.
- Register regular, bold and italic faces with `@font-face`; resolve URLs relative to `calendar-renderer.js` so the renderer works from the repository's served asset path.
- Wait for the actual Vietnamese weekday sample (`THỨ NĂM · THÁNG 12 · Âm lịch`) to load before drawing Canvas text.
- Use the real Bokerlam Bold face at weight 700 for the weekday instead of requesting synthetic weight 800.

## Files
- `assets/fonts/Bokerlam-Regular.ttf`
- `assets/fonts/Bokerlam-Bold.ttf`
- `assets/fonts/Bokerlam-Italic.ttf`
- `calendar-renderer.js`

## Font coverage check
The supplied three TTFs contain all tested Vietnamese precomposed characters, including `Ứ`, `Ữ`, `Ự`, `Ư`, `Ă`, `Â`, `Đ` and the common tone-marked vowel set. Font internal family name is `Bokerlam` (the archive was named `Bookerlam.zip`).

## Notes
- Font binaries are included exactly as supplied; no glyph outlines were modified.
- The archive did not include a licence file. Confirm the font's redistribution terms before publishing these binaries in a public repository/site.
- Browser rendering should be visually checked at the actual 480×800 X4 BMP output. This patch does not alter layout dimensions, BMP encoding, weather icons, reading progress or book-cover handling.
