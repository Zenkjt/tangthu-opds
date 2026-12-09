/**
 * TÀNG THƯ — Sleep Screen Drive API.
 *
 * Code.gs doPost(e) routes:
 *   if (action === 'sleep_screen') return jsonResponse(sleepScreen_(body));
 *
 * Operations:
 *   initialize — create the initial sleep.bmp only when missing.
 *   replace    — replace its bytes in place, preserving its Drive File ID.
 */

var SLEEP_SCREEN_FILENAME = 'sleep.bmp';
var SLEEP_SCREEN_MIME = 'image/bmp';
var SLEEP_SCREEN_MAX_BASE64 = 12 * 1024 * 1024;

function sleepScreen_(body) {
  var expectedToken = String(PropertiesService.getScriptProperties().getProperty('TANGTHU_UPLOAD_TOKEN') || '');
  if (!expectedToken || String(body.token || '') !== expectedToken) {
    return { ok: false, error: 'Unauthorized Sleep Screen request.' };
  }

  var operation = String(body.operation || '').trim().toLowerCase();
  if (operation !== 'initialize' && operation !== 'replace') {
    return { ok: false, error: 'Unsupported Sleep Screen operation.' };
  }

  var shelfNo = Number(body.shelf_no);
  if (!isFinite(shelfNo) || shelfNo <= 0 || Math.floor(shelfNo) !== shelfNo) {
    return { ok: false, error: 'Invalid shelf_no.' };
  }

  var config = readConfig_();
  var branch = sleepScreenFindShelfByNo_(config.branches, shelfNo);
  if (!branch) return { ok: false, error: 'Shelf #' + shelfNo + ' is not registered in Tàng Thư.' };
  if (branch.enabled === false) return { ok: false, error: 'Shelf #' + shelfNo + ' is disabled.' };

  var folderId = String(branch.root_folder_id || '').trim();
  if (!folderId) return { ok: false, error: 'Shelf #' + shelfNo + ' has no root_folder_id.' };

  var encoded = String(body.bmp_base64 || body.template_base64 || '').trim();
  if (!encoded) return { ok: false, error: 'Missing BMP payload.' };
  if (encoded.length > SLEEP_SCREEN_MAX_BASE64) {
    return { ok: false, error: 'Sleep Screen BMP payload is too large.' };
  }

  var bytes;
  try {
    bytes = Utilities.base64Decode(encoded);
  } catch (err) {
    return { ok: false, error: 'Invalid Sleep Screen BMP base64.' };
  }

  var bmp = sleepScreenValidateBmp_(bytes);
  if (!bmp.ok) return bmp;
  var blob = Utilities.newBlob(bytes, SLEEP_SCREEN_MIME, SLEEP_SCREEN_FILENAME);

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var folder;
    try {
      folder = DriveApp.getFolderById(folderId);
    } catch (err) {
      return { ok: false, error: 'Apps Script cannot access this shelf folder: ' + String(err) };
    }

    var matches = folder.getFilesByName(SLEEP_SCREEN_FILENAME);
    var existing = matches.hasNext() ? matches.next() : null;
    if (existing && matches.hasNext()) {
      return { ok: false, error: 'Multiple sleep.bmp files exist in this shelf; refusing an ambiguous operation.' };
    }

    if (operation === 'initialize' && existing) {
      return sleepScreenResult_('exists', existing, branch, shelfNo, bmp);
    }
    if (operation === 'replace' && !existing) {
      return { ok: false, error: 'sleep.bmp does not exist. Run initialize before replace.' };
    }

    try {
      if (operation === 'replace') {
        // Replace content in place; Drive File ID remains stable.
        Drive.Files.update(
          { name: SLEEP_SCREEN_FILENAME, mimeType: SLEEP_SCREEN_MIME },
          existing.getId(),
          blob,
          { supportsAllDrives: true }
        );
        return sleepScreenResult_('replaced', DriveApp.getFileById(existing.getId()), branch, shelfNo, bmp);
      }

      var created = Drive.Files.create(
        { name: SLEEP_SCREEN_FILENAME, mimeType: SLEEP_SCREEN_MIME, parents: [folderId] },
        blob,
        { supportsAllDrives: true }
      );
      return {
        ok: true,
        operation: 'created',
        filename: SLEEP_SCREEN_FILENAME,
        file_id: String(created.id),
        size: bytes.length,
        width: bmp.width,
        height: bmp.height,
        bits_per_pixel: bmp.bits_per_pixel,
        shelf_no: shelfNo,
        shelf_id: String(branch.id || ''),
        shelf_name: String(branch.display_name || '')
      };
    } catch (err) {
      return {
        ok: false,
        error: 'Failed to ' + operation + ' sleep.bmp. Check Drive write permission and Advanced Drive service: ' + String(err)
      };
    }
  } finally {
    lock.releaseLock();
  }
}

