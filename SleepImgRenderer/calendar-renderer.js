/**
 * Tàng Thư Sleep Screen — Calendar Screen renderer for X4.
 * Uses bundled Bokerlam fonts and WMO weather codes for deterministic icons.
 */
import { encodeBmp, assertProfile } from "./renderer.js";

const WEEKDAYS = ["THỨ HAI", "THỨ BA", "THỨ TƯ", "THỨ NĂM", "THỨ SÁU", "THỨ BẢY", "CHỦ NHẬT"];
const MONTHS = ["THÁNG 1", "THÁNG 2", "THÁNG 3", "THÁNG 4", "THÁNG 5", "THÁNG 6", "THÁNG 7", "THÁNG 8", "THÁNG 9", "THÁNG 10", "THÁNG 11", "THÁNG 12"];

const DEFAULT_LAYOUT = {
  margin: 5, gap: 5, calendarHeight: 350, panelTop: 362, panelHeight: 428,
  panelGap: 5, headerHeight: 33, innerPadding: 10, borderWidth: 1.5, radius: 6,
  colors: { ink: 0, paper: 255, muted: 85, light: 220 },
  fonts: { regular: '"Bokerlam", "Noto Sans", sans-serif', bold: '"Bokerlam", "Noto Sans", sans-serif' },
  infoTitleSize: 20, bookTitleSize: 19, authorSize: 16, noteSize: 16
};

let fontLoadPromise;
export function ensureCalendarFonts() {
  if (!fontLoadPromise) {
    fontLoadPromise = (async () => {
      if (typeof document === "undefined" || !document.fonts) return false;
      const styleId = "sleep-screen-bokerlam-fonts";
      if (!document.getElementById(styleId)) {
        const style = document.createElement("style");
        style.id = styleId;
        const regular = new URL("./assets/fonts/Bokerlam-Regular.ttf", import.meta.url).href;
        const bold = new URL("./assets/fonts/Bokerlam-Bold.ttf", import.meta.url).href;
        const italic = new URL("./assets/fonts/Bokerlam-Italic.ttf", import.meta.url).href;
        style.textContent = `
          @font-face { font-family: "Bokerlam"; src: url("${regular}") format("truetype"); font-style: normal; font-weight: 400 500 600; font-display: block; }
          @font-face { font-family: "Bokerlam"; src: url("${bold}") format("truetype"); font-style: normal; font-weight: 700 900; font-display: block; }
          @font-face { font-family: "Bokerlam"; src: url("${italic}") format("truetype"); font-style: italic; font-weight: 400; font-display: block; }
        `;
        document.head.appendChild(style);
      }
      try {
        const sample = "THỨ NĂM · THÁNG 12 · Âm lịch";
        await Promise.all([
          document.fonts.load('400 16px "Bokerlam"', sample),
          document.fonts.load('700 34px "Bokerlam"', sample),
          document.fonts.load('italic 400 16px "Bokerlam"', sample)
        ]);
        return document.fonts.check('400 16px "Bokerlam"', sample) &&
          document.fonts.check('700 34px "Bokerlam"', sample);
      } catch {
        return false;
      }
    })();
  }
  return fontLoadPromise;
}

