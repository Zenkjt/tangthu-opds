# Checkpoint — Sleep Screen Image-to-BMP

Date: 2026-12-10
Repository target: `Zenkjt/tangthu-opds`, branch `main`

## Scope delivered

This pass implements only function 1: convert an uploaded image (`File`/`Blob`) into `sleep.bmp` for the X4 reference profile. Calendar Screen is deliberately not included in this pass.

## X4 reference profile

Read from the current repository sample `docs/assets/sleep-screen/sleep.bmp`:

- Width: 480 px
- Height: 800 px
- BMP: Windows BITMAPINFOHEADER (40 bytes), BI_RGB
- Bit depth: 4 bpp
- Pixel offset: 70 bytes
- Palette entries: 4 grayscale values: 0, 85, 170, 255
- Row order: bottom-up (positive BMP height)

Reference Git blob: `cd951cdd2eea451d2850f5b6bbd2e93cbd8bbb03`.

This profile is grounded in the repository sample file, not a claim that all X4 firmware builds require identical BMP parameters. Validate on physical X4 before production rollout.

## Renderer behavior

- Input `File`/`Blob`; EXIF orientation via `createImageBitmap`.
- `cover` or `contain` fit, configurable background.
- Grayscale, contrast and brightness adjustments.
- Palette quantization with optional Floyd–Steinberg dithering.
- BMP encoder supports 1/4/8/24 bpp and variable palette lengths.
- Preview is generated from the same quantized pixel result as the BMP, avoiding preview/output mismatch.
- Pure browser-side processing; no upload, Drive, API or storage behavior.

## Files

- `SleepImgRenderer/renderer.js`
- `SleepImgRenderer/device-profiles.json`
- `SleepImgRenderer/tests/renderer.test.mjs`

## Validation

Run:

```bash
node --experimental-default-type=module SleepImgRenderer/tests/renderer.test.mjs
```

Expected: `PASS: BMP 1/4/8/24-bit; row padding; variable palettes; X4 reference profile.`

## Next

After this image conversion pass is committed and tested on X4, implement the independent Calendar Renderer. Do not mix calendar layout/data fetching into this image-to-BMP module.