function sleepScreenFindShelfByNo_(branches, shelfNo) {
  var list = branches || [];
  for (var i = 0; i < list.length; i++) {
    var branch = list[i];
    if (branch && branch.shelf_no !== undefined && branch.shelf_no !== null &&
        String(branch.shelf_no) === String(shelfNo)) return branch;
  }
  return null;
}

function sleepScreenValidateBmp_(bytes) {
  if (!bytes || bytes.length < 54) {
    return { ok: false, error: 'Sleep Screen payload is not a valid BMP file.' };
  }
  if ((bytes[0] & 255) !== 0x42 || (bytes[1] & 255) !== 0x4D) {
    return { ok: false, error: 'Sleep Screen payload is missing the BMP signature.' };
  }

  var declaredSize = sleepScreenReadU32_(bytes, 2);
  var pixelOffset = sleepScreenReadU32_(bytes, 10);
  var dibSize = sleepScreenReadU32_(bytes, 14);
  var width = sleepScreenReadI32_(bytes, 18);
  var signedHeight = sleepScreenReadI32_(bytes, 22);
  var planes = sleepScreenReadU16_(bytes, 26);
  var bitsPerPixel = sleepScreenReadU16_(bytes, 28);

  // Generic BMP sanity checks only. Resolution, color depth and compression
  // are selected by the device profile and enforced by the renderer, not here.
  if (declaredSize && declaredSize > bytes.length) {
    return { ok: false, error: 'BMP header declares a file larger than the supplied data.' };
  }
  if (dibSize < 40 || 14 + dibSize > bytes.length) {
    return { ok: false, error: 'Unsupported or incomplete BMP information header.' };
  }
  if (width <= 0 || signedHeight === 0) {
    return { ok: false, error: 'BMP has invalid image dimensions.' };
  }
  if (planes !== 1 || [1, 2, 4, 8, 16, 24, 32].indexOf(bitsPerPixel) < 0) {
    return { ok: false, error: 'BMP header contains invalid plane or color-depth values.' };
  }
  if (pixelOffset < 14 + dibSize || pixelOffset >= bytes.length) {
    return { ok: false, error: 'BMP pixel-data offset is invalid.' };
  }

  return {
    ok: true,
    width: width,
    height: Math.abs(signedHeight),
    bits_per_pixel: bitsPerPixel
  };
}

function sleepScreenReadU16_(bytes, offset) {
  return (bytes[offset] & 255) | ((bytes[offset + 1] & 255) << 8);
}
function sleepScreenReadU32_(bytes, offset) {
  return ((bytes[offset] & 255) | ((bytes[offset + 1] & 255) << 8) |
    ((bytes[offset + 2] & 255) << 16) | ((bytes[offset + 3] & 255) << 24)) >>> 0;
}
function sleepScreenReadI32_(bytes, offset) {
  return (bytes[offset] & 255) | ((bytes[offset + 1] & 255) << 8) |
    ((bytes[offset + 2] & 255) << 16) | ((bytes[offset + 3] & 255) << 24);
}

function sleepScreenResult_(operation, file, branch, shelfNo, bmp) {
  return {
    ok: true,
    operation: operation,
    filename: SLEEP_SCREEN_FILENAME,
    file_id: String(file.getId()),
    size: Number(file.getSize() || 0),
    modified_at: file.getLastUpdated().toISOString(),
    width: bmp.width,
    height: bmp.height,
    bits_per_pixel: bmp.bits_per_pixel,
    shelf_no: shelfNo,
    shelf_id: String(branch.id || ''),
    shelf_name: String(branch.display_name || '')
  };
}
