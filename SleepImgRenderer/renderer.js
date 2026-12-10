/**
 * Tàng Thư Sleep Screen — browser-side image-to-BMP renderer.
 * Input: File/Blob + explicit verified device profile.
 * Output: BMP Blob and a preview matching the encoded pixels exactly.
 */

const SUPPORTED_DEPTHS = new Set([1, 4, 8, 24]);

export function assertProfile(profile) {
  if (!profile || !Number.isInteger(profile.width) || profile.width < 1 ||
      !Number.isInteger(profile.height) || profile.height < 1) {
    throw new Error("Device Profile phải khai báo width và height hợp lệ.");
  }
  if (!SUPPORTED_DEPTHS.has(profile.bitDepth)) {
    throw new Error("bitDepth hiện chỉ hỗ trợ 1, 4, 8 hoặc 24.");
  }
  if (profile.bitDepth < 24) {
    const maxEntries = 1 << profile.bitDepth;
    if (!Array.isArray(profile.palette) || profile.palette.length < 2 ||
        profile.palette.length > maxEntries) {
      throw new Error(`Palette phải có từ 2 đến ${maxEntries} mức màu.`);
    }
    for (const value of profile.palette) {
      if (!Number.isInteger(value) || value < 0 || value > 255) {
        throw new Error("Palette chỉ nhận giá trị grayscale từ 0 đến 255.");
      }
    }
  }
}

const clampByte = value => Math.max(0, Math.min(255, Math.round(value)));

function fitRect(sw, sh, dw, dh, fit) {
  const scale = fit === "contain"
    ? Math.min(dw / sw, dh / sh)
    : Math.max(dw / sw, dh / sh);
  const width = sw * scale;
  const height = sh * scale;
  return { x: (dw - width) / 2, y: (dh - height) / 2, width, height };
}

async function decodeImage(file) {
  if (!(file instanceof Blob)) throw new Error("Đầu vào phải là File hoặc Blob.");
  if (typeof createImageBitmap !== "function") {
    throw new Error("Trình duyệt này không hỗ trợ createImageBitmap.");
  }
  return createImageBitmap(file, { imageOrientation: "from-image" });
}

function grayscaleAndAdjust(imageData, contrast = 0, brightness = 0) {
  const data = imageData.data;
  const c = Math.max(-100, Math.min(100, contrast));
  const b = Math.max(-100, Math.min(100, brightness));
  const factor = (259 * (c + 255)) / (255 * (259 - c));
  for (let i = 0; i < data.length; i += 4) {
    const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const value = clampByte(factor * (luminance - 128) + 128 + b);
    data[i] = data[i + 1] = data[i + 2] = value;
    data[i + 3] = 255;
  }
  return imageData;
}

function nearestPaletteIndex(value, palette) {
  let best = 0;
  let distance = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const current = Math.abs(value - palette[i]);
    if (current < distance) { distance = current; best = i; }
  }
  return best;
}

/** Quantize once; both BMP bytes and preview are built from this result. */
function quantize(imageData, profile, dithering) {
  const { width, height, data } = imageData;
  if (profile.bitDepth === 24) {
    const rgba = new Uint8ClampedArray(data);
    return { indices: null, rgba };
  }

  const palette = profile.palette;
  const indices = new Uint8Array(width * height);
  const work = new Float32Array(width * height);
  for (let p = 0, i = 0; p < work.length; p++, i += 4) work[p] = data[i];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const oldValue = clampByte(work[p]);
      const index = nearestPaletteIndex(oldValue, palette);
      indices[p] = index;
      if (dithering === "floyd-steinberg") {
        const error = oldValue - palette[index];
        if (x + 1 < width) work[p + 1] += error * 7 / 16;
        if (y + 1 < height) {
          if (x > 0) work[p + width - 1] += error * 3 / 16;
          work[p + width] += error * 5 / 16;
          if (x + 1 < width) work[p + width + 1] += error / 16;
        }
      }
    }
  }
  return { indices, rgba: indicesToRgba(indices, width, height, palette) };
}

function indicesToRgba(indices, width, height, palette) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < indices.length; p++) {
    const value = palette[indices[p]];
    const i = p * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = value;
    rgba[i + 3] = 255;
  }
  return rgba;
}

