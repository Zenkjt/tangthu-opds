# SleepImgRenderer

Module độc lập xử lý ảnh Sleep Screen cho Tàng Thư.

## Files
- `renderer.js`: browser-side image processing and BMP encoder.
- `device-profiles.json`: verified/reference device profiles.
- `tests/renderer.test.mjs`: BMP encoder tests.
- `CHECKPOINT.md`: scope, X4 reference profile and validation notes.

## Test
Run from repository root:

```bash
node --experimental-default-type=module SleepImgRenderer/tests/renderer.test.mjs
```

This module currently implements Image-to-BMP. Calendar rendering is a separate next phase and is not included here.


## Calendar Renderer

`calendar-renderer.js` composes the X4 calendar screen from explicit data and
encodes it with the shared `renderer.js` BMP encoder.

```js
import profiles from "./device-profiles.json" with { type: "json" };
import { renderCalendarScreen } from "./calendar-renderer.js";

const result = await renderCalendarScreen({
  date: {
    day: 4, month: 9, year: 2026, weekday: 5,
    lunar: { day: 23, month: 7 }
  },
  weather: {
    city: "Hà Nội", condition: "partly-cloudy",
    low: 26, high: 33, humidity: 60
  },
  countdown: { days: 52, label: "đến Tết Âm lịch" },
  book: {
    title: "The Hitchhiker’s Guide to the Galaxy",
    author: "Douglas Adams",
    progressPercent: 62,
    currentPage: 173, totalPages: 278,
    cover: coverBlob
  },
  owner: { enabled: true, name: "Tên chủ sở hữu", phone: "", email: "" }
}, profiles.profiles["x4-reference"]);

result.preview; // Canvas preview decoded from the final BMP
result.bmp;     // image/bmp Blob
```

The renderer is presentation-only. It does not fetch weather, calculate lunar
dates, retrieve book progress, or write to Drive. Missing data is not fabricated.
Calendar test:

```bash
node --experimental-default-type=module SleepImgRenderer/tests/calendar-renderer.test.mjs
```
