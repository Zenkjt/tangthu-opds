/**
 * Tàng Thư Sleep Screen — Calendar Screen renderer for X4.
 *
 * This module composes a calendar/book/owner screen on a browser Canvas,
 * then delegates final BMP encoding to the shared image renderer.
 * It does not fetch weather, calculate lunar dates, or access book services:
 * callers must pass verified data explicitly.
 */

import { encodeBmp, assertProfile } from "./renderer.js";

// Matches x4-calendar-tool: ISO weekday, Monday=1 ... Sunday=7.
const WEEKDAYS = [
  "THỨ HAI", "THỨ BA", "THỨ TƯ", "THỨ NĂM",
  "THỨ SÁU", "THỨ BẢY", "CHỦ NHẬT"
];

const MONTHS = [
  "THÁNG 1", "THÁNG 2", "THÁNG 3", "THÁNG 4",
  "THÁNG 5", "THÁNG 6", "THÁNG 7", "THÁNG 8",
  "THÁNG 9", "THÁNG 10", "THÁNG 11", "THÁNG 12"
];

const DEFAULT_LAYOUT = {
  margin: 5,
  gap: 5,
  calendarHeight: 338,
  panelTop: 350,
  panelHeight: 440,
  panelGap: 5,
  headerHeight: 33,
  innerPadding: 10,
  borderWidth: 1.5,
  radius: 6,
  colors: { ink: 0, paper: 255, muted: 85, light: 220 },
  fonts: {
    regular: 'Arial, "Noto Sans", sans-serif',
    bold: 'Arial, "Noto Sans", sans-serif'
  }
};