function requireInteger(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${label} phải là số nguyên từ ${min} đến ${max}.`);
}
function cleanText(value, max = 160) { return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max); }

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
  if (Number.isFinite(book.progressPercent)) progress = Math.max(0, Math.min(100, Math.round(book.progressPercent)));
  else if (Number.isFinite(book.progressBasisPoints)) progress = Math.max(0, Math.min(100, Math.round(book.progressBasisPoints / 100)));
  let pages = null;
  if (Number.isInteger(book.currentPage) && Number.isInteger(book.totalPages) && book.currentPage >= 0 && book.totalPages > 0) pages = { current: book.currentPage, total: book.totalPages };
  const weatherCode = Number.isInteger(weather?.weatherCode) ? weather.weatherCode : null;
  const noteSource = data.note?.text ?? data.note ?? "Máy đọc sách của bs Phương 0843191075";
  return {
    date: { day: date.day, month: date.month, year: date.year, weekday: cleanText(date.weekdayText || WEEKDAYS[date.weekday - 1], 24), lunarDay: lunar.day ?? null, lunarMonth: lunar.month ?? null },
    weather: weather ? {
      city: cleanText(weather.city, 48), condition: cleanText(weather.condition, 40),
      weatherCode, temperature: Number.isFinite(weather.temperature) ? weather.temperature : null,
      high: Number.isFinite(weather.high) ? weather.high : null, low: Number.isFinite(weather.low) ? weather.low : null,
      humidity: Number.isFinite(weather.humidity) ? weather.humidity : null, stale: weather.stale === true
    } : null,
    countdown: countdown ? { days: Number.isInteger(countdown.days) ? countdown.days : null, label: cleanText(countdown.label || "đến sự kiện", 48) } : null,
    book: { title: cleanText(book.title, 120), author: cleanText(book.author, 100), progress, pages, cover: book.cover instanceof Blob ? book.cover : null },
    note: cleanText(noteSource, 160) || "Máy đọc sách của bs Phương 0843191075",
    owner: owner ? { name: cleanText(owner.name, 72), phone: cleanText(owner.phone, 48), email: cleanText(owner.email, 72) } : null
  };
}

function roundedRect(ctx, x, y, w, h, r, fill, stroke, lineWidth = 1) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + rr, y); ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x + w, y + h, rr);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  if (fill != null) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke != null) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}
function setFont(ctx, size, weight, family) { ctx.font = `${weight} ${size}px ${family}`; }
function fitText(ctx, text, maxWidth, startSize, minSize, weight, family) {
  let size = startSize;
  while (size > minSize) { setFont(ctx, size, weight, family); if (ctx.measureText(text).width <= maxWidth) break; size -= 1; }
  return size;
}

function drawSun(ctx, x, y) {
  ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke();
  for (let a = 0; a < 8; a++) { const r = a * Math.PI / 4; ctx.beginPath(); ctx.moveTo(x + Math.cos(r) * 13, y + Math.sin(r) * 13); ctx.lineTo(x + Math.cos(r) * 19, y + Math.sin(r) * 19); ctx.stroke(); }
}
function drawCloud(ctx, x, y) {
  ctx.beginPath(); ctx.arc(x - 12, y + 2, 9, Math.PI * 1.05, Math.PI * 1.95); ctx.arc(x, y - 4, 12, Math.PI * 1.05, Math.PI * 1.95);
  ctx.arc(x + 13, y + 2, 9, Math.PI * 1.05, Math.PI * 1.95); ctx.lineTo(x - 21, y + 3); ctx.stroke();
}
function drawWeatherIcon(ctx, x, y, weather) {
  const code = weather.weatherCode;
  const fallback = String(weather.condition || "").toLowerCase();
  ctx.save(); ctx.strokeStyle = "#000"; ctx.fillStyle = "#fff"; ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (code === 0 || (code == null && /quang|clear|sun/.test(fallback))) {
    drawSun(ctx, x + 30, y + 19);
  } else if (code === 1 || code === 2 || (code == null && /ít mây|partly/.test(fallback))) {
    drawSun(ctx, x + 20, y + 13); drawCloud(ctx, x + 35, y + 25);
  } else if (code === 45 || code === 48 || (code == null && /sương|fog/.test(fallback))) {
    for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(x + 8, y + 12 + i * 9); ctx.lineTo(x + 54, y + 12 + i * 9); ctx.stroke(); }
  } else {
    drawCloud(ctx, x + 30, y + 19);
    if ([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(code) || (code == null && /mưa|rain|drizzle/.test(fallback))) {
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(x + 17 + i * 13, y + 28); ctx.lineTo(x + 13 + i * 13, y + 35); ctx.stroke(); }
    } else if ([71,73,75,77,85,86].includes(code) || (code == null && /tuyết|snow/.test(fallback))) {
      for (let i = 0; i < 3; i++) { const sx = x + 17 + i * 13; ctx.beginPath(); ctx.moveTo(sx, y + 28); ctx.lineTo(sx, y + 36); ctx.moveTo(sx - 4, y + 32); ctx.lineTo(sx + 4, y + 32); ctx.stroke(); }
    } else if ([95,96,99].includes(code) || (code == null && /dông|thunder/.test(fallback))) {
      ctx.beginPath(); ctx.moveTo(x + 31, y + 27); ctx.lineTo(x + 24, y + 36); ctx.lineTo(x + 31, y + 36); ctx.lineTo(x + 27, y + 43); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawHeader(ctx, model, w, layout) {
  const { ink } = layout.colors, leftX = 22, topY = 20, half = w / 2;
  if (model.weather) {
    drawWeatherIcon(ctx, leftX, topY, model.weather);
    const city = model.weather.stale ? `${model.weather.city} · dữ liệu cũ` : model.weather.city;
    const x = 82, max = half - x - 12;
    const citySize = fitText(ctx, city || "Thời tiết", max, 19, 12, 700, layout.fonts.bold);
    setFont(ctx, citySize, 700, layout.fonts.bold); ctx.fillStyle = `rgb(${ink},${ink},${ink})`; ctx.textAlign = "left"; ctx.fillText(city || "Thời tiết", x, 39, max);
    const line = model.weather.low != null && model.weather.high != null ? `${model.weather.low}–${model.weather.high}°C${model.weather.humidity != null ? ` · ${model.weather.humidity}%` : ""}` : model.weather.temperature != null ? `${model.weather.temperature}°C${model.weather.humidity != null ? ` · ${model.weather.humidity}%` : ""}` : model.weather.stale ? "Dữ liệu thời tiết đã cũ" : "Chưa có dữ liệu";
    setFont(ctx, 15, 600, layout.fonts.regular); ctx.fillText(line, x, 61, max);
  }
  if (model.countdown) {
    const right = w - 22, max = half - 18, line1 = model.countdown.days == null ? "" : `${model.countdown.days} ngày`;
    setFont(ctx, fitText(ctx, line1, max, 23, 15, 700, layout.fonts.bold), 700, layout.fonts.bold); ctx.fillStyle = `rgb(${ink},${ink},${ink})`; ctx.textAlign = "right"; ctx.fillText(line1, right, 38, max);
    const label = model.countdown.label; setFont(ctx, fitText(ctx, label, max, 15, 10, 600, layout.fonts.regular), 600, layout.fonts.regular); ctx.fillText(label, right, 61, max);
  }
}
function drawCalendarPanel(ctx, model, w, y, layout) {
  const { ink } = layout.colors, x = layout.margin, h = layout.calendarHeight;
  roundedRect(ctx, x, y, w - x * 2, h, layout.radius, null, `rgb(${ink},${ink},${ink})`, layout.borderWidth);
  drawHeader(ctx, model, w, layout);
  setFont(ctx, 34, 800, layout.fonts.bold); ctx.fillStyle = `rgb(${ink},${ink},${ink})`; ctx.textAlign = "center"; ctx.fillText(MONTHS[model.date.month - 1], w / 2, y + 105);
  const day = String(model.date.day), size = fitText(ctx, day, w - 70, 170, 120, 800, layout.fonts.bold);
  setFont(ctx, size, 800, layout.fonts.bold); ctx.fillText(day, w / 2, y + 238);
  setFont(ctx, 34, 700, layout.fonts.bold); ctx.fillText(model.date.weekday, w / 2, y + 279);
  if (model.date.lunarDay != null && model.date.lunarMonth != null) {
    const text = `Âm lịch: ${model.date.lunarDay} tháng ${model.date.lunarMonth}`;
    setFont(ctx, fitText(ctx, text, w - 50, 24, 16, 700, layout.fonts.bold), 700, layout.fonts.bold); ctx.fillText(text, w / 2, y + 311);
  }
}
function drawSectionTitle(ctx, x, y, w, text, layout, fontSize = 21) {
  ctx.fillStyle = "#000"; ctx.fillRect(x, y, w, layout.headerHeight); ctx.fillStyle = "#fff";
  setFont(ctx, fontSize, 700, layout.fonts.bold); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(text, x + w / 2, y + layout.headerHeight / 2 + 1, w - 8); ctx.textBaseline = "alphabetic";
}
let defaultCoverPromise;
async function loadDefaultStoryCover() {
  if (!defaultCoverPromise) {
    defaultCoverPromise = (async () => {
      const url = new URL("./assets/default-story-cover.png", import.meta.url);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Không tải được ảnh bìa mặc định: ${response.status}`);
      return createImageBitmap(await response.blob());
    })();
  }
  return defaultCoverPromise;
}

