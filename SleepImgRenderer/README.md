# SleepImgRenderer

Module độc lập xử lý ảnh Sleep Screen cho Tàng Thư.

## Files
- `renderer.js`: browser-side image processing and BMP encoder.
- `calendar-renderer.js`: browser-side calendar/book/owner screen composer; receives explicit data.
- `device-profiles.json`: verified/reference device profiles.
- `tests/`: BMP encoder and calendar data-model tests.

## Separation of responsibilities
- `SleepScreenData/` prepares date/countdown/weather data.
- `SleepImgRenderer/` only renders supplied data to the device profile and encodes BMP.
- Data retrieval, cache storage, lunar calculation, book lookup and Drive upload are not performed by the renderer.

## Image-to-BMP test
```bash
node --experimental-default-type=module SleepImgRenderer/tests/renderer.test.mjs
```

## Calendar model test
```bash
node --experimental-default-type=module SleepImgRenderer/tests/calendar-renderer.test.mjs
```

## Calendar renderer
`calendar-renderer.js` composes date, optional weather/countdown, book cover, reading progress and optional owner information. Preview is decoded from the generated BMP, so it reflects the encoded pixel values.

The renderer expects `date` (day, month, year, ISO weekday 1=Monday..7=Sunday) and optional `date.lunar`. Weather, countdown, book and owner are explicit inputs. See `examples/calendar-data.example.json` for the input shape.
