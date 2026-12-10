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
