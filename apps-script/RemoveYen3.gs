/**
 * TÀNG THƯ — REMOVE SÁCH YẾN 3
 *
 * Shelf: 46
 * Branch: g-1413f1e77162
 *
 * API:
 * GET  /v1/snapshots/{id}/inventory
 * GET  /v1/objects/{key}
 * POST /v1/shelves/{id}/mutation
 *
 * Run previewRemoveYen3() first.
 * Only run removeYen3() after reviewing the preview.
 *
 * Google Drive source is retained.
 */

var REMOVE_YEN3_ID_ = 'g-1413f1e77162';
var REMOVE_YEN3_SHELF_NO_ = 46;
var REMOVE_YEN3_NAME_ = 'Sách Yến 3';
var REMOVE_YEN3_ROOT_ID_ = '1k8L2FsxhRmnRBMVv_v_qbF-Px35dPwOD';

var REMOVE_YEN3_MAX_WORKER_CALLS_ = 20;


/* =====================================================
   WORKER API
===================================================== */

function removeYen3Api_ (method, path, payload) {
  var props = PropertiesService.getScriptProperties();

  var baseUrl = String(
    props.getProperty('TANGTHU_R2_API_URL') || ''
  ).replace(/\/+$/, '');

  var token = String(
    props.getProperty('TANGTHU_R2_API_TOKEN') || ''
  );

  if (!baseUrl || !token) {
    throw new Error(
      'Thiếu TANGTHU_R2_API_URL hoặc TANGTHU_R2_API_TOKEN.'
    );
  }

  var options = {
    method: method.toLowerCase(),
    headers: {
      Authorization: 'Bearer ' + token
    },
    muteHttpExceptions: true
  };

  if (payload !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }

  var response = UrlFetchApp.fetch(baseUrl + path, options);
  var status = response.getResponseCode();
  var raw = response.getContentText();

  var data;

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch (err) {
    throw new Error(
      'Worker trả về JSON không hợp lệ. HTTP ' +
      status + ': ' + raw.slice(0, 800)
    );
  }

  return {
    status: status,
    data: data,
    raw: raw
  };
}


/* =====================================================
   READ OBJECT
===================================================== */

function removeYen3ReadObject_(key) {
  var path = '/v1/objects/' + encodeURIComponent(key);

  var result = removeYen3Api_('get', path);

  if (result.status === 404) {
    return null;
  }

  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      'Không đọc được R2 object: ' + key +
      ' | HTTP ' + result.status +
      ' | ' + result.raw.slice(0, 500)
    );
  }

  return result.data;
}


/* =====================================================
   READ COMPLETE SNAPSHOT INVENTORY
===================================================== */

function removeYen3PreviewInventory_() {
  var cursor = '';
  var pages = 0;

  var generations = [];
  var looseObjects = [];
  var manifest = null;

  do {
    var path = '/v1/snapshots/' +
      encodeURIComponent(REMOVE_YEN3_ID_) +
      '/inventory';

    if (cursor) {
      path += '?cursor=' + encodeURIComponent(cursor);
    }

    var result = removeYen3Api_('get', path);

    if (result.status < 200 || result.status >= 300) {
      throw new Error(
        'Snapshot inventory HTTP ' + result.status +
        ': ' + result.raw.slice(0, 800)
      );
    }

    var data = result.data;

    if (
      data.success !== true ||
      String(data.branch_id || '') !== REMOVE_YEN3_ID_
    ) {
      throw new Error(
        'Snapshot inventory không đúng branch: ' +
        result.raw.slice(0, 800)
      );
    }

    if (pages === 0) {
      manifest = data.manifest || null;
    }

    (data.generation_prefixes || []).forEach(function(prefix) {
      generations.push(String(prefix));
    });

    (data.loose_objects || []).forEach(function(object) {
      looseObjects.push(object);
    });

    cursor = data.truncated
      ? String(data.cursor || '')
      : '';

    if (data.truncated && !cursor) {
      throw new Error(
        'Inventory còn trang tiếp nhưng thiếu cursor.'
      );
    }

    pages++;

    if (pages > 100) {
      throw new Error(
        'Inventory vượt quá 100 trang. Dừng kiểm tra.'
      );
    }

  } while (cursor);

  return {
    manifest: manifest,
    generation_prefixes: generations,
    loose_objects: looseObjects,
    generation_count: generations.length,
    loose_object_count: looseObjects.length,
    pages: pages
  };
}


/* =====================================================
   VERIFY OPDS IDENTITY
===================================================== */

