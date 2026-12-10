/** Countdown rules for Tàng Thư Sleep Screen. Calendar dates use Asia/Ho_Chi_Minh. */
export const DEFAULT_TIME_ZONE = "Asia/Ho_Chi_Minh";

function localDateParts(now, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const get = type => parts.find(part => part.type === type)?.value;
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")) };
}

function parseDate(value, label = "date") {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} phải có định dạng YYYY-MM-DD.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`${label} không phải ngày hợp lệ.`);
  }
  return date;
}

const dayNumber = date => Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000);
const toIso = date => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;

function nextOccurrence(event, today) {
  const original = parseDate(event.date, `events[].date`);
  if (event.recurrence !== "yearly") return original;
  let candidate = new Date(Date.UTC(today.year, original.getUTCMonth(), original.getUTCDate()));
  // Feb 29 is observed on Feb 28 in non-leap years.
  if (candidate.getUTCMonth() !== original.getUTCMonth()) candidate = new Date(Date.UTC(today.year, 2, 0));
  if (dayNumber(candidate) < dayNumber(today.date)) {
    candidate = new Date(Date.UTC(today.year + 1, original.getUTCMonth(), original.getUTCDate()));
    if (candidate.getUTCMonth() !== original.getUTCMonth()) candidate = new Date(Date.UTC(today.year + 1, 2, 0));
  }
  return candidate;
}

/**
 * Returns the nearest upcoming personal event, otherwise the last day of this year.
 * Event shape: { date: 'YYYY-MM-DD', label: '...', recurrence?: 'yearly' }.
 * The day count is a date difference; today is not counted as a remaining day.
 */
export function getCountdown({ events = [], now = new Date(), timeZone = DEFAULT_TIME_ZONE } = {}) {
  if (!Array.isArray(events)) throw new Error("events phải là một mảng.");
  const parts = localDateParts(now, timeZone);
  const today = { ...parts, date: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)) };
  const candidates = events.map((event, index) => {
    if (!event || typeof event.label !== "string" || !event.label.trim()) {
      throw new Error(`events[${index}].label không hợp lệ.`);
    }
    if (event.recurrence != null && event.recurrence !== "yearly") {
      throw new Error(`events[${index}].recurrence chỉ hỗ trợ yearly.`);
    }
    const date = nextOccurrence(event, today);
    return { date, label: event.label.trim(), source: "personal-event" };
  }).filter(item => dayNumber(item.date) >= dayNumber(today.date));

  let target;
  if (candidates.length) {
    candidates.sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
    target = candidates[0];
  } else {
    target = {
      date: new Date(Date.UTC(parts.year, 11, 31)),
      label: "đến hết năm",
      source: "year-end"
    };
  }
  return {
    days: dayNumber(target.date) - dayNumber(today.date),
    label: target.label.startsWith("đến ") ? target.label : `đến ${target.label}`,
    targetDate: toIso(target.date),
    source: target.source,
    timeZone
  };
}
