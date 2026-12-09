/**
 * TÀNG THƯ — Sleep Screen initialization API.
 *
 * Code.gs doPost(e) router:
 *   if (action === 'sleep_screen') return jsonResponse(sleepScreen_(body));
 *
 * Request:
 * {
 *   "action": "sleep_screen",
 *   "operation": "initialize",
 *   "token": "<TANGTHU_UPLOAD_TOKEN>",
 *   "shelf_no": 13,
 *   "template_base64": "<BMP bytes encoded as base64>"
 * }
 *
 * The caller (Cloudflare Worker) loads the template BMP from the
 * Crosspoint-sleep-screen repository and forwards it as template_base64.
 *
 * Initialization is idempotent:
 * - creates sleep.bmp only when it does not exist;
 * - preserves the existing file and its Drive ID;
 * - refuses ambiguous duplicate sleep.bmp files.
 */

var SLEEP_SCREEN_FILENAME = 'sleep.bmp';
var SLEEP_SCREEN_MIME = 'image/bmp';
var SLEEP_SCREEN_MAX_BASE64 = 12 * 1024 * 1024;

function sleepScreen_(body) {
  var props = PropertiesService.getScriptProperties();
  var expectedToken = String(props.getProperty('TANGTHU_UPLOAD_TOKEN') || '');
  var suppliedToken = String(body.token || '');

  if (!expectedToken || suppliedToken !== expectedToken) {
    return { ok: false, error: 'Unauthorized Sleep Screen request.' };
  }

  var operation = String(body.operation || '').trim().toLowerCase();
  if (operation !== 'initialize') {
    return { ok: false, error: 'Unsupported Sleep Screen operation.' };
  }

  var shelfNo = Number(body.shelf_no);
  if (!isFinite(shelfNo) || shelfNo <= 0 || Math.floor(shelfNo) !== shelfNo) {
    return { ok: false, error: 'Invalid shelf_no.' };
  }

  var config = readConfig_();
  var branch = sleepScreenFindShelfByNo_(config.branches, shelfNo);

  if (!branch) {
    return {
      ok: false,
      error: 'Shelf #' + shelfNo + ' is not registered in Tàng Thư.'
    };
  }

  if (branch.enabled === false) {
    return {
      ok: false,
      error: 'Shelf #' + shelfNo + ' is disabled.'
    };
  }

  var folderId = String(branch.root_folder_id || '').trim();
  if (!folderId) {
    return {
      ok: false,
      error: 'Shelf #' + shelfNo + ' has no root_folder_id.'
    };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    var folder;

    try {
      folder = DriveApp.getFolderById(folderId);
    } catch (err) {
      return {
        ok: false,
        error: 'Apps Script cannot access this shelf folder: ' + String(err)
      };
    }

    var matches = folder.getFilesByName(SLEEP_SCREEN_FILENAME);

    if (matches.hasNext()) {
      var existing = matches.next();

      if (matches.hasNext()) {
        return {
          ok: false,
          error:
            'Multiple files named ' + SLEEP_SCREEN_FILENAME +
            ' exist in this shelf. Remove the duplicates before initialization.'
        };
      }

      return sleepScreenResult_(
        'exists',
        existing,
        branch,
        shelfNo
      );
    }

    var encoded = String(body.template_base64 || '').trim();

    if (!encoded) {
      return {
        ok: false,
        error: 'Missing template_base64; cannot create the initial sleep.bmp.'
      };
    }

    if (encoded.length > SLEEP_SCREEN_MAX_BASE64) {
      return {
        ok: false,
        error: 'Sleep Screen template is too large.'
      };
    }

    var bytes;

    try {
      bytes = Utilities.base64Decode(encoded);
    } catch (err) {
      return {
        ok: false,
        error: 'Invalid Sleep Screen template base64.'
      };
    }

    var bmp = sleepScreenValidateBmp_(bytes);
    if (!bmp.ok) return bmp;

    var blob = Utilities.newBlob(
      bytes,
      SLEEP_SCREEN_MIME,
      SLEEP_SCREEN_FILENAME
    );

    try {
      var created = Drive.Files.create(
        {
          name: SLEEP_SCREEN_FILENAME,
          mimeType: SLEEP_SCREEN_MIME,
          parents: [folderId]
        },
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
        shelf_no: shelfNo,
        shelf_id: String(branch.id || ''),
        shelf_name: String(branch.display_name || '')
      };
    } catch (err) {
      return {
        ok: false,
        error:
          'Failed to create sleep.bmp. Check Drive write permission and ' +
          'Advanced Drive service: ' + String(err)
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

    if (
      branch &&
      branch.shelf_no !== undefined &&
      branch.shelf_no !== null &&
      String(branch.shelf_no) === String(shelfNo)
    ) {
      return branch;
    }
  }

  return null;
}

function sleepScreenValidateBmp_(bytes) {
  if (!bytes || bytes.length < 54) {
    return { ok: false, error: 'Sleep Screen template is not a valid BMP file.' };
  }

  if ((bytes[0] & 255) !== 0x42 || (bytes[1] & 255) !== 0x4D) {
    return { ok: false, error: 'Sleep Screen template is missing the BMP signature.' };
  }

  var declaredSize = sleepScreenReadU32_(bytes, 2);
  var pixelOffset = sleepScreenReadU32_(bytes, 10);
  var dibSize = sleepScreenReadU32_(bytes, 14);
  var width = sleepScreenReadI32_(bytes, 18);
  var signedHeight = sleepScreenReadI32_(bytes, 22);
  var bitsPerPixel = sleepScreenReadU16_(bytes, 28);

  if (declaredSize && declaredSize > bytes.length) {
    return { ok: false, error: 'BMP header declares a file larger than the supplied data.' };
  }

  if (dibSize < 40 || 14 + dibSize > bytes.length) {
    return { ok: false, error: 'Unsupported or incomplete BMP information header.' };
  }

  if (width <= 0 || signedHeight === 0) {
    return { ok: false, error: 'BMP has invalid image dimensions.' };
  }

  if (pixelOffset < 14 + dibSize || pixelOffset >= bytes.length) {
    return { ok: false, error: 'BMP pixel-data offset is invalid.' };
  }

  if ([1, 4, 8, 16, 24, 32].indexOf(bitsPerPixel) < 0) {
    return { ok: false, error: 'BMP uses an unsupported bits-per-pixel value.' };
  }

  return {
    ok: true,
    width: width,
    height: Math.abs(signedHeight),
    bits_per_pixel: bitsPerPixel
  };
}

function sleepScreenReadU16_(bytes, offset) {
  return (bytes[offset] & 255) |
    ((bytes[offset + 1] & 255) << 8);
}

function sleepScreenReadU32_(bytes, offset) {
  return (
    (bytes[offset] & 255) |
    ((bytes[offset + 1] & 255) << 8) |
    ((bytes[offset + 2] & 255) << 16) |
    ((bytes[offset + 3] & 255) << 24)
  ) >>> 0;
}

function sleepScreenReadI32_(bytes, offset) {
  return (
    (bytes[offset] & 255) |
    ((bytes[offset + 1] & 255) << 8) |
    ((bytes[offset + 2] & 255) << 16) |
    ((bytes[offset + 3] & 255) << 24)
  );
}

function sleepScreenResult_(operation, file, branch, shelfNo) {
  return {
    ok: true,
    operation: operation,
    filename: SLEEP_SCREEN_FILENAME,
    file_id: String(file.getId()),
    size: Number(file.getSize() || 0),
    modified_at: file.getLastUpdated().toISOString(),
    shelf_no: shelfNo,
    shelf_id: String(branch.id || ''),
    shelf_name: String(branch.display_name || '')
  };
}
