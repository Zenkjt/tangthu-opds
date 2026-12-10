import { renderSleepImage } from "./renderer.js";
import { renderCalendarScreen } from "./calendar-renderer.js";
import profiles from "./device-profiles.json" with { type: "json" };

const PROFILE = profiles.profiles["x4-reference"];

const DEMO_DATA = {
  date: {
    day: 10, month: 12, year: 2026, weekday: 4, weekdayText: "THỨ NĂM",
    lunar: { day: 2, month: 11 }
  },
  weather: {
    enabled: true, city: "Hà Nội", condition: "partly-cloudy",
    low: 17, high: 23, humidity: 65
  },
  countdown: { enabled: true, days: 21, label: "đến hết năm" },
  book: {
    title: "The Hitchhiker’s Guide to the Galaxy",
    author: "Douglas Adams", progressPercent: 62,
    currentPage: 173, totalPages: 278
  },
  owner: { enabled: false }
};

const el = (tag, attrs = {}, content = "") => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  if (content) node.textContent = content;
  return node;
};


async function bmpToDataUrl(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Không tạo được ảnh preview từ BMP.");
    context.drawImage(bitmap, 0, 0);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close?.();
  }
}

export function mountSleepScreenPreview(root, options = {}) {
  if (!(root instanceof Element)) throw new Error("Cần truyền phần tử root hợp lệ.");
  root.replaceChildren();
  root.classList.add("sleep-preview");

  const toolbar = el("div", { class: "sp-toolbar" });
  const mode = el("select", { "aria-label": "Chế độ preview" });
  mode.add(new Option("Lịch / Sleep Screen", "calendar"));
  mode.add(new Option("Ảnh → BMP", "image"));
  const file = el("input", { type: "file", accept: "image/*", "aria-label": "Chọn ảnh" });
  const cover = el("input", { type: "file", accept: "image/*", "aria-label": "Ảnh bìa sách" });
  const fit = el("select", { "aria-label": "Cách căn ảnh" });
  fit.add(new Option("Lấp đầy khung", "cover"));
  fit.add(new Option("Giữ toàn ảnh", "contain"));
  const contrast = el("input", { type: "range", min: "-100", max: "100", value: "0", "aria-label": "Tương phản" });
  const brightness = el("input", { type: "range", min: "-100", max: "100", value: "0", "aria-label": "Độ sáng" });
  const dithering = el("select", { "aria-label": "Dithering" });
  dithering.add(new Option("Floyd–Steinberg", "floyd-steinberg"));
  dithering.add(new Option("Không dithering", "none"));

  const bookTitle = el("input", { type: "text", value: DEMO_DATA.book.title, placeholder: "Tên sách", "aria-label": "Tên sách" });
  const author = el("input", { type: "text", value: DEMO_DATA.book.author, placeholder: "Tác giả", "aria-label": "Tác giả" });
  const progress = el("input", { type: "number", min: "0", max: "100", value: "62", "aria-label": "Tiến độ đọc %" });

  const previewPane = el("section", { class: "sp-preview-pane" });
  const image = el("img", { class: "sp-output", alt: "Preview BMP cuối cùng" });
  const meta = el("div", { class: "sp-meta", text: "480 × 800 · 4-bit grayscale" });
  const status = el("p", { class: "sp-status", role: "status", text: "Đang khởi tạo preview…" });
  const download = el("a", { class: "sp-download", href: "#", download: "sleep.bmp" }, "Tải sleep.bmp");
  previewPane.append(image, meta, status, download);

  const controls = el("section", { class: "sp-controls" });
  const imageControls = el("div", { class: "sp-fields" });
  const calendarControls = el("div", { class: "sp-fields" });
  const field = (label, input) => {
    const wrap = el("label", { class: "sp-field" });
    wrap.append(el("span", { text: label }), input);
    return wrap;
  };
  toolbar.append(mode);
  imageControls.append(
    field("Ảnh nguồn", file),
    field("Căn ảnh", fit),
    field("Tương phản", contrast),
    field("Độ sáng", brightness),
    field("Dithering", dithering)
  );
  calendarControls.append(
    field("Tên sách", bookTitle), field("Tác giả", author),
    field("Tiến độ (%)", progress), field("Ảnh bìa", cover)
  );
  controls.append(imageControls, calendarControls);
  const layout = el("div", { class: "sp-layout" });
  layout.append(controls, previewPane);
  root.append(toolbar, layout);

  let sourceFile = null;
  let coverFile = null;
  let outputUrl = null;
  let renderSequence = 0;

  const setMode = () => {
    const isCalendar = mode.value === "calendar";
    calendarControls.hidden = !isCalendar;
    imageControls.hidden = isCalendar;
    file.hidden = isCalendar;
    fit.hidden = isCalendar;
    dithering.hidden = false;
    render();
  };

  async function render() {
    const sequence = ++renderSequence;
    status.textContent = "Đang dựng BMP…";
    try {
      let result;
      if (mode.value === "image") {
        if (!sourceFile) {
          status.textContent = "Chọn một ảnh để tạo preview.";
          return;
        }
        result = await renderSleepImage(sourceFile, options.profile || PROFILE, {
          fit: fit.value,
          contrast: Number(contrast.value),
          brightness: Number(brightness.value),
          dithering: dithering.value
        });
      } else {
        const data = structuredClone(options.calendarData || DEMO_DATA);
        data.book.title = bookTitle.value;
        data.book.author = author.value;
        data.book.progressPercent = Number(progress.value);
        data.book.cover = coverFile;
        result = await renderCalendarScreen(data, options.profile || PROFILE, { dithering: dithering.value });
      }
      if (sequence !== renderSequence) return;
      const previewDataUrl = await bmpToDataUrl(result.bmp);
      if (sequence !== renderSequence) return;
      const nextUrl = URL.createObjectURL(result.bmp);
      if (outputUrl) URL.revokeObjectURL(outputUrl);
      outputUrl = nextUrl;
      image.src = previewDataUrl;
      download.href = outputUrl;
      meta.textContent = `${result.width} × ${result.height} · ${result.bitDepth}-bit · ${result.byteLength.toLocaleString("vi-VN")} bytes`;
      status.textContent = "Preview lấy từ BMP đã mã hoá — đúng dữ liệu pixel xuất ra thiết bị.";
    } catch (error) {
      if (sequence === renderSequence) status.textContent = `Lỗi: ${error.message}`;
    }
  }

  mode.addEventListener("change", setMode);
  file.addEventListener("change", () => { sourceFile = file.files?.[0] || null; render(); });
  cover.addEventListener("change", () => { coverFile = cover.files?.[0] || null; render(); });
  for (const control of [fit, contrast, brightness, dithering, bookTitle, author, progress]) {
    control.addEventListener("input", render);
    control.addEventListener("change", render);
  }
  setMode();

  return {
    render,
    destroy() {
      ++renderSequence;
      if (outputUrl) URL.revokeObjectURL(outputUrl);
      root.replaceChildren();
      root.classList.remove("sleep-preview");
    }
  };
}
