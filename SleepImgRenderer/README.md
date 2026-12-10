# SleepImgRenderer

Module độc lập xử lý ảnh Sleep Screen cho Tàng Thư.

## Files
- `renderer.js`: browser-side image processing and BMP encoder.
- `calendar-renderer.js`: browser-side calendar/book/owner screen composer; receives explicit data.
- `preview.js`: reusable preview component for both renderers.
- `preview.html` / `preview.css`: standalone preview harness and responsive styling.
- `device-profiles.json`: verified/reference device profiles.
- `tests/`: BMP encoder and calendar data-model tests.

## Separation of responsibilities
- `SleepScreenData/` prepares date/countdown/weather data.
- `SleepImgRenderer/` only renders supplied data to the device profile and encodes BMP.
- Data retrieval, cache storage, lunar calculation, book lookup and Drive upload are not performed by the renderer or preview.

## Image-to-BMP test
```bash
node --experimental-default-type=module SleepImgRenderer/tests/renderer.test.mjs
```

## Calendar model test
```bash
node --experimental-default-type=module SleepImgRenderer/tests/calendar-renderer.test.mjs
```

## Preview
Open `preview.html` from an HTTP-served checkout for the standalone preview.
For embedding in the Tàng Thư website, import `mountSleepScreenPreview` from
`preview.js` and mount it into a page container. Pass live `calendarData` and
the selected verified `profile` as options. See `PREVIEW.md`.

The preview calls the existing renderers and displays the image decoded from
the generated BMP. It does not maintain a separate rendering pipeline.
