# SleepScreenData

Lớp chuẩn bị dữ liệu cho Sleep Screen. Không phụ thuộc Canvas/BMP và không ghi dữ liệu lên Google Drive.

## Modules
- `countdown.js`: chọn sự kiện cá nhân gần nhất; nếu không có sự kiện sắp tới thì đếm đến 31/12 của năm hiện tại.
- `weather.js`: lấy thời tiết hiện tại và nhiệt độ cao/thấp trong ngày từ Open-Meteo; hỗ trợ nhận cache từ caller để fallback khi mất mạng.

## Countdown contract
```js
import { getCountdown } from './countdown.js';
const countdown = getCountdown({
  events: [
    { date: '2027-03-20', label: 'Ngày kỷ niệm' },
    { date: '2000-12-25', label: 'Giáng sinh', recurrence: 'yearly' }
  ]
});
// { days, label, targetDate, source, timeZone }
```
- Múi giờ mặc định: `Asia/Ho_Chi_Minh`.
- `days` là hiệu số ngày lịch, không tính hôm nay.
- Sự kiện cùng ngày hiển thị `0 ngày`.
- Chỉ hỗ trợ sự kiện một lần (`date`) và lặp hằng năm (`recurrence: 'yearly'`).
- Nếu không có sự kiện tương lai, đích là 31/12 năm hiện tại; tự chuyển sang năm mới khi qua ngày 31/12.

## Weather contract
```js
import { fetchWeather } from './weather.js';
const weather = await fetchWeather({
  latitude: 21.0285,
  longitude: 105.8542,
  city: 'Hà Nội',
  cachedValue: previousWeather // optional, owned/stored by caller
});
```
Trả về `city`, `condition`, `temperature`, `high`, `low`, `humidity`, `stale`, `observedAt`, `provider`. Không có API key. Không tự lưu cache; caller quyết định lưu ở đâu và thời hạn bao lâu.

## Tests
```bash
node --experimental-default-type=module SleepScreenData/tests/countdown.test.mjs
node --experimental-default-type=module SleepScreenData/tests/weather.test.mjs
```