function removeYen3VerifyOpds_() {
  var shelfKey = 'opds/branches/' +
    REMOVE_YEN3_ID_ + '.json';

  var shelf = removeYen3ReadObject_(shelfKey);

  if (!shelf) {
    throw new Error(
      'Không tìm thấy OPDS shelf index của Yến 3. ' +
      'Worker từ chối xóa nếu thiếu shelf index.'
    );
  }

  if (
    String(shelf.branch_id || '') !== REMOVE_YEN3_ID_ ||
    String(shelf.root_folder_id || '') !== REMOVE_YEN3_ROOT_ID_
  ) {
    throw new Error(
      'OPDS shelf identity không khớp. Từ chối xóa.'
    );
  }

  var catalog = removeYen3ReadObject_(
    'opds/branches.json'
  );

  if (!catalog || !Array.isArray(catalog.branches)) {
    throw new Error(
      'Không đọc được OPDS global branch list.'
    );
  }

  var matches = catalog.branches.filter(function(item) {
    return String(item.id || '') === REMOVE_YEN3_ID_;
  });

  if (
    matches.length !== 1 ||
    String(matches[0].root_folder_id || '') !==
      REMOVE_YEN3_ROOT_ID_
  ) {
    throw new Error(
      'Global OPDS identity không khớp hoặc có bản ghi trùng.'
    );
  }

  return {
    shelf_index_found: true,
    global_entry_found: true,
    root_folder_id: REMOVE_YEN3_ROOT_ID_
  };
}


/* =====================================================
   PREFLIGHT
===================================================== */

function removeYen3Preflight_() {
  var config = readConfig_();

  var branch = (config.branches || []).filter(function(item) {
    return String(item.id || '') === REMOVE_YEN3_ID_;
  })[0] || null;

  if (!branch) {
    throw new Error(
      'Không tìm thấy Yến 3 trong config.branches.'
    );
  }

  if (
    String(branch.display_name || '') !== REMOVE_YEN3_NAME_ ||
    Number(branch.shelf_no) !== REMOVE_YEN3_SHELF_NO_ ||
    String(branch.root_folder_id || '') !==
      REMOVE_YEN3_ROOT_ID_
  ) {
    throw new Error(
      'Branch identity không khớp. Từ chối tiếp tục.'
    );
  }

  var rawState = auditReadPriorityState_();

  var state = rawState
    ? JSON.parse(rawState)
    : {branches: {}};

  var entry = (state.branches || {})[REMOVE_YEN3_ID_] || null;

  var inventory = removeYen3PreviewInventory_();

  var opds = removeYen3VerifyOpds_();

  return {
    branch: branch,
    state: state,
    entry: entry,
    inventory: inventory,
    opds: opds
  };
}


/* =====================================================
   PREVIEW ONLY
===================================================== */

function previewRemoveYen3() {
  var lock = LockService.getScriptLock();
  lock.waitLock(PRIORITY_LOCK_MS);

  try {
    var check = removeYen3Preflight_();

    var report = {
      ok: true,
      dry_run: true,

      shelf: REMOVE_YEN3_NAME_,
      shelf_no: REMOVE_YEN3_SHELF_NO_,
      branch_id: REMOVE_YEN3_ID_,
      root_folder_id: REMOVE_YEN3_ROOT_ID_,

      registered: true,
      enabled: !!check.branch.enabled,

      priority_state_found: !!check.entry,

      scan_checkpoint_pending: !!(
        check.entry && (
          check.entry.scan_queue ||
          check.entry.full_scan_queue ||
          check.entry.scan_folder_id ||
          check.entry.full_scan_folder_id ||
          check.entry.scan_page_token ||
          check.entry.full_scan_page_token
        )
      ),

      l3_job_references_shelf: !!(
        check.state.l3_job && (
          String(check.state.l3_job.current_id || '') ===
            REMOVE_YEN3_ID_ ||
          (
            Array.isArray(check.state.l3_job.queue) &&
            check.state.l3_job.queue.indexOf(
              REMOVE_YEN3_ID_
            ) >= 0
          )
        )
      ),

      refresh_queue_references_shelf:
        (check.state.refresh_queue || []).some(function(job) {
          return String(job.branch_id || '') ===
            REMOVE_YEN3_ID_;
        }),

      r2: check.inventory,
      opds: check.opds,

      note:
        'Preview only. No config, state, Drive or R2 data changed.'
    };

    Logger.log(JSON.stringify(report, null, 2));

    return report;

  } finally {
    lock.releaseLock();
  }
}


/* =====================================================
   DELETE WHOLE SHELF THROUGH WORKER
===================================================== */