async function drawCover(ctx, cover, x, y, w, h) {
  let bitmap = null;
  let shouldClose = false;
  if (cover) {
    try {
      if (typeof createImageBitmap !== "function") throw new Error("Trình duyệt không hỗ trợ giải mã ảnh bìa.");
      bitmap = await createImageBitmap(cover);
      shouldClose = true;
    } catch {
      bitmap = null;
    }
  }
  if (!bitmap) {
    try {
      bitmap = await loadDefaultStoryCover();
    } catch {
      // Last-resort vector fallback keeps the cover panel usable if the asset cannot load.
      ctx.fillStyle = "#d8d8d8";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "#555";
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 5, y + 5, w - 10, h - 10);
      ctx.fillStyle = "#222";
      ctx.textAlign = "center";
      setFont(ctx, 25, 700, '"Bokerlam", sans-serif');
      ctx.fillText("Truyện", x + w / 2, y + h / 2);
      return false;
    }
  }
  try {
    const scale = Math.min(w / bitmap.width, h / bitmap.height);
    const dw = bitmap.width * scale, dh = bitmap.height * scale;
    ctx.fillStyle = "#d8d8d8";
    ctx.fillRect(x, y, w, h);
    ctx.drawImage(bitmap, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    return true;
  } finally {
    if (shouldClose) bitmap.close?.();
  }
}
function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/).filter(Boolean), lines = []; let line = "";
  for (const word of words) { const candidate = line ? `${line} ${word}` : word; if (ctx.measureText(candidate).width <= maxWidth || !line) line = candidate; else { lines.push(line); line = word; if (lines.length === maxLines - 1) break; } }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) { let last = lines[maxLines - 1]; while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1); lines[maxLines - 1] = `${last.trimEnd()}…`; }
  return lines;
}

