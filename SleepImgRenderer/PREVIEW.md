# Sleep Screen Preview

A standalone, embeddable browser preview for the Sleep Screen renderers.

## Run locally

Serve the repository over HTTP (ES modules and JSON module imports are used), then open:

`SleepImgRenderer/preview.html`

Do not open the file directly with `file://`.

## Reuse inside the Tàng Thư website

Import `mountSleepScreenPreview` and mount it in any page container:

```js
import { mountSleepScreenPreview } from "./SleepImgRenderer/preview.js";

const preview = mountSleepScreenPreview(
  document.querySelector("#sleep-preview"),
  {
    // Optional: pass the live calendar model and/or a verified device profile.
    calendarData: liveCalendarData,
    profile: verifiedDeviceProfile
  }
);

// When the page/component is removed:
preview.destroy();
```

The component calls `renderCalendarScreen()` or `renderSleepImage()` directly.
It does not contain a second rendering implementation. The displayed image is
decoded from the generated BMP, so it reflects the actual encoded output.

## Included controls

- Calendar mode: book title, author, progress and cover image.
- Image mode: source image, cover/contain, contrast, brightness and dithering.
- BMP download (`sleep.bmp`).
- Responsive layout: controls and preview side-by-side on desktop, stacked on mobile.

The default profile is the X4 reference profile in `device-profiles.json`.
The default calendar data is demonstration data only; website integration should
pass the current user's data through `calendarData`.
