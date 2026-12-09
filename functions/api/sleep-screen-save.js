import { json, withCors, rawJson } from '../lib/news.js';

const ALLOWED_ORIGIN = 'https://tangthu.pages.dev';
const MAX_BASE64_CHARS = 12 * 1024 * 1024;

function decodeBmp(encodedValue) {
  const encoded = String(encodedValue || '').trim();
  if (!encoded || encoded.length > MAX_BASE64_CHARS) {
    throw new Error('BMP payload bị thiếu hoặc vượt giới hạn 12 MiB.');
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function validateBmp(bytes) {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    throw new Error('Payload không phải BMP hợp lệ.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredSize = view.getUint32(2, true);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  const width = view.getInt32(18, true);
  const signedHeight = view.getInt32(22, true);
  const planes = view.getUint16(26, true);
  const bpp = view.getUint16(28, true);

  // Only generic BMP integrity checks here. Device-specific dimensions,
  // color depth and compression belong to the renderer/device profile.
  if ((declaredSize && declaredSize > bytes.length) || dibSize < 40 ||
      14 + dibSize > bytes.length || width <= 0 || signedHeight === 0 ||
      planes !== 1 || ![1, 2, 4, 8, 16, 24, 32].includes(bpp) ||
      pixelOffset < 14 + dibSize || pixelOffset >= bytes.length) {
    throw new Error('BMP header hoặc cấu trúc dữ liệu không hợp lệ.');
  }
  return { width, height: Math.abs(signedHeight), bits_per_pixel: bpp };
}

export async function onRequestOptions(context) {
  return withCors(new Response(null, { status: 204 }), context.request.headers.get('origin'));
}

/**
 * POST /api/sleep-screen-save
 * Body: { shelf_no, bmp_base64 }
 * Receives an already-rendered BMP and replaces the existing Drive file in place.
 */
export async function onRequestPost(context) {
  const origin = context.request.headers.get('origin');
  if (origin !== ALLOWED_ORIGIN) return json({ error: 'Origin không được phép.' }, 403);

  try {
    const body = await context.request.json();
    const shelfNo = Number(body.shelf_no);
    if (!Number.isInteger(shelfNo) || shelfNo < 1) {
      return withCors(json({ error: 'Số tủ không hợp lệ.' }, 400), origin);
    }

    const bytes = decodeBmp(body.bmp_base64);
    const bmp = validateBmp(bytes);

    // Browser supplies shelf_no only; Drive folder ID is resolved server-side.
    const config = await rawJson('config/branches.json');
    const shelf = (Array.isArray(config.branches) ? config.branches : [])
      .find(item => Number(item.shelf_no) === shelfNo);
    if (!shelf) return withCors(json({ error: `Không tìm thấy tủ #${shelfNo}.` }, 404), origin);
    if (shelf.enabled === false) {
      return withCors(json({ error: `Tủ #${shelfNo} đang bị vô hiệu hóa.` }, 409), origin);
    }

    const appsScriptUrl = String(context.env.TANGTHU_APPS_SCRIPT_URL || '').trim();
    const token = String(context.env.TANGTHU_UPLOAD_TOKEN || '');
    if (!appsScriptUrl || !token) {
      return withCors(json({ error: 'Thiếu TANGTHU_APPS_SCRIPT_URL hoặc secret TANGTHU_UPLOAD_TOKEN.' }, 503), origin);
    }

    let endpoint;
    try { endpoint = new URL(appsScriptUrl); }
    catch (_) { return withCors(json({ error: 'TANGTHU_APPS_SCRIPT_URL không hợp lệ.' }, 503), origin); }
    if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'script.google.com' ||
        !/^\/macros\/s\/[^/]+\/exec$/.test(endpoint.pathname)) {
      return withCors(json({ error: 'TANGTHU_APPS_SCRIPT_URL không phải Apps Script Web App hợp lệ.' }, 503), origin);
    }

    // Convert to base64 in chunks to avoid argument-size/call-stack limits.
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }

    const response = await fetch(endpoint.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({
        action: 'sleep_screen',
        operation: 'replace',
        token,
        shelf_no: shelfNo,
        bmp_base64: btoa(binary)
      })
    });

    const raw = await response.text();
    let result;
    try { result = JSON.parse(raw || '{}'); }
    catch (_) { throw new Error('Apps Script trả về dữ liệu không hợp lệ: ' + raw.slice(0, 300)); }

    if (!response.ok || !result.ok) {
      return withCors(json({
        error: result.error || `Apps Script HTTP ${response.status}`,
        shelf_no: shelfNo
      }, 502), origin);
    }
    return withCors(json({ ...result, action: 'sleep_screen_save', bmp }), origin);
  } catch (error) {
    return withCors(json({ error: error.message || 'Không thể cập nhật Sleep Screen.' }, 400), origin);
  }
}