function removeYen3DeleteWorkerShelf_() {
  var path = '/v1/shelves/' +
    encodeURIComponent(REMOVE_YEN3_ID_) +
    '/mutation';

  var deleted = 0;
  var calls = 0;

  while (calls < REMOVE_YEN3_MAX_WORKER_CALLS_) {
    var result = removeYen3Api_(
      'post',
      path,
      {
        action: 'delete',
        expected_root_folder_id: REMOVE_YEN3_ROOT_ID_
      }
    );

    var data = result.data;

    if (
      result.status < 200 ||
      result.status >= 300 ||
      data.success !== true ||
      String(data.branch_id || '') !== REMOVE_YEN3_ID_ ||
      String(data.action || '') !== 'delete'
    ) {
      throw new Error(
        'Worker shelf deletion thất bại. HTTP ' +
        result.status + ': ' + result.raw.slice(0, 800)
      );
    }

    deleted += Number(data.deleted_count || 0);
    calls++;

    priorityLog_(
      'REMOVE YEN3 WORKER DELETE' +
      ' | call=' + calls +
      ' | deleted=' + Number(data.deleted_count || 0) +
      ' | total=' + deleted +
      ' | continuation=' + !!data.continuation_required
    );

    if (!data.continuation_required) {
      return {
        deleted_objects: deleted,
        worker_calls: calls,
        completed: true
      };
    }

    Utilities.sleep(300);
  }

  throw new Error(
    'Worker deletion vượt giới hạn ' +
    REMOVE_YEN3_MAX_WORKER_CALLS_ +
    ' lần gọi. Chưa xác nhận hoàn tất.'
  );
}


/* =====================================================
   VERIFY DELETION
===================================================== */

function removeYen3VerifyDeleted_() {
  var inventory = removeYen3PreviewInventory_();

  if (
    inventory.manifest ||
    inventory.generation_prefixes.length ||
    inventory.loose_objects.length
  ) {
    throw new Error(
      'R2 vẫn còn dữ liệu sau khi Worker báo xóa. ' +
      JSON.stringify(inventory)
    );
  }

  var shelf = removeYen3ReadObject_(
    'opds/branches/' + REMOVE_YEN3_ID_ + '.json'
  );

  if (shelf) {
    throw new Error(
      'OPDS shelf index vẫn tồn tại sau khi xóa.'
    );
  }

  var catalog = removeYen3ReadObject_(
    'opds/branches.json'
  );

  if (!catalog || !Array.isArray(catalog.branches)) {
    throw new Error(
      'Không thể xác minh OPDS global list.'
    );
  }

  var stillExists = catalog.branches.some(function(item) {
    return String(item.id || '') === REMOVE_YEN3_ID_;
  });

  if (stillExists) {
    throw new Error(
      'Yến 3 vẫn còn trong OPDS global list.'
    );
  }

  return {
    r2_empty: true,
    opds_shelf_removed: true,
    opds_global_reference_removed: true
  };
}


/* =====================================================
   CLEAN PRIORITY STATE
===================================================== */

function removeYen3ClearPriorityState_() {
  var raw = loadPriorityStateRaw_();

  var state = raw
    ? JSON.parse(raw)
    : {version: 3, branches: {}};

  if (!state.branches || typeof state.branches !== 'object') {
    state.branches = {};
  }

  var removed = {
    branch_state: !!state.branches[REMOVE_YEN3_ID_],
    refresh_jobs: 0,
    refresh_status: 0,
    l3_queue_entries: 0,
    pending_partial_build: false,
    reload_queue: false
  };

  delete state.branches[REMOVE_YEN3_ID_];

  var refreshQueue = Array.isArray(state.refresh_queue)
    ? state.refresh_queue
    : [];

  state.refresh_queue = refreshQueue.filter(function(job) {
    var match =
      String((job || {}).branch_id || '') ===
      REMOVE_YEN3_ID_;

    if (match) removed.refresh_jobs++;

    return !match;
  });

  if (
    state.refresh_status &&
    typeof state.refresh_status === 'object'
  ) {
    Object.keys(state.refresh_status).forEach(function(jobId) {
      var job = state.refresh_status[jobId] || {};

      if (String(job.branch_id || '') === REMOVE_YEN3_ID_) {
        delete state.refresh_status[jobId];
        removed.refresh_status++;
      }
    });
  }

  if (
    state.pending_partial_build &&
    typeof state.pending_partial_build === 'object'
  ) {
    removed.pending_partial_build =
      !!state.pending_partial_build[REMOVE_YEN3_ID_];

    delete state.pending_partial_build[REMOVE_YEN3_ID_];
  }

  if (state.l3_job && typeof state.l3_job === 'object') {
    var oldQueue = Array.isArray(state.l3_job.queue)
      ? state.l3_job.queue
      : [];

    var oldIndex = Math.max(
      0,
      Number(state.l3_job.index || 0)
    );

    var removedBeforeIndex = oldQueue
      .slice(0, oldIndex)
      .filter(function(id) {
        return String(id) === REMOVE_YEN3_ID_;
      }).length;

    state.l3_job.queue = oldQueue.filter(function(id) {
      var match = String(id) === REMOVE_YEN3_ID_;

      if (match) removed.l3_queue_entries++;

      return !match;
    });

    state.l3_job.index = Math.max(
      0,
      oldIndex - removedBeforeIndex
    );

    if (
      String(state.l3_job.current_id || '') ===
      REMOVE_YEN3_ID_
    ) {
      state.l3_job.current_id = '';

      if (state.l3_job.index >= state.l3_job.queue.length) {
        state.l3_job.status = 'done';
      } else if (
        ['running', 'retry_wait'].indexOf(
          String(state.l3_job.status || '')
        ) >= 0
      ) {
        state.l3_job.status = 'queued';
      }
    }

    ['checked', 'changed'].forEach(function(field) {
      if (Array.isArray(state.l3_job[field])) {
        state.l3_job[field] = state.l3_job[field].filter(
          function(id) {
            return String(id) !== REMOVE_YEN3_ID_;
          }
        );
      }
    });

    if (
      state.l3_job.index >= state.l3_job.queue.length &&
      !state.l3_job.current_id
    ) {
      state.l3_job.status = 'done';
    }
  }

  state.cursor = Math.max(
    0,
    Number(state.cursor || 0)
  );

  savePriorityState_(state);

  var props = PropertiesService.getScriptProperties();

  var reloadRaw = props.getProperty(
    'TANGTHU_DRIVE_RELOAD_QUEUE_V1'
  );

  if (reloadRaw) {
    var reloadQueue;

    try {
      reloadQueue = JSON.parse(reloadRaw) || {};
    } catch (err) {
      throw new Error(
        'Reload queue JSON bị lỗi: ' + String(err)
      );
    }

    removed.reload_queue =
      !!reloadQueue[REMOVE_YEN3_ID_];

    delete reloadQueue[REMOVE_YEN3_ID_];

    if (Object.keys(reloadQueue).length) {
      props.setProperty(
        'TANGTHU_DRIVE_RELOAD_QUEUE_V1',
        JSON.stringify(reloadQueue)
      );
    } else {
      props.deleteProperty(
        'TANGTHU_DRIVE_RELOAD_QUEUE_V1'
      );
    }
  }

  return removed;
}


