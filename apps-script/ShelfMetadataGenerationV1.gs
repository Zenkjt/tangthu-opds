/**
 * TANG THU — Shelf metadata catalogue builder V1.
 *
 * Builds EPUB metadata for shelf #1 from the ACTIVE R2 snapshot inventory.
 * Does not perform a second recursive Drive listing and does not modify the
 * DrivePriority scan state, snapshot manifest, or active-generation pointer.
 *
 * Run runShelf1MetadataGeneration() repeatedly until it returns complete=true.
 * Each execution checkpoints its cursor and records in R2 under the same
 * generation. catalog.json is written LAST and acts as the completion marker.
 *
 * Requires existing project helpers:
 *   readConfig_()                 — Code.gs
 *   r2SnapshotPut_()              — DrivePriorityV4.gs (JSON objects; cover bytes use Base64 JSON envelope)
 *   R2 Script Properties          — TANGTHU_R2_API_URL / TANGTHU_R2_API_TOKEN
 */

var SHELF_META_V1_SHELF_NO_ = 1;
var SHELF_META_V1_TIME_BUDGET_MS_ = 4 * 60 * 1000;
var SHELF_META_V1_MAX_EPUB_BYTES_ = 30 * 1024 * 1024;
var SHELF_META_V1_PREFIX_ = 'metadata/';
var SHELF_META_V1_CHECKPOINT_KEY_ = 'progress.json';
var SHELF_META_V1_CATALOG_KEY_ = 'catalog.json';