function drawBookInfo(ctx, book, note, x, y, w, h, layout) {
  const pad = layout.innerPadding;
  const left = x + pad;
  const maxW = w - pad * 2;
  ctx.fillStyle = "#000";
  ctx.textAlign = "left";

  // Compact typography prevents long titles from crowding the section header.
  let cursor = y + layout.headerHeight + 27;
  if (book.title) {
    setFont(ctx, layout.bookTitleSize, 700, layout.fonts.bold);
    for (const line of wrapLines(ctx, book.title, maxW, 3)) {
      ctx.fillText(line, left, cursor, maxW);
      cursor += 25;
    }
  } else {
    setFont(ctx, 16, 500, layout.fonts.regular);
    ctx.fillText("Chưa có sách đang đọc", left, cursor, maxW);
    cursor += 22;
  }

  if (book.author) {
    setFont(ctx, layout.authorSize, 400, layout.fonts.regular);
    for (const line of wrapLines(ctx, book.author, maxW, 2)) {
      ctx.fillText(line, left, cursor + 1, maxW);
      cursor += 20;
    }
  }

  // Reserve a fixed metadata area below title/author, independent of title length.
  const dividerY = Math.max(cursor + 12, y + 164);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, dividerY);
  ctx.lineTo(x + w - pad, dividerY);
  ctx.stroke();

  const progressY = y + 202;
  if (book.progress != null) {
    setFont(ctx, 16, 500, layout.fonts.regular);
    ctx.textAlign = "left";
    ctx.fillText("Tiến trình đọc", left, progressY);
    setFont(ctx, 16, 700, layout.fonts.bold);
    ctx.textAlign = "right";
    ctx.fillText(`${book.progress}%`, x + w - pad, progressY);
    const barY = progressY + 12;
    roundedRect(ctx, left, barY, maxW, 11, 5, "#fff", "#000", 1);
    roundedRect(ctx, left, barY, Math.max(0, (maxW - 2) * book.progress / 100), 9, 4, "#000", null);
  }

  if (book.pages) {
    setFont(ctx, 16, 700, layout.fonts.bold);
    ctx.textAlign = "center";
    ctx.fillText(`${book.pages.current} / ${book.pages.total} trang`, x + w / 2, y + 249, maxW);
  }

  // Note is plain text below a divider, not a bordered box.
  const noteDividerY = y + 276;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, noteDividerY);
  ctx.lineTo(x + w - pad, noteDividerY);
  ctx.stroke();

  setFont(ctx, layout.noteSize, 400, layout.fonts.regular);
  ctx.textAlign = "left";
  const noteLines = wrapLines(ctx, note || "Máy đọc sách của bs Phương 0843191075", maxW, 3);
  const lineHeight = layout.noteSize + 5;
  const noteAreaBottom = y + h - 12;
  const noteAreaHeight = noteAreaBottom - noteDividerY;
  const textBlockHeight = noteLines.length * lineHeight;
  const firstBaseline = noteDividerY + (noteAreaHeight - textBlockHeight) / 2 + layout.noteSize;
  noteLines.forEach((line, index) => ctx.fillText(line, left, firstBaseline + index * lineHeight, maxW));
}