export function encodeBmp(imageData, profile, options = {}) {
  assertProfile(profile);
  const { width, height } = imageData;
  if (width !== profile.width || height !== profile.height) {
    throw new Error("ImageData không khớp kích thước Device Profile.");
  }
  const bpp = profile.bitDepth;
  const paletteCount = bpp < 24 ? profile.palette.length : 0;
  const paletteBytes = paletteCount * 4;
  const pixelOffset = 14 + 40 + paletteBytes;
  const rowStride = Math.floor((width * bpp + 31) / 32) * 4;
  const imageBytes = rowStride * height;
  const fileBytes = pixelOffset + imageBytes;
  const buffer = new ArrayBuffer(fileBytes);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  out[0] = 0x42; out[1] = 0x4d;
  view.setUint32(2, fileBytes, true);
  view.setUint32(10, pixelOffset, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  const topDown = profile.topDown === true;
  view.setInt32(22, topDown ? -height : height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, bpp, true);
  view.setUint32(30, 0, true);
  view.setUint32(34, imageBytes, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  view.setUint32(46, paletteCount, true);
  view.setUint32(50, paletteCount, true);

  for (let i = 0; i < paletteCount; i++) {
    const value = profile.palette[i];
    const offset = 54 + i * 4;
    out[offset] = out[offset + 1] = out[offset + 2] = value;
    out[offset + 3] = 0;
  }

  const { indices, rgba } = quantize(imageData, profile, options.dithering ?? "floyd-steinberg");
  for (let y = 0; y < height; y++) {
    const targetY = topDown ? y : height - 1 - y;
    const rowStart = pixelOffset + targetY * rowStride;
    if (bpp === 24) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * 4;
        const dst = rowStart + x * 3;
        out[dst] = rgba[src + 2];
        out[dst + 1] = rgba[src + 1];
        out[dst + 2] = rgba[src];
      }
    } else if (bpp === 8) {
      for (let x = 0; x < width; x++) out[rowStart + x] = indices[y * width + x];
    } else if (bpp === 4) {
      for (let x = 0; x < width; x += 2) {
        const first = indices[y * width + x];
        const second = x + 1 < width ? indices[y * width + x + 1] : 0;
        out[rowStart + (x >> 1)] = (first << 4) | second;
      }
    } else {
      for (let x = 0; x < width; x++) {
        if (indices[y * width + x]) out[rowStart + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }
  return new Blob([buffer], { type: "image/bmp" });
}

function makePreviewCanvas(width, height, rgba) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Không khởi tạo được Canvas preview.");
  context.putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
}

/**
 * options: fit (cover|contain), background (0..255), contrast/brightness (-100..100),
 * dithering (floyd-steinberg|none).
 */
export async function renderSleepImage(file, profile, options = {}) {
  assertProfile(profile);
  const fit = options.fit ?? "cover";
  if (!["cover", "contain"].includes(fit)) throw new Error("fit phải là cover hoặc contain.");
  const dithering = options.dithering ?? "floyd-steinberg";
  if (!["floyd-steinberg", "none"].includes(dithering)) throw new Error("dithering không hợp lệ.");

  const bitmap = await decodeImage(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = profile.width;
    canvas.height = profile.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Không khởi tạo được Canvas 2D.");
    const background = clampByte(options.background ?? 255);
    context.fillStyle = `rgb(${background},${background},${background})`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const rect = fitRect(bitmap.width, bitmap.height, profile.width, profile.height, fit);
    context.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height);

    const imageData = grayscaleAndAdjust(
      context.getImageData(0, 0, profile.width, profile.height),
      options.contrast ?? 0,
      options.brightness ?? 0
    );
    const { rgba } = quantize(imageData, profile, dithering);
    const finalImage = { width: profile.width, height: profile.height, data: rgba };
    const bmp = encodeBmp(imageData, profile, { dithering });
    return {
      bmp,
      preview: makePreviewCanvas(profile.width, profile.height, rgba),
      width: profile.width,
      height: profile.height,
      bitDepth: profile.bitDepth,
      paletteEntries: profile.palette?.length ?? 0,
      byteLength: bmp.size
    };
  } finally {
    bitmap.close?.();
  }
}