/** Run repeatedly; each run resumes from its R2 checkpoint. */
function runShelf1MetadataGeneration() {
  var started = Date.now();
  var branch = shelfMetaV1GetShelf_();
  var manifestKey = 'snapshots/' + branch.id + '/manifest.json';
  var manifest = shelfMetaV1GetJson_(manifestKey);

  if (!manifest || manifest.complete !== true || !manifest.generation_id || !Array.isArray(manifest.pages)) {
    throw new Error('Tủ 1 chưa có R2 snapshot Generation hoàn chỉnh. Không tạo metadata ngoài Generation.');
  }

  var generation = String(manifest.generation_id);
  var base = 'snapshots/' + branch.id + '/generations/' + generation + '/' + SHELF_META_V1_PREFIX_;
  var catalogKey = base + SHELF_META_V1_CATALOG_KEY_;
  var checkpointKey = base + SHELF_META_V1_CHECKPOINT_KEY_;

  var checkpoint = shelfMetaV1TryGetJson_(checkpointKey);
  if (checkpoint && String(checkpoint.generation_id || '') !== generation) {
    throw new Error('Checkpoint metadata thuộc Generation khác; dừng để tránh ghi nhầm dữ liệu.');
  }
  if (checkpoint && checkpoint.complete === true) {
    var previousErrors = Number((checkpoint.counts || {}).errors || 0);
    if (previousErrors === 0) {
      return {
        ok: true,
        complete: true,
        already_complete: true,
        generation_id: generation,
        book_count: Number(checkpoint.book_count || 0),
        catalog_key: catalogKey
      };
    }

    // Recover a completed-but-failed run: retain successful records and
    // reprocess only EPUBs whose previous extraction ended in error.
    checkpoint.books = (checkpoint.books || []).filter(function(book) {
      return book && book.status !== 'error';
    });
    checkpoint.processed_file_ids = {};
    checkpoint.books.forEach(function(book) {
      if (book.file_id) checkpoint.processed_file_ids[String(book.file_id)] = true;
    });
    checkpoint.counts = {epub_seen: 0, extracted: 0, no_cover: 0, errors: 0, covers: 0};
    checkpoint.books.forEach(function(book) {
      checkpoint.counts.epub_seen++;
      if (book.status === 'ok' || book.status === 'no_cover') {
        checkpoint.counts.extracted++;
        if (book.cover) checkpoint.counts.covers++;
        else checkpoint.counts.no_cover++;
      }
    });
    checkpoint.complete = false;
    checkpoint.completed_at = '';
    checkpoint.book_count = checkpoint.books.length;
    checkpoint.page_index = 0;
    checkpoint.item_index = 0;
    shelfMetaV1PutJson_(checkpointKey, checkpoint);
    Logger.log('RECOVERY: removed failed records from checkpoint; retrying failed EPUBs.');
  }

  if (!checkpoint) {
    checkpoint = {
      version: 1,
      shelf_no: SHELF_META_V1_SHELF_NO_,
      branch_id: branch.id,
      generation_id: generation,
      created_at: new Date().toISOString(),
      page_index: 0,
      item_index: 0,
      books: [],
      processed_file_ids: {},
      counts: {epub_seen: 0, extracted: 0, no_cover: 0, errors: 0, covers: 0}
    };
  }

  var pages = manifest.pages;
  var processedThisRun = 0;
  var errorsThisRun = [];
  while (Number(checkpoint.page_index || 0) < pages.length) {
    if (Date.now() - started >= SHELF_META_V1_TIME_BUDGET_MS_) break;

    var pageKey = String(pages[Number(checkpoint.page_index)] || '');
    if (!pageKey) throw new Error('Manifest chứa page key rỗng tại index ' + checkpoint.page_index);
    var page = shelfMetaV1GetJson_(pageKey);
    var items = Array.isArray(page.items) ? page.items : [];

    while (Number(checkpoint.item_index || 0) < items.length) {
      if (Date.now() - started >= SHELF_META_V1_TIME_BUDGET_MS_) break;

      var item = items[Number(checkpoint.item_index)];
      checkpoint.item_index = Number(checkpoint.item_index || 0) + 1;
      if (!item || item.folder || !/\.epub$/i.test(String(item.name || ''))) continue;

      var fileId = String(item.id || '');
      if (!fileId || checkpoint.processed_file_ids[fileId]) continue;

      checkpoint.counts.epub_seen++;
      var record = {
        file_id: fileId,
        file_name: String(item.name || ''),
        title: '',
        author: '',
        cover: null,
        status: 'pending'
      };

      try {
        var file = DriveApp.getFileById(fileId);
        var size = Number(file.getSize() || 0);
        if (size > SHELF_META_V1_MAX_EPUB_BYTES_) {
          throw new Error('EPUB vượt giới hạn xử lý 30 MiB.');
        }

        // Apps Script unzip requires application/zip, while Drive may
        // return EPUB blobs with application/epub+zip or another MIME type.
        var epubBlob = file.getBlob().setContentType('application/zip');
        var entries = Utilities.unzip(epubBlob);
        var entryMap = {};
        entries.forEach(function(entry) {
          entryMap[shelfMetaV1NormalizePath_(entry.getName())] = entry;
        });

        var container = entryMap['META-INF/container.xml'];
        if (!container) throw new Error('Thiếu META-INF/container.xml.');
        var containerDoc = XmlService.parse(container.getDataAsString('UTF-8'));
        var rootfile = shelfMetaV1FirstElement_(containerDoc.getRootElement(), 'rootfile');
        if (!rootfile || !rootfile.getAttribute('full-path')) throw new Error('Không xác định được OPF path.');

        var opfPath = shelfMetaV1NormalizePath_(rootfile.getAttribute('full-path').getValue());
        var opfBlob = entryMap[opfPath];
        if (!opfBlob) throw new Error('Không tìm thấy OPF: ' + opfPath);

        var opfDoc = XmlService.parse(opfBlob.getDataAsString('UTF-8'));
        var opfRoot = opfDoc.getRootElement();
        var metadata = shelfMetaV1FirstElement_(opfRoot, 'metadata');
        var manifestNode = shelfMetaV1FirstElement_(opfRoot, 'manifest');
        if (!metadata || !manifestNode) throw new Error('OPF thiếu metadata hoặc manifest.');

        var simple = shelfMetaV1ReadMetadata_(metadata);
        record.title = simple.title || String(item.name || '').replace(/\.epub$/i, '');
        record.author = simple.author || '';

        var coverPath = shelfMetaV1FindCoverPath_(metadata, manifestNode, opfPath);
        var coverBlob = coverPath ? entryMap[coverPath] : null;
        if (coverBlob) {
          var mime = coverBlob.getContentType() || shelfMetaV1MimeFromPath_(coverPath);
          var ext = shelfMetaV1ExtensionFromMime_(mime, coverPath);
          var coverKey = base + 'covers/' + shelfMetaV1Hash_(fileId) + ext;
          try {
            shelfMetaV1PutBinary_(coverKey, coverBlob, mime);
          } catch (uploadError) {
            throw new Error('SHELF_META_R2_UPLOAD: ' + String(uploadError));
          }
          record.cover = {
            key: coverKey,
            mime_type: mime,
            bytes: coverBlob.getBytes().length,
            storage_format: 'tangthu-binary-base64-v1',
            encoding: 'base64',
            archive_path: coverPath
          };
          checkpoint.counts.covers++;
        }

        record.status = coverBlob ? 'ok' : 'no_cover';
        checkpoint.counts.extracted++;
        if (!coverBlob) checkpoint.counts.no_cover++;
      } catch (err) {
        if (String(err && err.message ? err.message : err).indexOf('SHELF_META_R2_UPLOAD:') === 0) {
          throw err;
        }
        record.status = 'error';
        record.error = String(err && err.message ? err.message : err).slice(0, 500);
        checkpoint.counts.errors++;
        errorsThisRun.push({file_name: record.file_name, error: record.error});
      }

      checkpoint.books.push(record);
      checkpoint.processed_file_ids[fileId] = true;
      processedThisRun++;

      // Persist after each EPUB. If execution stops, the next run resumes safely.
      shelfMetaV1PutJson_(checkpointKey, checkpoint);
    }

    if (Number(checkpoint.item_index || 0) >= items.length) {
      checkpoint.page_index = Number(checkpoint.page_index || 0) + 1;
      checkpoint.item_index = 0;
      shelfMetaV1PutJson_(checkpointKey, checkpoint);
    }
  }

  var complete = Number(checkpoint.page_index || 0) >= pages.length;
  if (complete) {
    var catalog = {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      shelf: {
        shelf_no: SHELF_META_V1_SHELF_NO_,
        branch_id: branch.id,
        display_name: String(branch.display_name || '')
      },
      generation_id: generation,
      source: 'r2_snapshot_inventory',
      summary: {
        epub_count: checkpoint.books.length,
        extracted: checkpoint.counts.extracted,
        with_cover: checkpoint.counts.covers,
        without_cover: checkpoint.counts.no_cover,
        errors: checkpoint.counts.errors
      },
      books: checkpoint.books
    };

    // Publish the catalogue only after every cover and metadata record is durable.
    shelfMetaV1PutJson_(catalogKey, catalog);
    checkpoint.complete = true;
    checkpoint.completed_at = new Date().toISOString();
    checkpoint.book_count = checkpoint.books.length;
    shelfMetaV1PutJson_(checkpointKey, checkpoint);
  }

  var result = {
    ok: true,
    complete: complete,
    generation_id: generation,
    processed_this_run: processedThisRun,
    page_cursor: Number(checkpoint.page_index || 0) + '/' + pages.length,
    book_count: checkpoint.books.length,
    counts: checkpoint.counts,
    elapsed_ms: Date.now() - started,
    catalog_key: complete ? catalogKey : '',
    errors_this_run: errorsThisRun
  };
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

function shelfMetaV1GetShelf_() {
  var config = readConfig_();
  var branch = (config.branches || []).filter(function(row) {
    return Number(row.shelf_no) === SHELF_META_V1_SHELF_NO_ && row.enabled !== false;
  })[0];
  if (!branch || !branch.id || !branch.root_folder_id) {
    throw new Error('Không tìm thấy tủ 1 đang enabled trong branches.json.');
  }
  return branch;
}

function shelfMetaV1GetJson_(key) {
  var result = shelfMetaV1FetchObject_(key, 'get');
  if (!result || !result.body) throw new Error('R2 object rỗng hoặc không tồn tại: ' + key);
  try { return JSON.parse(result.body); }
  catch (err) { throw new Error('R2 JSON không hợp lệ: ' + key + ' | ' + err); }
}

function shelfMetaV1TryGetJson_(key) {
  var result = shelfMetaV1FetchObject_(key, 'get', true);
  if (result.status === 404) return null;
  if (result.status < 200 || result.status >= 300) {
    throw new Error('R2 GET thất bại ' + key + ': HTTP ' + result.status + ' ' + result.body.slice(0, 300));
  }
  try { return JSON.parse(result.body); }
  catch (err) { throw new Error('R2 checkpoint JSON không hợp lệ: ' + err); }
}

function shelfMetaV1FetchObject_(key, method, allow404) {
  var props = PropertiesService.getScriptProperties();
  var baseUrl = String(props.getProperty('TANGTHU_R2_API_URL') || '').replace(/\/+$/, '');
  var token = String(props.getProperty('TANGTHU_R2_API_TOKEN') || '');
  if (!baseUrl || !token) throw new Error('Thiếu TANGTHU_R2_API_URL hoặc TANGTHU_R2_API_TOKEN.');
  var encodedKey = String(key).split('/').map(encodeURIComponent).join('/');
  var response = UrlFetchApp.fetch(baseUrl + '/v1/objects/' + encodedKey, {
    method: method,
    headers: {Authorization: 'Bearer ' + token, Accept: 'application/json'},
    muteHttpExceptions: true
  });
  var status = response.getResponseCode();
  var body = response.getContentText() || '';
  if (allow404 && status === 404) return {status: status, body: body};
  if (status < 200 || status >= 300) throw new Error('R2 ' + method.toUpperCase() + ' HTTP ' + status + ' | ' + body.slice(0, 500));
  return {status: status, body: body};
}

function shelfMetaV1PutJson_(key, value) {
  // Reuse the production retrying JSON PUT helper from DrivePriorityV4.gs.
  r2SnapshotPut_(key, JSON.stringify(value));
}

function shelfMetaV1PutBinary_(key, blob, mimeType) {
  // The R2 API accepts JSON PUT only. Store image bytes in a JSON envelope;
  // consumers must decode data_base64 before using the image.
  var bytes = blob.getBytes();
  var payload = {
    format: 'tangthu-binary-base64-v1',
    content_type: mimeType || 'application/octet-stream',
    byte_length: bytes.length,
    data_base64: Utilities.base64Encode(bytes)
  };
  var json = JSON.stringify(payload);
  if (json.length > 24 * 1024 * 1024) {
    throw new Error('Ảnh bìa sau Base64 vượt ngưỡng an toàn 24 MiB cho R2 JSON PUT.');
  }
  r2SnapshotPut_(key, json);
  return key;
}

function shelfMetaV1ReadMetadata_(metadata) {
  var result = {title: '', author: ''};
  metadata.getChildren().forEach(function(el) {
    var name = String(el.getName() || '').toLowerCase();
    var value = String(el.getText() || '').trim();
    if (name === 'title' && !result.title) result.title = value;
    if (name === 'creator' && !result.author) result.author = value;
  });
  return result;
}

function shelfMetaV1FindCoverPath_(metadata, manifestNode, opfPath) {
  var items = shelfMetaV1FindElements_(manifestNode, 'item');
  var coverId = '';
  shelfMetaV1FindElements_(metadata, 'meta').some(function(el) {
    var name = el.getAttribute('name');
    var content = el.getAttribute('content');
    if (name && content && name.getValue().toLowerCase() === 'cover') {
      coverId = content.getValue();
      return true;
    }
    return false;
  });
  var selected = null;
  if (coverId) selected = items.filter(function(item) {
    var id = item.getAttribute('id');
    return id && id.getValue() === coverId;
  })[0] || null;
  if (!selected) selected = items.filter(function(item) {
    var properties = item.getAttribute('properties');
    return properties && properties.getValue().split(/\s+/).indexOf('cover-image') >= 0;
  })[0] || null;
  if (!selected) selected = items.filter(function(item) {
    var href = item.getAttribute('href');
    var mime = item.getAttribute('media-type');
    return href && mime && mime.getValue().indexOf('image/') === 0 && /cover|jacket|front/i.test(href.getValue());
  })[0] || null;
  if (!selected || !selected.getAttribute('href')) return '';
  return shelfMetaV1ResolvePath_(opfPath, selected.getAttribute('href').getValue());
}

function shelfMetaV1FirstElement_(root, name) {
  var found = shelfMetaV1FindElements_(root, name);
  return found.length ? found[0] : null;
}

function shelfMetaV1FindElements_(root, name) {
  var found = [];
  function walk(node) {
    if (node.getName && String(node.getName()).toLowerCase() === name.toLowerCase()) found.push(node);
    if (node.getChildren) node.getChildren().forEach(walk);
  }
  walk(root);
  return found;
}

function shelfMetaV1NormalizePath_(path) {
  return String(path || '').replace(/^\/+/, '').replace(/\\/g, '/');
}

function shelfMetaV1ResolvePath_(opfPath, href) {
  href = decodeURIComponent(String(href || '').split('#')[0].split('?')[0]);
  var parts = opfPath.split('/');
  parts.pop();
  parts = parts.concat(href.split('/'));
  var out = [];
  parts.forEach(function(part) {
    if (!part || part === '.') return;
    if (part === '..') out.pop();
    else out.push(part);
  });
  return out.join('/');
}

function shelfMetaV1MimeFromPath_(path) {
  var ext = String(path || '').split('.').pop().toLowerCase();
  return ({jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml'}[ext]) || 'application/octet-stream';
}

function shelfMetaV1ExtensionFromMime_(mime, path) {
  var type = String(mime || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg') return '.jpg';
  if (type === 'image/png') return '.png';
  if (type === 'image/webp') return '.webp';
  if (type === 'image/gif') return '.gif';
  var match = String(path || '').match(/\.[a-z0-9]{2,5}$/i);
  return match ? match[0].toLowerCase() : '.img';
}

function shelfMetaV1Hash_(value) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value));
  return bytes.map(function(byte) {
    var n = byte < 0 ? byte + 256 : byte;
    return ('0' + n.toString(16)).slice(-2);
  }).join('');
}