/* =====================================================
   DESTRUCTIVE OPERATION
===================================================== */

function removeYen3() {
  var lock = LockService.getScriptLock();
  lock.waitLock(PRIORITY_LOCK_MS);

  try {
    // Recheck all identities immediately before deletion.
    var check = removeYen3Preflight_();

    priorityLog_(
      'REMOVE YEN3 PREFLIGHT' +
      ' | generations=' +
      check.inventory.generation_count +
      ' | loose_objects=' +
      check.inventory.loose_object_count
    );

    // 1. Delete snapshot and OPDS through the new Worker API.
    var workerResult = removeYen3DeleteWorkerShelf_();

    // 2. Verify that R2 and OPDS are actually empty.
    var verifyResult = removeYen3VerifyDeleted_();

    priorityLog_(
      'REMOVE YEN3 WORKER VERIFIED | ' +
      JSON.stringify(verifyResult)
    );

    // 3. Remove shelf config only after successful R2 deletion.
    var config = readConfig_();

    var index = -1;

    for (var i = 0; i < (config.branches || []).length; i++) {
      if (
        String(config.branches[i].id || '') ===
        REMOVE_YEN3_ID_
      ) {
        index = i;
        break;
      }
    }

    if (index >= 0) {
      var branch = config.branches[index];

      if (
        String(branch.display_name || '') !==
          REMOVE_YEN3_NAME_ ||
        Number(branch.shelf_no) !==
          REMOVE_YEN3_SHELF_NO_ ||
        String(branch.root_folder_id || '') !==
          REMOVE_YEN3_ROOT_ID_
      ) {
        throw new Error(
          'Config identity thay đổi trong lúc xử lý. Dừng.'
        );
      }

      config.branches.splice(index, 1);

      writeConfig_(
        config,
        'TÀNG THƯ: remove shelf ' +
        REMOVE_YEN3_NAME_ +
        ' (' + REMOVE_YEN3_ID_ + ')'
      );
    }

    // 4. Clear only Yến 3 scheduler state.
    var stateResult = removeYen3ClearPriorityState_();

    var result = {
      ok: true,
      shelf: REMOVE_YEN3_NAME_,
      shelf_no: REMOVE_YEN3_SHELF_NO_,
      branch_id: REMOVE_YEN3_ID_,

      worker: workerResult,
      verified: verifyResult,

      config_removed: index >= 0,
      state: stateResult,

      drive_source_retained: true,

      next_step:
        'Đăng ký lại Sách Yến 3 và quét lại từ Google Drive.'
    };

    priorityLog_(
      'REMOVE YEN3 COMPLETE | ' +
      JSON.stringify(result)
    );

    Logger.log(JSON.stringify(result, null, 2));

    return result;

  } finally {
    lock.releaseLock();
  }
}
