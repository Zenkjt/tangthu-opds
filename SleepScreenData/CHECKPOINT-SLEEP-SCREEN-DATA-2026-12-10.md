# Checkpoint — Sleep Screen Data Layer v1

Date: 2026-12-10
Repository: `Zenkjt/tangthu-opds`, branch `main`

## Scope
Introduce independent data adapters under `SleepScreenData/`. Renderer remains presentation-only and receives explicit normalized values.

## Countdown decision (locked)
1. If one or more user-declared personal events are upcoming, choose the nearest upcoming event.
2. If there is no upcoming personal event, target 31 December of the current Gregorian year and label it `đến hết năm`.
3. Use `Asia/Ho_Chi_Minh` by default.
4. Count calendar-date difference; today is not counted. An event today is `0 ngày`.
5. After local midnight crossing into a new year, the default target rolls to 31 December of that new year.
6. Support one-off dates and optional annual recurrence (`recurrence: yearly`).

## Weather decision
- Use Open-Meteo Forecast API; no API key.
- Request current temperature, relative humidity and weather code, plus today's high/low.
- Normalize weather codes to Vietnamese descriptions.
- Cache storage/expiry belongs to caller. On fetch failure, return caller-supplied cached value with `stale: true`; without cache, throw and let caller hide the section.
- Coordinates and city are supplied by configuration; no location inference or geolocation permission is requested.

## Boundaries
- No integration with the Sleep Screen UI, Apps Script, Drive upload, or CrossPoint firmware in this checkpoint.
- No lunar calculation here; existing `x4-calendar-tool` remains the source for lunar date data.
- No live weather is embedded in preview assets; preview values are illustrative only.

## Tests
Countdown tests cover nearest event, no-event year-end fallback, same-day event, year rollover, annual recurrence and invalid dates. Weather tests cover normalization, stale-cache fallback and invalid coordinates.
