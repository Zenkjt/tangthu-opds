import assert from "node:assert/strict";
import { buildCalendarModel, CALENDAR_LAYOUT_DEFAULTS } from "../calendar-renderer.js";

const model = buildCalendarModel({
  date: { day: 4, month: 9, year: 2026, weekday: 5, lunar: { day: 23, month: 7 } },
  weather: { city: "Hà Nội", weatherCode: 61, low: 26, high: 33, humidity: 60, condition: "Mưa nhẹ" },
  countdown: { days: 52, label: "đến Tết Âm lịch" },
  book: { title: "The Hitchhiker’s Guide to the Galaxy", author: "Douglas Adams", progressBasisPoints: 6200, currentPage: 173, totalPages: 278 },
  note: "Máy đọc sách của bs Phương 0843191075",
  owner: { name: "Chủ sở hữu", phone: "0123456789", email: "owner@example.com" }
});
assert.equal(model.date.day, 4);
assert.equal(model.date.month, 9);
assert.equal(model.date.weekday, "THỨ SÁU");
assert.equal(model.date.lunarDay, 23);
assert.equal(model.weather.city, "Hà Nội");
assert.equal(model.weather.weatherCode, 61);
assert.equal(model.countdown.days, 52);
assert.equal(model.book.progress, 62);
assert.deepEqual(model.book.pages, { current: 173, total: 278 });
assert.equal(model.note, "Máy đọc sách của bs Phương 0843191075");
assert.equal(CALENDAR_LAYOUT_DEFAULTS.calendarHeight, 350);
assert.equal(CALENDAR_LAYOUT_DEFAULTS.panelTop, 362);
assert.equal(CALENDAR_LAYOUT_DEFAULTS.panelHeight, 428);
assert.equal(CALENDAR_LAYOUT_DEFAULTS.panelTop + CALENDAR_LAYOUT_DEFAULTS.panelHeight, 790);
assert.equal(CALENDAR_LAYOUT_DEFAULTS.headerHeight, 33);
const fallbackNote = buildCalendarModel({ date: { day: 1, month: 1, year: 2027, weekday: 5 } });
assert.equal(fallbackNote.note, "Máy đọc sách của bs Phương 0843191075");
const customNote = buildCalendarModel({ date: { day: 1, month: 1, year: 2027, weekday: 5 }, note: { text: "Ghi chú riêng" } });
assert.equal(customNote.note, "Ghi chú riêng");
const disabled = buildCalendarModel({ date: { day: 1, month: 1, year: 2027, weekday: 5 }, weather: { enabled: false }, countdown: { enabled: false }, owner: { enabled: false }, book: { progressBasisPoints: 4567 } });
assert.equal(disabled.weather, null);
assert.equal(disabled.countdown, null);
assert.equal(disabled.owner, null);
assert.equal(disabled.book.progress, 46);
assert.equal(disabled.date.lunarDay, null);
assert.throws(() => buildCalendarModel({ date: { day: 32, month: 1, year: 2026, weekday: 1 } }), /date.day/);
assert.throws(() => buildCalendarModel({ date: { day: 1, month: 13, year: 2026, weekday: 1 } }), /date.month/);
console.log("PASS: Calendar model, editable note, compact typography, and X4 panel geometry.");

const emptyNote = buildCalendarModel({ date: { day: 1, month: 1, year: 2027, weekday: 5 }, note: "   " });
assert.equal(emptyNote.note, "Máy đọc sách của bs Phương 0843191075");

assert.equal(CALENDAR_LAYOUT_DEFAULTS.noteSize, 16);