function requireInteger(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} phải là số nguyên từ ${min} đến ${max}.`);
  }
}

function cleanText(value, max = 160) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function buildCalendarModel(data) {
  if (!data || typeof data !== "object") throw new Error("Thiếu dữ liệu Calendar Screen.");
  const date = data.date || {};
  requireInteger(date.day, "date.day", 1, 31);
  requireInteger(date.month, "date.month", 1, 12);
  requireInteger(date.year, "date.year", 1900, 2200);
  requireInteger(date.weekday, "date.weekday", 1, 7);

  const lunar = date.lunar || {};
  if (lunar.day != null) requireInteger(lunar.day, "date.lunar.day", 1, 30);
  if (lunar.month != null) requireInteger(lunar.month, "date.lunar.month", 1, 12);

  const weather = data.weather?.enabled === false ? null : data.weather;
  const countdown = data.countdown?.enabled === false ? null : data.countdown;
  const book = data.book || {};
  const owner = data.owner?.enabled === false ? null : data.owner;

  let progress = null;
  if (Number.isFinite(book.progressPercent)) {
    progress = Math.max(0, Math.min(100, Math.round(book.progressPercent)));
  } else if (Number.isFinite(book.progressBasisPoints)) {
    progress = Math.max(0, Math.min(100, Math.round(book.progressBasisPoints / 100)));
  }

  let pages = null;
  if (Number.isInteger(book.currentPage) && Number.isInteger(book.totalPages) &&
      book.currentPage >= 0 && book.totalPages > 0) {
    pages = { current: book.currentPage, total: book.totalPages };
  }

  return {
    date: {
      day: date.day,
      month: date.month,
      year: date.year,
      weekday: cleanText(date.weekdayText || WEEKDAYS[date.weekday - 1], 24),
      lunarDay: lunar.day ?? null,
      lunarMonth: lunar.month ?? null
    },
    weather: weather ? {
      city: cleanText(weather.city, 48),
      condition: cleanText(weather.condition, 40),
      temperature: Number.isFinite(weather.temperature) ? weather.temperature : null,
      high: Number.isFinite(weather.high) ? weather.high : null,
      low: Number.isFinite(weather.low) ? weather.low : null,
      humidity: Number.isFinite(weather.humidity) ? weather.humidity : null,
      stale: weather.stale === true
    } : null,
    countdown: countdown ? {
      days: Number.isInteger(countdown.days) ? countdown.days : null,
      label: cleanText(countdown.label || "đến sự kiện", 48)
    } : null,
    book: {
      title: cleanText(book.title, 120),
      author: cleanText(book.author, 100),
      progress,
      pages,
      cover: book.cover instanceof Blob ? book.cover : null
    },
    owner: owner ? {
      name: cleanText(owner.name, 72),
      phone: cleanText(owner.phone, 48),
      email: cleanText(owner.email, 72)
    } : null
  };
}

function roundedRect(ctx, x, y, w, h, r, fill, stroke, lineWidth = 1) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
  if (fill != null) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke != null) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}

function setFont(ctx, size, weight, family) {
  ctx.font = `${weight} ${size}px ${family}`;
}

function fitText(ctx, text, maxWidth, startSize, minSize, weight, family) {
  let size = startSize;
  while (size > minSize) {
    setFont(ctx, size, weight, family);
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 1;
  }
  return size;
}

function drawWeatherIcon(ctx, x, y, condition, ink) {
  const c = String(condition || "").toLowerCase();
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (/rain|drizzle|mưa/.test(c)) {
    ctx.beginPath(); ctx.arc(x + 17, y + 19, 10, Math.PI * 1.05, Math.PI * 1.95);
    ctx.arc(x + 31, y + 14, 13, Math.PI * 1.05, Math.PI * 1.95);
    ctx.arc(x + 45, y + 20, 9, Math.PI * 1.05, Math.PI * 1.95);
    ctx.lineTo(x + 8, y + 20); ctx.stroke();
    for (let i = 0; i < 3; i++) {
      ctx.beginPath(); ctx.moveTo(x + 17 + i * 13, y + 26); ctx.lineTo(x + 13 + i * 13, y + 32); ctx.stroke();
    }
  } else if (/cloud|overcast|mây|nhiều mây/.test(c)) {
    ctx.beginPath(); ctx.arc(x + 17, y + 21, 10, Math.PI * 1.05, Math.PI * 1.95);
    ctx.arc(x + 31, y + 15, 13, Math.PI * 1.05, Math.PI * 1.95);
    ctx.arc(x + 45, y + 21, 9, Math.PI * 1.05, Math.PI * 1.95);
    ctx.lineTo(x + 8, y + 21); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(x + 31, y + 17, 9, 0, Math.PI * 2); ctx.stroke();
    for (let a = 0; a < 8; a++) {
      const angle = a * Math.PI / 4;
      ctx.beginPath();
      ctx.moveTo(x + 31 + Math.cos(angle) * 14, y + 17 + Math.sin(angle) * 14);
      ctx.lineTo(x + 31 + Math.cos(angle) * 20, y + 17 + Math.sin(angle) * 20);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawHeader(ctx, model, w, layout) {
  const { ink, paper } = layout.colors;
  const leftX = 22;
  const topY = 20;
  const half = w / 2;
  if (model.weather) {
    drawWeatherIcon(ctx, leftX, topY, model.weather.condition, `rgb(${ink},${ink},${ink})`);
    const city = model.weather.stale
      ? `${model.weather.city} · dữ liệu cũ`
      : model.weather.city;
    const x = 82;
    const max = half - x - 12;
    const citySize = fitText(ctx, city || "Thời tiết", max, 19, 12, 700, layout.fonts.bold);
    setFont(ctx, citySize, 700, layout.fonts.bold);
    ctx.fillStyle = `rgb(${ink},${ink},${ink})`;
    ctx.textAlign = "left";
    ctx.fillText(city || "Thời tiết", x, 39, max);
    const weatherLine = model.weather.low != null && model.weather.high != null
      ? `${model.weather.low}–${model.weather.high}°C${model.weather.humidity != null ? ` · ${model.weather.humidity}%` : ""}`
      : model.weather.temperature != null
        ? `${model.weather.temperature}°C${model.weather.humidity != null ? ` · ${model.weather.humidity}%` : ""}`
        : model.weather.stale ? "Dữ liệu thời tiết đã cũ" : "Chưa có dữ liệu";
    setFont(ctx, 15, 600, layout.fonts.regular);
    ctx.fillText(weatherLine, x, 61, max);
  }

  if (model.countdown) {
    const right = w - 22;
    const max = half - 18;
    const line1 = model.countdown.days == null ? "" : `${model.countdown.days} ngày`;
    setFont(ctx, fitText(ctx, line1, max, 23, 15, 700, layout.fonts.bold), 700, layout.fonts.bold);
    ctx.fillStyle = `rgb(${ink},${ink},${ink})`;
    ctx.textAlign = "right";
    ctx.fillText(line1, right, 38, max);
    const label = model.countdown.label;
    setFont(ctx, fitText(ctx, label, max, 15, 10, 600, layout.fonts.regular), 600, layout.fonts.regular);
    ctx.fillText(label, right, 61, max);
  }
}

function drawCalendarPanel(ctx, model, w, y, layout) {
  const { ink, paper } = layout.colors;
  const x = layout.margin;
  const h = layout.calendarHeight;
  roundedRect(ctx, x, y, w - x * 2, h, layout.radius, null, `rgb(${ink},${ink},${ink})`, layout.borderWidth);
  drawHeader(ctx, model, w, layout);

  const month = MONTHS[model.date.month - 1];
  setFont(ctx, 34, 800, layout.fonts.bold);
  ctx.fillStyle = `rgb(${ink},${ink},${ink})`;
  ctx.textAlign = "center";
  ctx.fillText(month, w / 2, y + 105);

  const dayText = String(model.date.day);
  const daySize = fitText(ctx, dayText, w - 70, 170, 120, 800, layout.fonts.bold);
  setFont(ctx, daySize, 800, layout.fonts.bold);
  ctx.fillText(dayText, w / 2, y + 238);

  setFont(ctx, 34, 800, layout.fonts.bold);
  ctx.fillText(model.date.weekday, w / 2, y + 279);

  if (model.date.lunarDay != null && model.date.lunarMonth != null) {
    const lunarText = `Âm lịch: ${model.date.lunarDay} tháng ${model.date.lunarMonth}`;
    setFont(ctx, fitText(ctx, lunarText, w - 50, 24, 16, 700, layout.fonts.bold), 700, layout.fonts.bold);
    ctx.fillText(lunarText, w / 2, y + 311);
  }
}

function drawSectionTitle(ctx, x, y, w, text, layout) {
  const h = layout.headerHeight;
  ctx.fillStyle = "#000000";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#ffffff";
  setFont(ctx, 21, 800, layout.fonts.bold);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + w / 2, y + h / 2 + 1, w - 8);
  ctx.textBaseline = "alphabetic";
}

async function drawCover(ctx, cover, x, y, w, h) {
  if (!cover) return false;
  if (typeof createImageBitmap !== "function") throw new Error("Trình duyệt không hỗ trợ giải mã ảnh bìa.");
  const bitmap = await createImageBitmap(cover);
  try {
    const scale = Math.min(w / bitmap.width, h / bitmap.height);
    const dw = bitmap.width * scale;
    const dh = bitmap.height * scale;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.drawImage(bitmap, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    return true;
  } finally {
    bitmap.close?.();
  }
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) {
    let last = lines[maxLines - 1];
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

function drawBookInfo(ctx, book, owner, x, y, w, h, layout) {
  const pad = layout.innerPadding;
  const left = x + pad;
  const maxW = w - pad * 2;
  let cursor = y + 35;
  ctx.fillStyle = "#000000";
  ctx.textAlign = "left";

  if (book.title) {
    setFont(ctx, 24, 800, layout.fonts.bold);
    for (const line of wrapLines(ctx, book.title, maxW, 3)) {
      ctx.fillText(line, left, cursor + 2, maxW);
      cursor += 29;
    }
  } else {
    setFont(ctx, 18, 600, layout.fonts.regular);
    ctx.fillText("Chưa có sách đang đọc", left, cursor, maxW);
    cursor += 28;
  }

  if (book.author) {
    setFont(ctx, 18, 500, layout.fonts.regular);
    const authorLines = wrapLines(ctx, book.author, maxW, 2);
    for (const line of authorLines) {
      ctx.fillText(line, left, cursor + 1, maxW);
      cursor += 23;
    }
  }

  cursor = Math.max(cursor + 14, y + 145);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(left, cursor); ctx.lineTo(x + w - pad, cursor); ctx.stroke();
  cursor += 31;

  if (book.progress != null) {
    setFont(ctx, 17, 600, layout.fonts.regular);
    ctx.fillText("Tiến trình đọc", left, cursor);
    setFont(ctx, 17, 800, layout.fonts.bold);
    ctx.textAlign = "right";
    ctx.fillText(`${book.progress}%`, x + w - pad, cursor);
    const barY = cursor + 12;
    roundedRect(ctx, left, barY, maxW, 11, 5, "#ffffff", "#000000", 1);
    roundedRect(ctx, left, barY, Math.max(0, (maxW - 2) * book.progress / 100), 9, 4, "#000000", null);
    cursor = barY + 39;
  }

  if (book.pages) {
    setFont(ctx, 17, 700, layout.fonts.bold);
    ctx.textAlign = "center";
    ctx.fillText(`${book.pages.current} / ${book.pages.total} trang`, x + w / 2, cursor + 1, maxW);
    cursor += 28;
  }

  if (owner && (owner.name || owner.phone || owner.email)) {
    const lineY = Math.min(Math.max(cursor + 8, y + h - 62), y + h - 45);
    ctx.beginPath(); ctx.moveTo(left, lineY - 17); ctx.lineTo(x + w - pad, lineY - 17); ctx.stroke();
    const ownerLines = [owner.name, owner.phone, owner.email].filter(Boolean);
    setFont(ctx, 14, 600, layout.fonts.regular);
    ctx.textAlign = "center";
    ownerLines.slice(0, 3).forEach((line, i) => {
      ctx.fillText(line, x + w / 2, lineY + i * 17, maxW);
    });
  }
}

async function drawReadingPanels(ctx, model, w, y, layout) {
  const margin = layout.margin;
  const gap = layout.panelGap;
  const panelW = (w - margin * 2 - gap) / 2;
  const leftX = margin;
  const rightX = leftX + panelW + gap;
  const h = layout.panelHeight;
  const stroke = `rgb(${layout.colors.ink},${layout.colors.ink},${layout.colors.ink})`;

  roundedRect(ctx, leftX, y, panelW, h, layout.radius, null, stroke, layout.borderWidth);
  roundedRect(ctx, rightX, y, panelW, h, layout.radius, null, stroke, layout.borderWidth);
  drawSectionTitle(ctx, leftX, y, panelW, "ĐANG ĐỌC", layout);
  drawSectionTitle(ctx, rightX, y, panelW, "THÔNG TIN SÁCH", layout);

  const pad = 10;
  const coverX = leftX + pad;
  const coverY = y + layout.headerHeight + pad;
  const coverW = panelW - pad * 2;
  const coverH = h - layout.headerHeight - pad * 2;
  if (!await drawCover(ctx, model.book.cover, coverX, coverY, coverW, coverH)) {
    roundedRect(ctx, coverX, coverY, coverW, coverH, 2, "#ffffff", "#999999", 1);
    ctx.fillStyle = "#000000";
    ctx.textAlign = "center";
    setFont(ctx, 17, 600, layout.fonts.regular);
    ctx.fillText("Chưa có bìa sách", coverX + coverW / 2, coverY + coverH / 2, coverW - 12);
  }
  drawBookInfo(ctx, model.book, model.owner, rightX, y, panelW, h, layout);
}

async function canvasToExactPreview(bmp, width, height) {
  const bitmap = await createImageBitmap(bmp);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Không tạo được preview BMP.");
    ctx.drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close?.();
  }
}

/**
 * renderCalendarScreen(data, profile, options)
 *
 * Required data.date: {day, month, year, weekday: ISO 1..7 (Monday..Sunday)}
 * Optional date.lunar: {day, month}; weather/countdown/book/owner are explicit.
 * options.layout can override numeric layout/font settings.
 */
export async function renderCalendarScreen(data, profile, options = {}) {
  assertProfile(profile);
  const model = buildCalendarModel(data);
  const layout = {
    ...DEFAULT_LAYOUT,
    ...(options.layout || {}),
    colors: { ...DEFAULT_LAYOUT.colors, ...(options.layout?.colors || {}) },
    fonts: { ...DEFAULT_LAYOUT.fonts, ...(options.layout?.fonts || {}) }
  };

  const canvas = document.createElement("canvas");
  canvas.width = profile.width;
  canvas.height = profile.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Không khởi tạo được Canvas 2D.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  drawCalendarPanel(ctx, model, profile.width, layout.margin, layout);
  await drawReadingPanels(ctx, model, profile.width, layout.panelTop, layout);

  const pixels = ctx.getImageData(0, 0, profile.width, profile.height);
  const bmp = encodeBmp(pixels, profile, { dithering: options.dithering ?? "floyd-steinberg" });
  const preview = await canvasToExactPreview(bmp, profile.width, profile.height);

  return {
    bmp,
    preview,
    width: profile.width,
    height: profile.height,
    bitDepth: profile.bitDepth,
    byteLength: bmp.size,
    model
  };
}

export const CALENDAR_LAYOUT_DEFAULTS = Object.freeze({ ...DEFAULT_LAYOUT });
