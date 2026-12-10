/** Open-Meteo weather adapter. No API key; cache ownership stays with the caller. */
export const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";

const WEATHER_CODES = new Map([
  [0, "Trời quang"], [1, "Ít mây"], [2, "Có mây"], [3, "Nhiều mây"],
  [45, "Sương mù"], [48, "Sương mù đóng băng"], [51, "Mưa phùn nhẹ"],
  [53, "Mưa phùn"], [55, "Mưa phùn dày"], [56, "Mưa phùn đóng băng"],
  [57, "Mưa phùn đóng băng dày"], [61, "Mưa nhẹ"], [63, "Mưa vừa"],
  [65, "Mưa to"], [66, "Mưa đóng băng nhẹ"], [67, "Mưa đóng băng to"],
  [71, "Tuyết nhẹ"], [73, "Tuyết vừa"], [75, "Tuyết dày"], [77, "Mưa tuyết"],
  [80, "Mưa rào nhẹ"], [81, "Mưa rào vừa"], [82, "Mưa rào mạnh"],
  [85, "Mưa tuyết rào nhẹ"], [86, "Mưa tuyết rào mạnh"],
  [95, "Dông"], [96, "Dông, mưa đá nhẹ"], [99, "Dông, mưa đá mạnh"]
]);

function normalizePayload(payload, city, stale = false) {
  const current = payload?.current;
  const daily = payload?.daily;
  if (!current || !daily) throw new Error("Open-Meteo trả về dữ liệu không đầy đủ.");
  const code = Number(current.weather_code);
  return {
    city: String(city || "").trim(),
    condition: WEATHER_CODES.get(code) || "Thời tiết biến đổi",
    temperature: Number.isFinite(current.temperature_2m) ? Math.round(current.temperature_2m) : null,
    high: Number.isFinite(daily.temperature_2m_max?.[0]) ? Math.round(daily.temperature_2m_max[0]) : null,
    low: Number.isFinite(daily.temperature_2m_min?.[0]) ? Math.round(daily.temperature_2m_min[0]) : null,
    humidity: Number.isFinite(current.relative_humidity_2m) ? Math.round(current.relative_humidity_2m) : null,
    stale,
    observedAt: current.time || null,
    provider: "open-meteo"
  };
}

/**
 * fetchWeather({ latitude, longitude, city, timeZone?, cachedValue?, fetchImpl? })
 * On network/API failure returns the supplied cachedValue marked stale; without
 * cache it rethrows so callers can decide whether to hide the weather section.
 */
export async function fetchWeather({
  latitude, longitude, city = "", timeZone = "Asia/Ho_Chi_Minh",
  cachedValue = null, fetchImpl = globalThis.fetch
} = {}) {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error("Cần latitude/longitude hợp lệ để lấy thời tiết.");
  }
  if (typeof fetchImpl !== "function") throw new Error("Không có fetch implementation.");
  const url = new URL(OPEN_METEO_URL);
  url.search = new URLSearchParams({
    latitude: String(latitude), longitude: String(longitude),
    current: "temperature_2m,relative_humidity_2m,weather_code",
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: timeZone, forecast_days: "1"
  }).toString();
  try {
    const response = await fetchImpl(url.toString(), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}.`);
    return normalizePayload(await response.json(), city, false);
  } catch (error) {
    if (cachedValue && typeof cachedValue === "object") {
      return { ...cachedValue, stale: true, staleReason: String(error?.message || error) };
    }
    throw error;
  }
}
