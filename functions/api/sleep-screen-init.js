import { json, withCors, rawJson } from '../lib/news.js';

const ALLOWED_ORIGIN = 'https://tangthu.pages.dev';
const TEMPLATE_URL =
  'https://raw.githubusercontent.com/Zenkjt/Crosspoint-sleep-screen/main/assets/sleep.bmp';
const MAX_TEMPLATE_BYTES = 8 * 1024 * 1024;

export async function onRequestOptions(context) {
  return withCors(new Response(null, { status: 204 }), context.request.headers.get('origin'));
}

function toBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function readBmpInt32(view, offset) {
  return view.getInt32(offset, true);
}

export async function onRequestPost(context) {
  const origin = context.request.headers.get('origin');
  if (origin !== ALLOWED_ORIGIN) {
    return json({ error: 'Origin không được phép.' }, 403);
  }

  try {
    const body = await context.request.json();
    const shelfNo = Number(body.shelf_no);
    if (!Number.isInteger(shelfNo) || shelfNo < 1) {
      return withCors(json({ error: 'Số tủ không hợp lệ.' }, 400), origin);
    }

    // Resolve shelf on the server. Never accept a folder_id from the browser.
    const config = await rawJson('config/branches.json');
    const shelf = (Array.isArray(config.branches) ? config.branches : [])
      .find(item => Number(item.shelf_no) === shelfNo);

    if (!shelf) {
      return withCors(json({ error: `Không tìm thấy tủ #${shelfNo}.` }, 404), origin);
    }
    if (shelf.enabled === false) {
      return withCors(json({ error: `Tủ #${shelfNo} đang bị vô hiệu hóa.` }, 409), origin);
    }

    const appsScriptUrl = String(context.env.TANGTHU_APPS_SCRIPT_URL || '').trim();
    const token = String(context.env.TANGTHU_UPLOAD_TOKEN || '');
    if (!appsScriptUrl || !token) {
      return withCors(json({
        error: 'Thiếu cấu hình TANGTHU_APPS_SCRIPT_URL hoặc secret TANGTHU_UPLOAD_TOKEN trên Cloudflare.'
      }, 503), origin);
    }

    let endpoint;
    try {
      endpoint = new URL(appsScriptUrl);
    } catch (_) {
      return withCors(json({ error: 'TANGTHU_APPS_SCRIPT_URL không hợp lệ.' }, 503), origin);
    }
    if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'script.google.com' ||
        !/^\/macros\/s\/[^/]+\/exec$/.test(endpoint.pathname)) {
      return withCors(json({ error: 'TANGTHU_APPS_SCRIPT_URL không phải Apps Script Web App hợp lệ.' }, 503), origin);
    }

    const assetResponse = await fetch(TEMPLATE_URL, {
      method: 'GET',
      headers: { Accept: 'image/bmp' },
      cf: { cacheTtl: 300, cacheEverything: true }
    });
    if (!assetResponse.ok) {
      return withCors(json({
        error: `Không tải được BMP mẫu từ GitHub (HTTP ${assetResponse.status}).`
      }, 502), origin);
    }

    const assetBuffer = await assetResponse.arrayBuffer();
    if (assetBuffer.byteLength < 54 || assetBuffer.byteLength > MAX_TEMPLATE_BYTES) {
      return withCors(json({ error: 'Kích thước BMP mẫu không hợp lệ.' }, 502), origin);
    }

    const bytes = new Uint8Array(assetBuffer);
    if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
      return withCors(json({ error: 'Asset trên GitHub không có BMP signature hợp lệ.' }, 502), origin);
    }

    const view = new DataView(assetBuffer);
    const width = readBmpInt32(view, 18);
    const height = Math.abs(readBmpInt32(view, 22));
    const bitsPerPixel = view.getUint16(28, true);
    if (width !== 480 || height !== 800 || bitsPerPixel !== 4) {
      return withCors(json({
        error: `BMP mẫu sai định dạng: nhận ${width}x${height}, ${bitsPerPixel}-bit; yêu cầu 480x800, 4-bit.`
      }, 502), origin);
    }

    const response = await fetch(endpoint.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({
        action: 'sleep_screen',
        operation: 'initialize',
        token,
        shelf_no: shelfNo,
        template_base64: toBase64(bytes)
      })
    });

    const raw = await response.text();
    let result;
    try {
      result = JSON.parse(raw || '{}');
    } catch (_) {
      throw new Error('Apps Script trả về dữ liệu không hợp lệ: ' + raw.slice(0, 300));
    }

    if (!response.ok || !result.ok) {
      return withCors(json({
        error: result.error || `Apps Script HTTP ${response.status}`,
        shelf_no: shelfNo
      }, 502), origin);
    }

    return withCors(json({
      ...result,
      action: 'sleep_screen_init',
      template_source: 'github',
      template_url: TEMPLATE_URL
    }), origin);
  } catch (error) {
    return withCors(json({
      error: error.message || 'Không thể khởi tạo Sleep Screen.'
    }, 500), origin);
  }
}
