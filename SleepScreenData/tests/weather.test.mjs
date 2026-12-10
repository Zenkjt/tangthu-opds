import assert from "node:assert/strict";
import { fetchWeather } from "../weather.js";

const payload = {
  current: { time: "2026-12-10T20:00", temperature_2m: 22.4, relative_humidity_2m: 71, weather_code: 61 },
  daily: { temperature_2m_max: [25.2], temperature_2m_min: [18.6] }
};
const result = await fetchWeather({
  latitude: 21.0285, longitude: 105.8542, city: "Hà Nội",
  fetchImpl: async (url) => {
    assert.match(url, /weather_code/);
    return { ok: true, json: async () => payload };
  }
});
assert.equal(result.weatherCode, 61);
assert.equal(result.condition, "Mưa nhẹ");
assert.equal(result.temperature, 22);
assert.equal(result.high, 25);
assert.equal(result.low, 19);
assert.equal(result.humidity, 71);
assert.equal(result.stale, false);
const cached = await fetchWeather({
  latitude: 21.0285, longitude: 105.8542, cachedValue: result,
  fetchImpl: async () => { throw new Error("offline"); }
});
assert.equal(cached.weatherCode, 61);
assert.equal(cached.stale, true);
console.log("PASS: Open-Meteo weatherCode normalization and stale cache.");