async function drawReadingPanels(ctx, model, w, y, layout) {
  const margin = layout.margin, gap = layout.panelGap, panelW = (w - margin * 2 - gap) / 2, leftX = margin, rightX = leftX + panelW + gap, h = layout.panelHeight;
  const stroke = `rgb(${layout.colors.ink},${layout.colors.ink},${layout.colors.ink})`;
  roundedRect(ctx, leftX, y, panelW, h, layout.radius, null, stroke, layout.borderWidth); roundedRect(ctx, rightX, y, panelW, h, layout.radius, null, stroke, layout.borderWidth);
  drawSectionTitle(ctx, leftX, y, panelW, "ĐANG ĐỌC", layout);
  drawSectionTitle(ctx, rightX, y, panelW, "THÔNG TIN", layout, layout.infoTitleSize);
  const pad = 10, coverX = leftX + pad, coverY = y + layout.headerHeight + pad, coverW = panelW - pad * 2, coverH = h - layout.headerHeight - pad * 2;
  if (!await drawCover(ctx, model.book.cover, coverX, coverY, coverW, coverH)) { roundedRect(ctx, coverX, coverY, coverW, coverH, 2, "#fff", "#999", 1); ctx.fillStyle = "#000"; ctx.textAlign = "center"; setFont(ctx, 17, 600, layout.fonts.regular); ctx.fillText("Chưa có bìa sách", coverX + coverW / 2, coverY + coverH / 2, coverW - 12); }
  drawBookInfo(ctx, model.book, model.note, rightX, y, panelW, h, layout);
}
async function canvasToExactPreview(bmp, width, height) {
  const bitmap = await createImageBitmap(bmp);
  try { const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Không tạo được preview BMP."); ctx.drawImage(bitmap, 0, 0); return canvas; }
  finally { bitmap.close?.(); }
}

export async function renderCalendarScreen(data, profile, options = {}) {
  assertProfile(profile);
  await ensureCalendarFonts();
  const model = buildCalendarModel(data);
  const layout = { ...DEFAULT_LAYOUT, ...(options.layout || {}), colors: { ...DEFAULT_LAYOUT.colors, ...(options.layout?.colors || {}) }, fonts: { ...DEFAULT_LAYOUT.fonts, ...(options.layout?.fonts || {}) } };
  const canvas = document.createElement("canvas"); canvas.width = profile.width; canvas.height = profile.height;
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Không khởi tạo được Canvas 2D.");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawCalendarPanel(ctx, model, profile.width, layout.margin, layout);
  await drawReadingPanels(ctx, model, profile.width, layout.panelTop, layout);
  const pixels = ctx.getImageData(0, 0, profile.width, profile.height);
  const bmp = encodeBmp(pixels, profile, { dithering: options.dithering ?? "floyd-steinberg" });
  const preview = await canvasToExactPreview(bmp, profile.width, profile.height);
  return { bmp, preview, width: profile.width, height: profile.height, bitDepth: profile.bitDepth, byteLength: bmp.size, model };
}
export const CALENDAR_LAYOUT_DEFAULTS = Object.freeze({ ...DEFAULT_LAYOUT });
