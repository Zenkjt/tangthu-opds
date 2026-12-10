# Sleep Screen Renderer — Font & Weather Checkpoint

## Scope
- Standardize calendar rendering typography on Ubuntu.
- Use Open-Meteo WMO weather codes as the canonical weather-icon input.
- No changes to reading progress, book cover handling, BMP encoding, profile geometry, or layout dimensions.

## Font
- Calendar renderer now requests Ubuntu weights 400/500/600/700/800 from Google Fonts.
- `ensureCalendarFonts()` loads the stylesheet and waits for regular/bold faces before drawing, preventing Canvas from silently rasterizing with a fallback font.
- Fallback remains Noto Sans/sans-serif if font loading is unavailable.
- This is a network-hosted font in this checkpoint, not a vendored font binary. Self-hosting can be done in the website integration stage if offline rendering is required.
- Ubuntu Font Licence 1.0 permits embedding/redistribution subject to including the licence. Reference: https://github.com/google/fonts/tree/main/ufl/ubuntu

## Weather icons
- `weather.js` now returns `weatherCode` alongside the Vietnamese condition.
- Calendar model preserves `weatherCode`.
- Icon selection uses WMO code groups: clear, partly cloudy, fog, cloud, rain/drizzle/showers, snow, and thunderstorm.
- Legacy condition-text fallback remains for older callers without `weatherCode`.

## Validation
- Calendar model test checks WMO code preservation.
- Weather adapter test checks WMO code, description, measurements and stale-cache preservation.
- Browser screenshot/visual validation on actual X4 profile remains a separate acceptance step.
