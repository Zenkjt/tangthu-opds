import assert from 'node:assert/strict';
import { fetchWeather } from '../weather.js';
const payload = { current: { temperature_2m: 24.4, relative_humidity_2m: 72, weather_code: 2, time: '2026-12-10T11:00' }, daily: { temperature_2m_max: [27.8], temperature_2m_min: [19.2] } };
const live = await fetchWeather({ latitude: 21.0285, longitude: 105.8542, city: 'Hà Nội', fetchImpl: async url => ({ ok: true, json: async () => payload, url }) });
assert.deepEqual([live.temperature, live.high, live.low, live.humidity, live.condition, live.stale], [24, 28, 19, 72, 'Có mây', false]);
const stale = await fetchWeather({ latitude: 21, longitude: 105, cachedValue: live, fetchImpl: async () => { throw new Error('offline'); } });
assert.equal(stale.stale, true);
await assert.rejects(() => fetchWeather({ latitude: 200, longitude: 105 }), /hợp lệ/);
console.log('PASS weather adapter');
