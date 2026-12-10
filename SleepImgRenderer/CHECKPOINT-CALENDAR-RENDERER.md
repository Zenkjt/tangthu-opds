# Checkpoint — Calendar Renderer v1

Date: 2026-12-10
Repository: `Zenkjt/tangthu-opds`, branch `main`
Module: `SleepImgRenderer/`

## Scope
Added a second, independent rendering path: structured calendar/book/owner data
is composed into a 480x800 canvas and encoded as the X4 reference BMP using the
existing shared encoder. The image-upload renderer remains unchanged.

## Layout
- Monochrome rounded calendar frame.
- Weather on the left and event countdown on the right, each limited to two lines.
- Large Gregorian day, month, weekday and optional lunar date.
- Two lower panels: book cover and book information.
- Reading progress and page count only appear when supplied.
- Optional owner information.
- No bottom navigation menu; it is not part of the sleep image.
- Layout/font/color values can be overridden through `options.layout`.

## Data contract
`date` is required: day, month, year, weekday (ISO 1=Monday ... 7=Sunday, matching x4-calendar-tool), optional lunar day/month.
Weather, countdown, book and owner are optional explicit inputs.
`progressBasisPoints` converts to percent; page count is never inferred.
Weather/lunar calculations and remote data retrieval are outside this renderer.

## Preview
The preview is decoded from the generated BMP Blob, so it represents the encoded
BMP rather than the pre-quantized canvas.

## Tests
`tests/calendar-renderer.test.mjs` validates model normalization, optional
sections, Vietnamese weekday labels, progress basis points and invalid dates.
Browser canvas/image decoding still requires browser-level visual testing.
