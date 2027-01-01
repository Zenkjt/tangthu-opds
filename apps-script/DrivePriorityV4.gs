/**
 * TÀNG THƯ — V4 priority scheduler
 *
 * Reuses V4 helpers already present in Code.gs:
 *   readConfig_, loadBranchState_, saveBranchState_, normalizeBranchState_,
 *   listDriveFolder_, fingerprintDriveItems_, dispatchGitHubBuild_,
 *   loadFullSnapshot_, saveFullSnapshot_, findBranchById_.
 *
 * This file owns the active driveCheck trigger after setupDrivePriorityTrigger().
 */

var PRIORITY_STATE_KEY = 'TANGTHU_DRIVE_PRIORITY_STATE_V2';
var PARTIAL_BUILD_QUEUE_TOKEN_KEY = 'TANGTHU_BUILD_SYNC_TOKEN';
var PRIORITY_LOCK_MS = 30000;
var PARTIAL_BUILD_QUEUE_LOCK_WAIT_MS = 180000;
var PRIORITY_EXECUTION_SLICE_MS = 50 * 1000;
// New-shelf scan burst: keep Apps Script execution below its hard runtime limit,
// leaving headroom for state persistence, R2 manifest publication and build dispatch.
var NEW_SHELF_SCAN_BUDGET_MS = 4.5 * 60 * 1000;
var PRIORITY_SHELF_BUDGET_MS = 15 * 60 * 1000; // L3 only; manual Refresh has no shelf-time cap.
var REFRESH_COOLDOWN_MS = 60 * 1000;
var PRIORITY_CONTINUATION_HANDLER = 'driveCheckContinuation';

// New R2 snapshot generations use one page per 1,000 metadata items.
var R2_SNAPSHOT_BATCH_TARGET_ITEMS_ = 1000;
var R2_SNAPSHOT_BATCH_VERSION_ = 1;

var PRIORITY_INTERVAL_MS = {
  1: 30 * 60 * 1000,
  2: 2 * 24 * 60 * 60 * 1000,
  3: 7 * 24 * 60 * 60 * 1000
};

var PRIORITY_INITIAL_BY_BRANCH_ID = {
  // Level 1 — active / priority shelves
  'g-254dec45f9f5': 1, // Anchi
  'g-06d0e00b3242': 1, // Anki's book
  'g-c68a5b860492': 1, // BOOK
  'g-88ec7bbc132e': 1, // eNaga001
  'g-3866bf2d8817': 1, // FeliciaLee
  'g-ce119ee8fc4e': 1, // Haideng
  'g-ada02031c0e8': 1, // Harry's eBooks
  'g-9fa3e571d7a9': 1, // j test
  'g-54210b545fac': 1, // Kindle của Kai
  'g-64500837f691': 1, // Naga001
  'g-c53efe3d7bac': 1, // Ptrungtu
  'g-2d6efaf4ad21': 1, // Quin ít đọc
  'g-f1d3dceed019': 1, // Sách hay
  'g-69f1b7458b70': 3, // Tàng thư của Khang
  'g-23a8c631e3a0': 1, // Tủ sách của Ca
  'g-9effdaafa5b1': 1, // Tủ sách x3
  'g-f5a27f2a7738': 1, // Zenkjt - đang đọc

  // Level 2 — low activity
  'g-f03ca237d866': 2, // Crosspoint font
  'g-b9f7fc7f2ef5': 2, // Font ttf
  'g-25055a4c346e': 2, // My Ebook

  // Level 3 — rare / storage
  'g-d1dab15254f7': 3, // Azw3 books
  'g-b2ab7cafc708': 3, // Epub books
  'g-ca0b16750af1': 3, // Kho NCN bigg
  'g-e9c5b9a59505': 3, // Kiếm hiệp
  'g-5e02def128e3': 3, // Lịch sử
  'g-1044e1117a3b': 3, // Mobi books
  'g-299c4e2273dd': 3, // Thich Nhat Hanh
  'g-b6e2c678097a': 3  // Truyen chu
};

function priorityLog_(message) {
  Logger.log('[DrivePriority] ' + message);
}

/**
 * MANUAL PRIORITY CONTROL
 *
 * Edit only these 2 values, then Run -> setShelfPriorityManual.
 * Priority: 1 = every 30m, 2 = every 2 days, 3 = every 7 days.
 *
 * This changes the current saved priority without resetting baseline,
 * fingerprints, cursor, or any pending quick/full scan checkpoint.
 */
function setShelfPriorityManual() {
  var shelfName = 'Tàng thư của Khang';
  var newPriority = 3;

  if (![1, 2, 3].includes(Number(newPriority))) {
    throw new Error('newPriority must be 1, 2, or 3.');
  }

  var config = readConfig_();
  var branch = null;
  for (var i = 0; i < config.branches.length; i++) {
    if (String(config.branches[i].display_name || '').trim() === String(shelfName).trim()) {
      branch = config.branches[i];
      break;
    }
  }

  if (!branch) {
    throw new Error('Shelf not found: ' + shelfName);
  }

  var enabled = config.branches.filter(function(b) { return b.enabled; });
  var state = loadPriorityState_(enabled);
  var id = String(branch.id);
  var entry = state.branches[id];

  if (!entry) {
    throw new Error('Priority state not found for shelf: ' + shelfName);
  }

  var oldPriority = Number(entry.priority || 1);
  entry.priority = Number(newPriority);
  entry.locked = Number(newPriority) === 1;

  // Deliberately preserve baseline, last_scan, fingerprint and all
  // quick/full checkpoint fields. Priority is a scheduling setting only.
  savePriorityState_(state);

  priorityLog_(
    'MANUAL PRIORITY ' + shelfName +
    ' | L' + oldPriority + ' -> L' + Number(newPriority) +
    ' | baseline=' + !!entry.baseline_complete +
    ' | checkpoint=' + (hasPendingPriorityScan_(entry) ? 'PENDING' : 'NONE')
  );

  return {
    ok: true,
    shelf: shelfName,
    old_priority: oldPriority,
    new_priority: Number(newPriority),
    baseline_complete: !!entry.baseline_complete,
    checkpoint_pending: hasPendingPriorityScan_(entry)
  };
}

function priorityElapsed_(startedAt) {
  return ((Date.now() - startedAt) / 1000).toFixed(1) + 's';
}

function setupDrivePriorityTrigger() {
  var lock = LockService.getScriptLock();
  lock.waitLock(PRIORITY_LOCK_MS);
  try {
    var triggers = ScriptApp.getProjectTriggers();
    var deleted = 0;

    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getHandlerFunction() === 'driveCheck' ||
          triggers[i].getHandlerFunction() === 'driveCheckPriority') {
        ScriptApp.deleteTrigger(triggers[i]);
        deleted++;
      }
    }

    PropertiesService.getScriptProperties().deleteProperty(PRIORITY_STATE_KEY);

    ScriptApp.newTrigger('driveCheckPriority')
      .timeBased()
      .everyMinutes(30)
      .create();

    priorityLog_(
      'SETUP complete; deleted=' + deleted +
      ', trigger=driveCheckPriority, interval=30m, state=' + PRIORITY_STATE_KEY
    );

    return {ok:true, trigger:'driveCheckPriority', interval_minutes:30};
  } finally {
    lock.releaseLock();
  }
}



/** Pause/resume scan triggers without deleting or resetting any scan state. */
function pauseDrivePriorityForQuota() {
  var handlers = ['driveCheckPriority', 'driveCheckPriorityL3', PRIORITY_CONTINUATION_HANDLER];
  var deleted = 0;
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (handlers.indexOf(trigger.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(trigger);
      deleted++;
    }
  });
  priorityLog_('QUOTA PAUSE | deleted_triggers=' + deleted + ' | checkpoint/state preserved');
  return {ok:true, deleted_triggers:deleted, state_preserved:true};
}

function resumeDrivePriorityAfterQuota() {
  var handlers = ['driveCheckPriority', 'driveCheckPriorityL3'];
  var existing = {};
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    existing[trigger.getHandlerFunction()] = true;
  });
  if (!existing.driveCheckPriority) {
    ScriptApp.newTrigger('driveCheckPriority').timeBased().everyMinutes(30).create();
  }
  if (!existing.driveCheckPriorityL3) {
    [2, 10, 18, 26].forEach(function(day) {
      ScriptApp.newTrigger('driveCheckPriorityL3').timeBased()
        .onMonthDay(day).atHour(3).inTimezone('Asia/Ho_Chi_Minh').create();
    });
  }
  priorityLog_('QUOTA RESUME | priority=30m | L3=days 2,10,18,26 at 03:00 Asia/Ho_Chi_Minh | state preserved');
  return {ok:true, state_preserved:true};
}

function driveCheckPriority() {
  var startedAt = Date.now();
  var lock = LockService.getScriptLock();

  if (!lock.tryLock(PRIORITY_LOCK_MS)) {
    priorityLog_('SKIP: another priority check is already running.');
    return {ok:false, skipped:true};
  }

  try {
    var GLOBAL_BUDGET_MS = 300 * 1000;
    var SHELF_BUDGET_MS = 50 * 1000;
    priorityLog_('START | GLOBAL_BUDGET=300000ms | SHELF_BUDGET=50000ms | CHECKPOINT=DRIVE_PAGE');

    var config = readConfig_();
    var allEnabled = config.branches.filter(function(b){ return b.enabled; });
    // Load the complete state first: loadPriorityState_ prunes entries that
    // are not in its argument. L3 belongs to its own weekly scheduler.
    var state = loadPriorityState_(allEnabled);
    var enabled = allEnabled.filter(function(b) {
      return Number(state.branches[String(b.id)].priority || 1) <= 2;
    });

    // Keep manual reload requests for L3 shelves for the weekly L3 runner.
    var forceAll = consumeReloadQueue_();
    var force = {};
    var deferredL3Force = {};
    Object.keys(forceAll).forEach(function(id) {
      var entry = state.branches[String(id)];
      if (entry && Number(entry.priority || 1) === 3) deferredL3Force[id] = forceAll[id];
      else force[id] = forceAll[id];
    });
    if (Object.keys(deferredL3Force).length) {
      PropertiesService.getScriptProperties().setProperty(
        'TANGTHU_DRIVE_RELOAD_QUEUE_V1', JSON.stringify(deferredL3Force)
      );
    }

    var counts = {1:0, 2:0, 3:0};
    enabled.forEach(function(b) {
      var e = state.branches[String(b.id)];
      counts[Number(e.priority || 1)]++;
    });

    priorityLog_(
      'SHELVES=' + enabled.length +
      ' | L1=' + counts[1] +
      ' L2=' + counts[2] +
      ' L3=' + counts[3]
    );

    var processed = 0;
    var changed = [];
    var checked = [];
    var skipped = 0;
    var skippedNames = [];
    var cursor = Number(state.cursor || 0);
    if (cursor < 0 || cursor >= enabled.length) cursor = 0;
    var roundStart = cursor;
    var visitedThisRound = 0;
    var baselineCompleteCount = enabled.filter(function(b) {
      return !!state.branches[String(b.id)].baseline_complete;
    }).length;
    priorityLog_(
      'ROUND START | cursor=' + cursor +
      ' | shelves=' + enabled.length +
      ' | baseline=' + baselineCompleteCount + '/' + enabled.length
    );

    while (visitedThisRound < enabled.length) {
      if (Date.now() - startedAt >= GLOBAL_BUDGET_MS) {
        priorityLog_('TIME BUDGET reached after ' + processed + ' shelves | cursor=' + cursor);
        break;
      }

      var branch = enabled[cursor];
      var id = String(branch.id);
      var e = state.branches[id];
      var p = Number(e.priority || 1);
      // Existing shelves without a page snapshot must be migrated once,
      // regardless of their normal L1/L2/L3 interval.
      var due = isPriorityDue_(e) || !e.snapshot_available;
      var forced = !!force[id];
      var pending = hasPendingPriorityScan_(e);
      var refreshOwned = Array.isArray(state.refresh_queue) && state.refresh_queue.some(function(j){ return String(j.branch_id) === id && ['queued', 'running', 'retry_wait'].indexOf(String(j.status || '')) >= 0; });
      if (refreshOwned) {
        skipped++; skippedNames.push(String(branch.display_name || id) + ' REFRESH_OWNED');
        cursor = (cursor + 1) % enabled.length; visitedThisRound++;
        continue;
      }

      // A pending scan always resumes first, regardless of priority or due time.
      if (!pending && !due && !forced) {
        skipped++;
        skippedNames.push(String(branch.display_name || id) + ' L' + p);
        priorityLog_(
          'SKIP ' + String(branch.display_name || id) +
          ' | L' + p +
          ' | ' + (e.baseline_complete ? 'BASELINE_DONE' : 'NOT_DUE')
        );
        cursor = (cursor + 1) % enabled.length;
        visitedThisRound++;
        continue;
      }

      priorityLog_(
        'SCAN ' + String(branch.display_name || id) +
        ' | L' + p +
        ' | ' + (pending ? 'RESUME' : (forced ? 'FORCED' : (!e.snapshot_available ? 'SNAPSHOT_BOOTSTRAP' : 'DUE')))
      );

      var shelfStartedAt = Date.now();
      var hadSnapshotBeforeScan = !!e.snapshot_available;
      var result;
      try {
        result = scanPriorityShelf_(branch, e, shelfStartedAt, false, SHELF_BUDGET_MS, GLOBAL_BUDGET_MS, startedAt);
      } catch (scanError) {
        // Preserve the active generation and exact Drive page cursor on failure.
        // A failed/ambiguous PUT is retried on the next run using the same R2 key.
        state.cursor = cursor;
        try {
          var recoveredQueue = queuePublishedSnapshot_(state, id, e);
          savePriorityState_(state);
          if (recoveredQueue) priorityLog_('PARTIAL QUEUE RECOVERED AFTER ERROR | branch=' + id);
          priorityLog_('ERROR CHECKPOINT SAVED | branch=' + id +
            ' | generation=' + String(e.r2_snapshot_generation_id || '-') +
            ' | pages=' + ((e.r2_snapshot_page_keys || []).length) +
            ' | folder=' + String(e.full_scan_folder_id || '-') +
            ' | page_token=' + (e.full_scan_page_token ? 'yes' : 'no'));
        } catch (checkpointError) {
          priorityLog_('ERROR CHECKPOINT SAVE FAILED | branch=' + id +
            ' | ' + String(checkpointError));
        }
        throw scanError;
      }

      // The shelf budget is local to this shelf. Checkpoint and move the cursor;
      // do NOT return from the execution. This is the key V4 behavior.
      if (!result.completed) {
        var partialQueued = queuePublishedSnapshot_(state, id, e);
        if (partialQueued && changed.indexOf(id) < 0) changed.push(id);
        priorityLog_('PARTIAL SNAPSHOT ' + (partialQueued ? 'PUBLISHED + QUEUED' : 'UNCHANGED') +
          ' ' + String(branch.display_name || id) +
          ' | snapshot_available=' + !!e.snapshot_available +
          ' | complete=' + !!e.snapshot_complete +
          ' | items=' + Number(e.snapshot_item_count || 0) +
          ' | pages=' + (e.r2_snapshot_page_keys || []).length);
        state.cursor = (cursor + 1) % enabled.length;
        savePriorityState_(state);
        priorityLog_(
          'CHECKPOINT ' + String(branch.display_name || id) +
          ' | processed=' + processed +
          ' | next_cursor=' + state.cursor +
          ' | elapsed=' + priorityElapsed_(startedAt)
        );
        cursor = state.cursor;
        visitedThisRound++;
        continue;
      }

      checked.push(id);
      processed++;

      var snapshotPublicationQueued = queuePublishedSnapshot_(state, id, e);
      var wasChanged = !!result.confirmed_changed;
      var snapshotBootstrapped = !hadSnapshotBeforeScan && !!e.snapshot_available;
      e.fingerprint = result.fingerprint;
      e.last_scan = new Date().toISOString();
      e.item_count = result.item_count;
      e.total_size = result.total_size;
      e.max_modified_time = result.max_modified_time;
      e.scan_queue = null;
      e.visited = {};
      e.item_count_work = 0;
      e.total_size_work = 0;
      e.max_modified_work = '';
      e.scan_folder_id = '';
      e.scan_page_token = '';
      e.full_scan_queue = null;
      e.full_visited = {};
      e.full_rows = null;
      e.full_scan_folder_id = '';
      e.full_scan_page_token = '';

      if (snapshotBootstrapped && changed.indexOf(id) < 0) {
        changed.push(id);
        priorityLog_('SNAPSHOT BOOTSTRAPPED ' + String(branch.display_name || id));
      }

      if (e.baseline_complete) {
        if (wasChanged) {
          e.change_streak = Number(e.change_streak || 0) + 1;
          e.no_change_streak = 0;

          if (e.priority === 3 && e.change_streak >= 2) {
            e.priority = 2;
          }

          if (e.priority === 1) e.locked = true;
          changed.push(id);

          priorityLog_(
            'RESULT ' + String(branch.display_name || id) +
            ' | CHANGED | streak=' + e.change_streak +
            ' | priority=L' + e.priority
          );
        } else {
          e.change_streak = 0;
          e.no_change_streak = Number(e.no_change_streak || 0) + 1;

          if (e.priority === 2 && e.no_change_streak >= 10) {
            e.priority = 3;
          }

          priorityLog_(
            'RESULT ' + String(branch.display_name || id) +
            ' | UNCHANGED | no_change_streak=' + e.no_change_streak +
            ' | priority=L' + e.priority
          );
        }
      } else {
        e.baseline_complete = true;
        e.snapshot_complete = true;
        e.change_streak = 0;
        e.no_change_streak = 0;
        if (changed.indexOf(id) < 0) changed.push(id);

        priorityLog_(
          'RESULT ' + String(branch.display_name || id) +
          ' | BASELINE | items=' + e.item_count +
          ' | size=' + e.total_size +
          ' | priority=L' + e.priority
        );
      }

      if (result.full_scan) applyLargeShelfPriority_(e, id, branch.display_name);

      if ((wasChanged || snapshotBootstrapped) && !snapshotPublicationQueued) {
        enqueuePartialBuildShelf_(state, id);
      }
      state.cursor = (cursor + 1) % enabled.length;
      savePriorityState_(state);
      cursor = state.cursor;
      visitedThisRound++;

      // If the global budget was crossed during the completed shelf, stop here.
      if (Date.now() - startedAt >= GLOBAL_BUDGET_MS) {
        priorityLog_('TIME BUDGET reached after ' + processed + ' shelves | cursor=' + cursor);
        break;
      }
    }

    state.cursor = cursor;
    savePriorityState_(state);
    priorityLog_('PARTIAL BUILD QUEUE | pending=' + Object.keys(state.pending_partial_build).length +
      ' | added=' + changed.length + ' | ids=' + changed.join(','));

    priorityLog_(
      'ROUND END | processed=' + processed +
      ' | skipped=' + skipped +
      ' | changed=' + changed.length +
      ' | next_cursor=' + cursor +
      ' | elapsed=' + priorityElapsed_(startedAt)
    );
    if (skippedNames.length) {
      priorityLog_('SKIP LIST | ' + skippedNames.join(' | '));
    }

    priorityLog_(changed.length
      ? 'PARTIAL BUILD QUEUED | shelves=' + changed.length + ' | automatic dispatch disabled'
      : 'PARTIAL BUILD QUEUE unchanged | no newly changed shelves');

    priorityLog_(
      'END | processed=' + processed +
      ' | skipped=' + skipped +
      ' | changed=' + changed.length +
      ' | next_cursor=' + cursor +
      ' | elapsed=' + priorityElapsed_(startedAt)
    );

    return {
      ok:true,
      completed:true,
      processed:processed,
      checked:checked,
      changed:changed,
      skipped:skipped,
      cursor:cursor
    };
  } finally {
    lock.releaseLock();
  }
}


/** L3 monthly controller; all actual scanning runs through driveCheckContinuation(). */
function setupDrivePriorityL3Trigger() {
  var lock = LockService.getScriptLock();
  lock.waitLock(PRIORITY_LOCK_MS);
  try {
    var triggers = ScriptApp.getProjectTriggers();
    var deleted = 0;
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getHandlerFunction() === 'driveCheckPriorityL3') {
        ScriptApp.deleteTrigger(triggers[i]);
        deleted++;
      }
    }
    [2, 10, 18, 26].forEach(function(day) {
      ScriptApp.newTrigger('driveCheckPriorityL3')
        .timeBased().onMonthDay(day).atHour(3)
        .inTimezone('Asia/Ho_Chi_Minh').create();
    });
    priorityLog_('L3 TRIGGERS SETUP | days=2,10,18,26 | hour=03 | timezone=Asia/Ho_Chi_Minh | deleted=' + deleted + ' | state preserved');
    return {ok:true, trigger:'driveCheckPriorityL3', days:[2,10,18,26], hour:3, timezone:'Asia/Ho_Chi_Minh', state_preserved:true};
  } finally { lock.releaseLock(); }
}

function driveCheckPriorityL3() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(PRIORITY_LOCK_MS)) return {ok:false, skipped:true};
  try {
    var config = readConfig_();
    var allEnabled = config.branches.filter(function(b){ return b.enabled; });
    var state = loadPriorityState_(allEnabled);
    if (!state.l3_job || state.l3_job.status === 'done') {
      var ids = allEnabled.filter(function(b) {
        return Number(state.branches[String(b.id)].priority || 1) === 3;
      }).map(function(b){ return String(b.id); });
      state.l3_job = {
        cycle: Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'),
        queue: ids, index: 0, current_id: '', shelf_used_ms: 0,
        status: ids.length ? 'queued' : 'done', checked: [], changed: [],
        created_at: new Date().toISOString()
      };
      priorityLog_('L3 JOB CREATED | cycle=' + state.l3_job.cycle + ' | shelves=' + ids.length);
    } else {
      state.l3_job.status = 'queued';
      state.l3_job.error_count = 0;
      priorityLog_('L3 JOB RESUME | cycle=' + state.l3_job.cycle + ' | index=' + state.l3_job.index);
    }
    savePriorityState_(state);
    if (state.l3_job.status !== 'done') schedulePriorityContinuation_();
    return {ok:true, queued:true, cycle:state.l3_job.cycle, remaining:state.l3_job.queue.length-state.l3_job.index};
  } finally { lock.releaseLock(); }
}

function pruneRefreshStatus_(state) {
  var rows = state.refresh_status || {};
  var keys = Object.keys(rows).sort(function(a, b) {
    return String((rows[a] || {}).updated_at || (rows[a] || {}).created_at || '').localeCompare(
      String((rows[b] || {}).updated_at || (rows[b] || {}).created_at || '')
    );
  });
  var removable = keys.filter(function(id) {
    var status = String((rows[id] || {}).status || '');
    return ['queued', 'running', 'retry_wait', 'dispatch_pending'].indexOf(status) < 0;
  });
  while (keys.length > 100 && removable.length) {
    var id = removable.shift();
    delete rows[id];
    keys = keys.filter(function(key) { return key !== id; });
  }
  state.refresh_status = rows;
}

function setRefreshStatus_(state, jobId, patch) {
  if (!jobId) return;
  if (!state.refresh_status || typeof state.refresh_status !== 'object') state.refresh_status = {};
  var current = state.refresh_status[jobId] || {job_id:String(jobId)};
  Object.keys(patch || {}).forEach(function(key) { current[key] = patch[key]; });
  current.updated_at = new Date().toISOString();
  state.refresh_status[jobId] = current;
  pruneRefreshStatus_(state);
}

function getRefreshStatus(body) {
  var jobId = String((body || {}).job_id || '').trim();
  var branchId = String((body || {}).branch_id || '').trim();
  if (!jobId) return {ok:false, error:'Thiếu job_id.'};

  try {
    var config = readConfig_();
    var enabled = config.branches.filter(function(b) { return b.enabled; });
    var state = loadPriorityState_(enabled);
    var job = (state.refresh_status || {})[jobId] || null;

    if (!job || (branchId && String(job.branch_id || '') !== branchId)) {
      return {ok:true, found:false};
    }
    return {ok:true, found:true, job:JSON.parse(JSON.stringify(job))};
  } catch (err) {
    return {ok:false, error:String(err)};
  }
}

function driveCheckContinuation() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(PRIORITY_LOCK_MS)) {
    schedulePriorityContinuation_();
    return {ok:false, skipped:true};
  }
  var startedAt = Date.now();
  try {
    var config = readConfig_();
    var enabled = config.branches.filter(function(b){ return b.enabled; });
    var state = loadPriorityState_(enabled);
    var refreshQueue = Array.isArray(state.refresh_queue) ? state.refresh_queue : [];
    var l3Job = state.l3_job;
    var newShelfQueue = Array.isArray(state.new_shelf_queue) ? state.new_shelf_queue : [];

    // Retry a durable build dispatch before spending another scan burst.
    // This covers transient GitHub API failures after a partial manifest was published.
    if (state.partial_build_dispatch_pending &&
        Object.keys(state.pending_partial_build || {}).length) {
      try {
        dispatchPartialBuildWorkflow_({mode:'queue'});
        state.partial_build_dispatch_pending = false;
        savePriorityState_(state);
        priorityLog_('PARTIAL BUILD QUEUE RETRY DISPATCHED BEFORE SCAN');
        schedulePriorityContinuation_();
        return {ok:true, dispatched:true, type:'partial_build_queue_retry'};
      } catch (pendingDispatchError) {
        savePriorityState_(state);
        schedulePriorityContinuation_();
        priorityLog_('PARTIAL BUILD QUEUE RETRY FAILED | ' + String(pendingDispatchError));
        return {ok:false, queued:true, dispatch_error:String(pendingDispatchError)};
      }
    }

    var newShelfIndex = newShelfQueue.findIndex(function(item) {
      return ['queued', 'running', 'retry_wait'].indexOf(String((item || {}).status || '')) >= 0;
    });
    var refreshIndex = refreshQueue.findIndex(function(item) {
      return String((item || {}).status || '') !== 'paused_error';
    });
    // New shelves get first scan priority. L3 and manual Refresh alternate
    // one execution slice at a time so neither queue can starve the other.
    var l3Runnable = !!(l3Job && ['queued', 'running', 'retry_wait'].indexOf(String(l3Job.status || '')) >= 0);
    var refreshRunnable = refreshIndex >= 0;
    var jobType = '';
    if (newShelfIndex >= 0) {
      jobType = 'new_shelf';
    } else if (l3Runnable && refreshRunnable) {
      jobType = state.continuation_last_job_type === 'l3' ? 'refresh' : 'l3';
    } else if (l3Runnable) {
      jobType = 'l3';
    } else if (refreshRunnable) {
      jobType = 'refresh';
    }
    if (jobType === 'l3' || jobType === 'refresh') {
      state.continuation_last_job_type = jobType;
    }
    if (!jobType) {
      if (state.partial_build_dispatch_pending) {
        if (Object.keys(state.pending_partial_build || {}).length) {
          try {
            dispatchPartialBuildWorkflow_({mode:'queue'});
            state.partial_build_dispatch_pending = false;
            savePriorityState_(state);
            removePriorityContinuationTriggers_();
            priorityLog_('PARTIAL BUILD QUEUE RETRY DISPATCHED');
            return {ok:true, dispatched:true, type:'partial_build_queue'};
          } catch (queueDispatchError) {
            savePriorityState_(state);
            schedulePriorityContinuation_();
            priorityLog_('PARTIAL BUILD QUEUE RETRY FAILED | ' + String(queueDispatchError));
            return {ok:false, queued:true, dispatch_error:String(queueDispatchError)};
          }
        }
        state.partial_build_dispatch_pending = false;
      }
      delete state.continuation_pending;
      savePriorityState_(state);
      removePriorityContinuationTriggers_();
      return {ok:true, idle:true, paused_refresh_jobs:refreshQueue.length};
    }

    var id, branch, entry, job;
    if (jobType === 'new_shelf') {
      job = newShelfQueue[newShelfIndex]; id = String(job.branch_id);
      updateNewShelfStatus_(state, job.job_id, {status:'running', error_count:Number(job.error_count || 0)});
    } else if (jobType === 'refresh') {
      job = refreshQueue[refreshIndex]; id = String(job.branch_id);
    } else {
      job = l3Job;
      if (!job.current_id) job.current_id = String(job.queue[job.index] || '');
      id = job.current_id;
    }
    branch = findBranchById_(config, id);
    entry = state.branches[id];
    if (!branch || !entry || !branch.enabled) {
      priorityLog_('CONTINUATION DROP | type=' + jobType + ' | branch=' + id + ' | reason=missing_or_disabled');
      if (jobType === 'new_shelf') {
        newShelfQueue.splice(newShelfIndex, 1);
        updateNewShelfStatus_(state, job.job_id, {status:'failed', last_error:'Tủ không còn hoạt động.'});
      } else if (jobType === 'refresh') {
        refreshQueue.splice(refreshIndex, 1);
        setRefreshStatus_(state, job.job_id, {branch_id:id, status:'failed', last_error:'Tủ không còn hoạt động.'});
      } else { job.index++; job.current_id=''; job.shelf_used_ms=0; }
      state.refresh_queue = refreshQueue; savePriorityState_(state);
      schedulePriorityContinuation_();
      return {ok:true, dropped:true, branch_id:id};
    }
    if (jobType === 'refresh') {
      setRefreshStatus_(state, job.job_id, {branch_id:id, status:'running', error_count:Number(job.error_count || 0)});
    }

    var sliceStart = Date.now();
    var hadSnapshot = !!entry.snapshot_available;
    var result;
    try {
      if (jobType === 'refresh' || jobType === 'new_shelf') {
        // Both manual Refresh and first-time shelf registration use resumable Full Scan.
        var quickMeta = {item_count:Number(entry.item_count || 0), total_size:Number(entry.total_size || 0), max_modified_time:String(entry.max_modified_time || '')};
        var apiKey = PropertiesService.getScriptProperties().getProperty('TANGTHU_GOOGLE_API_KEY');
        if (!apiKey) throw new Error('Apps Script chưa được cấu hình TANGTHU_GOOGLE_API_KEY.');
        var newShelfBudget = jobType === 'new_shelf' ? NEW_SHELF_SCAN_BUDGET_MS : PRIORITY_EXECUTION_SLICE_MS;
        result = scanPriorityFull_(branch, entry, sliceStart, apiKey, quickMeta,
          newShelfBudget, newShelfBudget, sliceStart, jobType === 'new_shelf');
      } else {
        result = scanPriorityShelf_(branch, entry, sliceStart, false,
          PRIORITY_EXECUTION_SLICE_MS, PRIORITY_EXECUTION_SLICE_MS, sliceStart,
          false); // L3 publishes only one complete manifest after Full Scan.
      }
    } catch (err) {
      var errorText = String(err);
      var dailyUrlFetchQuotaExceeded = /urlfetch/i.test(errorText) && /too many times|quá nhiều lần|bị gọi quá nhiều/i.test(errorText);
      job.error_count = dailyUrlFetchQuotaExceeded
        ? Math.max(5, Number(job.error_count || 0) + 1)
        : Number(job.error_count || 0) + 1;
      job.last_error = errorText;
      job.status = (dailyUrlFetchQuotaExceeded || job.error_count >= 5) ? 'paused_error' : 'retry_wait';
      var recoveredQueue = jobType === 'refresh'
        ? queuePublishedSnapshot_(state, id, entry, false)
        : (jobType === 'new_shelf' && Number(entry.r2_snapshot_book_count || 0) > 0
          ? queuePublishedSnapshot_(state, id, entry, true) : false);
      if (jobType === 'refresh') setRefreshStatus_(state, job.job_id, {status:job.status, error_count:job.error_count, last_error:job.last_error});
      if (jobType === 'new_shelf') updateNewShelfStatus_(state, job.job_id, {status:job.status, error_count:job.error_count, last_error:job.last_error});
      savePriorityState_(state);
      if (recoveredQueue && jobType === 'new_shelf') {
        try {
          dispatchPartialBuildWorkflow_({mode:'queue'});
          state.partial_build_dispatch_pending = false;
          updateNewShelfStatus_(state, job.job_id, {
            status:'partial_build_queued', partial_snapshot:true,
            book_count:Number(entry.r2_snapshot_book_count || 0),
            build_dispatched:true, last_error:job.last_error
          });
          savePriorityState_(state);
        } catch (recoveryDispatchError) {
          state.partial_build_dispatch_pending = true;
          savePriorityState_(state);
          priorityLog_('RECOVERED NEW SHELF PARTIAL BUILD DISPATCH FAILED | ' + String(recoveryDispatchError));
        }
      }
      if (recoveredQueue) priorityLog_('PARTIAL QUEUE RECOVERED AFTER CONTINUATION ERROR | branch=' + id);
      var otherRefreshRunnable = refreshQueue.some(function(item, index) {
        return index !== refreshIndex && String((item || {}).status || '') !== 'paused_error';
      });
      var newShelfRunnableAfterError = newShelfQueue.some(function(item, index) {
        return index !== newShelfIndex && ['queued', 'running', 'retry_wait'].indexOf(String((item || {}).status || '')) >= 0;
      });
      var l3RunnableAfterError = !!(l3Job && ['queued', 'running', 'retry_wait'].indexOf(String(l3Job.status || '')) >= 0);
      if (!dailyUrlFetchQuotaExceeded &&
          (job.error_count < 5 || otherRefreshRunnable || newShelfRunnableAfterError || l3RunnableAfterError)) {
        schedulePriorityContinuation_();
      } else {
        removePriorityContinuationTriggers_();
      }
      priorityLog_('CONTINUATION ERROR | type=' + jobType + ' | branch=' + id +
        ' | retry=' + job.error_count + '/5' +
        (dailyUrlFetchQuotaExceeded ? ' | DAILY_URLFETCH_QUOTA_STOP' : '') +
        ' | ' + errorText);
      throw err;
    }

    var elapsed = Date.now() - sliceStart;
    job.shelf_used_ms = Number(job.shelf_used_ms || 0) + elapsed;
    if (!result.completed) {
      var partialQueued = false;
      if (jobType === 'refresh') {
        partialQueued = queuePublishedSnapshot_(state, id, entry, false);
      } else if (jobType === 'new_shelf' && Number(entry.r2_snapshot_book_count || 0) > 0) {
        partialQueued = queuePublishedSnapshot_(state, id, entry, true);
      }
      if (jobType === 'l3' && job.shelf_used_ms >= PRIORITY_SHELF_BUDGET_MS) {
        job.shelf_used_ms = 0;
        job.pause_reason = '15m_shelf_budget';
        priorityLog_('SHELF YIELD 15M | type=' + jobType + ' | branch=' + id + ' | checkpoint saved');
      }
      if (jobType === 'refresh') {
        state.refresh_queue = refreshQueue;
        setRefreshStatus_(state, job.job_id, {status:'running', error_count:Number(job.error_count || 0)});
      } else if (jobType === 'new_shelf') {
        job.status='running';
        updateNewShelfStatus_(state, job.job_id, {status:'running', shelf_elapsed_ms:job.shelf_used_ms});
      } else { job.status='running'; job.current_id=id; }
      savePriorityState_(state);
      if (jobType === 'new_shelf' && partialQueued) {
        try {
          dispatchPartialBuildWorkflow_({mode:'queue'});
          state.partial_build_dispatch_pending = false;
          updateNewShelfStatus_(state, job.job_id, {
            status:'partial_build_queued', partial_snapshot:true,
            book_count:Number(entry.r2_snapshot_book_count || 0),
            build_dispatched:true, last_error:''
          });
          savePriorityState_(state);
          priorityLog_('NEW SHELF PARTIAL BUILD DISPATCHED | branch=' + id +
            ' | books=' + Number(entry.r2_snapshot_book_count || 0));
        } catch (partialDispatchError) {
          state.partial_build_dispatch_pending = true;
          updateNewShelfStatus_(state, job.job_id, {
            status:'partial_build_dispatch_error', partial_snapshot:true,
            build_dispatched:false, last_error:String(partialDispatchError)
          });
          savePriorityState_(state);
          priorityLog_('NEW SHELF PARTIAL BUILD DISPATCH FAILED; QUEUE RETAINED | branch=' + id +
            ' | ' + String(partialDispatchError));
        }
      }
      schedulePriorityContinuation_();
      return {ok:true, queued:true, type:jobType, branch_id:id,
        shelf_elapsed_ms:job.shelf_used_ms, partial_build_queued:partialQueued};
    }

    var hasPublishableBooks = Number(entry.r2_snapshot_book_count || 0) > 0;
    var snapshotPublicationQueued = (jobType === 'new_shelf' && !hasPublishableBooks)
      ? false : queuePublishedSnapshot_(state, id, entry, jobType !== 'refresh');
    priorityFinalizeShelf_(entry, result, hadSnapshot, jobType, id);
    var shelfNeedsPartialBuild = jobType === 'new_shelf'
      ? hasPublishableBooks
      : (!!result.confirmed_changed || !hadSnapshot || snapshotPublicationQueued);
    if (shelfNeedsPartialBuild && !snapshotPublicationQueued) enqueuePartialBuildShelf_(state, id);
    if (jobType === 'new_shelf') {
      newShelfQueue.splice(newShelfIndex, 1);
      state.new_shelf_queue = newShelfQueue;
      updateNewShelfStatus_(state, job.job_id, {
        branch_id:id,
        status:hasPublishableBooks ? 'scan_completed' : 'scanned_no_books',
        changed:hasPublishableBooks, build_dispatched:false,
        book_count:Number(entry.r2_snapshot_book_count || 0),
        error_count:0, last_error:'', completed_at:new Date().toISOString()
      });
      priorityLog_('NEW SHELF SCAN COMPLETE | branch=' + id + ' | build_queue=' + !!shelfNeedsPartialBuild);
    } else if (jobType === 'refresh') {
      refreshQueue.splice(refreshIndex, 1); state.refresh_queue = refreshQueue;
      setRefreshStatus_(state, job.job_id, {
        branch_id:id, status:shelfNeedsPartialBuild ? 'dispatch_pending' : 'completed',
        changed:!!shelfNeedsPartialBuild, build_dispatched:false, error_count:0, last_error:''
      });
      priorityLog_('REFRESH COMPLETE | branch=' + id + ' | changed=' + !!result.confirmed_changed + ' | isolated_build=' + shelfNeedsPartialBuild);
    } else {
      job.checked.push(id);
      if (shelfNeedsPartialBuild) {
        job.changed.push(id);
        job.dispatch_pending_id = '';
      }
      job.index++; job.current_id=''; job.shelf_used_ms=0; job.status = job.index >= job.queue.length ? 'done' : 'queued';
      priorityLog_('L3 SHELF COMPLETE | branch=' + id + ' | changed=' + !!result.confirmed_changed + ' | next=' + job.index + '/' + job.queue.length);
    }
    savePriorityState_(state);
    if ((jobType === 'new_shelf' || jobType === 'refresh') && shelfNeedsPartialBuild) {
      try {
        // The shared durable queue coalesces pending shelves. The workflow ACKs
        // only after a successful Pages deployment, so replaced pending runs lose no work.
        dispatchPartialBuildWorkflow_({mode:'queue'});
        state.partial_build_dispatch_pending = false;
        if (jobType === 'new_shelf') updateNewShelfStatus_(state, job.job_id, {status:'build_queued', build_dispatched:true, last_error:''});
        else setRefreshStatus_(state, job.job_id, {status:'build_queued', changed:true, build_dispatched:true, last_error:''});
        priorityLog_('PARTIAL QUEUE BUILD DISPATCHED | type=' + jobType + ' | branch=' + id);
      } catch (dispatchError) {
        state.partial_build_dispatch_pending = true;
        if (jobType === 'new_shelf') updateNewShelfStatus_(state, job.job_id, {status:'build_dispatch_error', build_dispatched:false, last_error:String(dispatchError)});
        else setRefreshStatus_(state, job.job_id, {status:'dispatch_error', changed:true, build_dispatched:false, last_error:String(dispatchError)});
        priorityLog_('PARTIAL QUEUE DISPATCH FAILED; DURABLE QUEUE RETAINED | branch=' + id + ' | ' + String(dispatchError));
      }
      savePriorityState_(state);
    }
    var hasRunnableRefresh = refreshQueue.some(function(item) {
      return String((item || {}).status || '') !== 'paused_error';
    });
    var hasRunnableNewShelf = newShelfQueue.some(function(item) {
      return ['queued', 'running', 'retry_wait'].indexOf(String((item || {}).status || '')) >= 0;
    });
    var l3RunnableAfterJob = !!(l3Job && ['queued', 'running', 'retry_wait'].indexOf(String(l3Job.status || '')) >= 0);
    if (hasRunnableNewShelf || hasRunnableRefresh || l3RunnableAfterJob || state.partial_build_dispatch_pending) schedulePriorityContinuation_();
    else removePriorityContinuationTriggers_();
    return {ok:true, completed:true, type:jobType, branch_id:id};
  } finally { lock.releaseLock(); }
}

function priorityFinalizeShelf_(entry, result, hadSnapshot, jobType, id) {
  var wasChanged = !!result.confirmed_changed;
  entry.fingerprint = result.fingerprint || entry.fingerprint || '';
  entry.last_scan = new Date().toISOString();
  entry.item_count = Number(result.item_count || entry.item_count || 0);
  entry.total_size = Number(result.total_size || entry.total_size || 0);
  entry.max_modified_time = String(result.max_modified_time || entry.max_modified_time || '');
  entry.baseline_complete = true;
  entry.snapshot_complete = true;
  entry.scan_queue = null; entry.visited = {};
  entry.item_count_work = 0; entry.total_size_work = 0; entry.max_modified_work = '';
  entry.scan_folder_id = ''; entry.scan_page_token = '';
  entry.full_scan_queue = null; entry.full_visited = {};
  entry.full_scan_folder_id = ''; entry.full_scan_page_token = '';
  if (!hadSnapshot) entry.snapshot_available = true;
  // Only scheduled L3 observations affect automatic priority streaks.
  // A user-requested Refresh updates the baseline but is not an observation.
  if (jobType === 'l3') {
    if (wasChanged) {
      entry.change_streak = Number(entry.change_streak || 0) + 1;
      entry.no_change_streak = 0;
      if (Number(entry.priority || 1) === 3 && entry.change_streak >= 2) entry.priority = 2;
    } else {
      entry.change_streak = 0;
      entry.no_change_streak = Number(entry.no_change_streak || 0) + 1;
      if (Number(entry.priority || 1) === 2 && entry.no_change_streak >= 10) entry.priority = 3;
    }
  }
  if (result.full_scan) applyLargeShelfPriority_(entry, id, '');
}

// Classify a large shelf once, after a successful Full Scan. The marker keeps
// the size rule from undoing the existing L3 -> L2 activity promotion later.
function applyLargeShelfPriority_(entry, id, shelfName) {
  var itemCount = Number(entry.item_count || 0);
  if (itemCount <= 1000 || entry.large_shelf_auto_l3) return false;

  var oldPriority = Number(entry.priority || 1);
  entry.large_shelf_auto_l3 = true;
  entry.priority = 3;
  entry.locked = false;
  priorityLog_('LARGE SHELF AUTO-DEMOTED | shelf=' + String(shelfName || id) +
    ' | items=' + itemCount + ' | L' + oldPriority + ' -> L3');
  return true;
}

function schedulePriorityContinuation_() {
  // .after() creates a one-shot trigger. After it fires Apps Script can leave
  // its trigger record visible as Disabled; getProjectTriggers() may still
  // return that record. Never treat handler-name existence as proof that a
  // usable continuation is armed: replace every old record unconditionally.
  removePriorityContinuationTriggers_();
  var trigger = ScriptApp.newTrigger(PRIORITY_CONTINUATION_HANDLER)
    .timeBased().after(60 * 1000).create();
  priorityLog_('CONTINUATION REARMED | handler=' + PRIORITY_CONTINUATION_HANDLER +
    ' | trigger=' + trigger.getUniqueId() + ' | delay=60s');
  return trigger;
}

function removePriorityContinuationTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === PRIORITY_CONTINUATION_HANDLER) ScriptApp.deleteTrigger(t);
  });
}

// Refresh and new-shelf queues share the durable continuation worker.
// The scheduler always replaces the one-shot trigger, including disabled remnants.
function scheduleRefreshContinuation_() {
  var trigger = schedulePriorityContinuation_();
  priorityLog_('REFRESH CONTINUATION REQUESTED | trigger=' + trigger.getUniqueId());
  return trigger;
}

function enqueueNewShelfFastLane_(branchId) {
  var id = String(branchId || '').trim();
  if (!id) throw new Error('Thiếu branch_id cho New Shelf Fast Lane.');
  var config = readConfig_();
  var enabled = config.branches.filter(function(b) { return b.enabled; });
  var state = loadPriorityState_(enabled);
  var entry = state.branches[id];
  if (entry && entry.baseline_complete && entry.snapshot_complete && entry.snapshot_available) {
    enqueuePartialBuildShelf_(state, id);
    savePriorityState_(state);
    try {
      dispatchPartialBuildWorkflow_({mode:'queue'});
      state.partial_build_dispatch_pending = false;
    } catch (dispatchError) {
      state.partial_build_dispatch_pending = true;
      savePriorityState_(state);
      schedulePriorityContinuation_();
      priorityLog_('NEW SHELF RETRY BUILD DISPATCH FAILED | branch=' + id + ' | ' + String(dispatchError));
    }
    return {ok:true, queued:true, already_scanned:true, branch_id:id, queue_position:0};
  }
  var existing = state.new_shelf_queue.filter(function(row) {
    return String((row || {}).branch_id || '') === id;
  })[0];
  if (existing) {
    existing.status = 'queued';
    existing.error_count = 0;
  } else {
    var jobId = Utilities.getUuid();
    var createdAt = new Date().toISOString();
    state.new_shelf_queue.push({
      job_id:jobId, branch_id:id, status:'queued', shelf_used_ms:0,
      error_count:0, created_at:createdAt
    });
    state.new_shelf_status[jobId] = {
      job_id:jobId, branch_id:id, status:'queued', created_at:createdAt,
      updated_at:createdAt, build_dispatched:false
    };
  }
  savePriorityState_(state);
  scheduleRefreshContinuation_();
  priorityLog_('NEW SHELF FAST LANE QUEUED | branch=' + id + ' | queue=' + state.new_shelf_queue.length);
  return {ok:true, queued:true, branch_id:id, queue_position:state.new_shelf_queue.length};
}

function updateNewShelfStatus_(state, jobId, patch) {
  if (!state.new_shelf_status || typeof state.new_shelf_status !== 'object') state.new_shelf_status = {};
  var current = state.new_shelf_status[jobId] || {job_id:String(jobId)};
  Object.keys(patch || {}).forEach(function(key) { current[key] = patch[key]; });
  current.updated_at = new Date().toISOString();
  state.new_shelf_status[jobId] = current;
  var keys = Object.keys(state.new_shelf_status).sort(function(a, b) {
    return String(state.new_shelf_status[a].updated_at || '').localeCompare(String(state.new_shelf_status[b].updated_at || ''));
  });
  var removable = keys.filter(function(key) {
    return ['queued', 'running', 'retry_wait'].indexOf(String(state.new_shelf_status[key].status || '')) < 0;
  });
  while (keys.length > 100 && removable.length) {
    var oldId = removable.shift();
    delete state.new_shelf_status[oldId];
    keys = keys.filter(function(key) { return key !== oldId; });
  }
}

function reloadShelf(e) {
  var body = e && e.action ? e : {};
  var id = String(body.branch_id || body.shelf_id || '').trim();
  if (!id) return {ok:false, error:'Thiếu branch_id.'};
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(PRIORITY_LOCK_MS)) return {ok:false, busy:true, queued:false, error:'Hệ thống đang xử lý tác vụ khác; Refresh chưa được xếp hàng. Hãy thử lại sau.'};
  try {
    var config = readConfig_();
    var branch = findBranchById_(config, id);
    if (!branch || !branch.enabled) return {ok:false, error:'Không tìm thấy tủ sách đang hoạt động.'};
    var enabled = config.branches.filter(function(b){return b.enabled;});
    var state = loadPriorityState_(enabled);
    var entry = state.branches[id];

    // Manual Refresh is not available for L3 shelves.
    if (Number(entry && entry.priority || 1) === 3) {
      priorityLog_('REFRESH REJECTED | L3 shelf=' + id);
      return {ok:false, rejected:true, branch_id:id, error:'Refresh không áp dụng cho tủ L3.'};
    }

    var queue = Array.isArray(state.refresh_queue) ? state.refresh_queue : [];
    var existingJob = queue.filter(function(j){return String(j.branch_id) === id;})[0];
    if (existingJob) {
      if (!existingJob.job_id) existingJob.job_id = Utilities.getUuid();
      existingJob.error_count = 0; existingJob.status = 'queued';
      var existingStatus = (state.refresh_status || {})[existingJob.job_id];
      setRefreshStatus_(state, existingJob.job_id, {
        branch_id:id, status:'queued', changed:false, build_dispatched:false,
        created_at:existingStatus && existingStatus.created_at || existingJob.created_at || new Date().toISOString(),
        error_count:0, last_error:''
      });
      savePriorityState_(state); scheduleRefreshContinuation_();
      return {ok:true, queued:true, duplicate:true, job_id:existingJob.job_id, branch_id:id, display_name:branch.display_name};
    }

    // Global cooldown prevents rapid consecutive manual Refresh requests.
    var now = Date.now();
    var lastRefreshAt = Number(state.refresh_last_requested_at || 0);
    var cooldownRemaining = REFRESH_COOLDOWN_MS - (now - lastRefreshAt);
    if (lastRefreshAt && cooldownRemaining > 0) {
      var waitSeconds = Math.ceil(cooldownRemaining / 1000);
      priorityLog_('REFRESH REJECTED | cooldown=' + waitSeconds + 's | shelf=' + id);
      return {ok:false, cooldown:true, branch_id:id,
        error:'Refresh vừa được yêu cầu gần đây. Vui lòng đợi ' + waitSeconds + ' giây rồi thử lại.'};
    }

    var jobId = Utilities.getUuid();
    var createdAt = new Date(now).toISOString();
    queue.push({job_id:jobId, branch_id:id, status:'queued', shelf_used_ms:0, error_count:0, created_at:createdAt});
    state.refresh_queue = queue;
    state.refresh_last_requested_at = now;
    setRefreshStatus_(state, jobId, {
      branch_id:id, status:'queued', changed:false, build_dispatched:false,
      created_at:createdAt, error_count:0, last_error:''
    });
    savePriorityState_(state);
    scheduleRefreshContinuation_();
    priorityLog_('REFRESH QUEUED | branch=' + id + ' | job=' + jobId + ' | name=' + String(branch.display_name || id));
    return {ok:true, queued:true, job_id:jobId, branch_id:id, display_name:branch.display_name,
      message:'Đã đưa Refresh vào hàng đợi. Full Scan sẽ tự tiếp tục theo checkpoint; mỗi lát chạy tối đa 50 giây, không giới hạn tổng thời gian quét.'};
  } finally { lock.releaseLock(); }
}

function reloadShelfById_(id) {
  return reloadShelf({branch_id:id});
}

function loadReloadQueue_() {
  var raw = PropertiesService.getScriptProperties().getProperty('TANGTHU_DRIVE_RELOAD_QUEUE_V1');
  if (!raw) return {};
  try { return JSON.parse(raw) || {}; } catch (_) { return {}; }
}
function consumeReloadQueue_() {
  var props = PropertiesService.getScriptProperties();
  var q = loadReloadQueue_();
  props.deleteProperty('TANGTHU_DRIVE_RELOAD_QUEUE_V1');
  return q;
}

var PRIORITY_STATE_FILE_KEY = 'TANGTHU_DRIVE_PRIORITY_STATE_FILE_ID';
var PRIORITY_STATE_FILE_NAME = 'TANGTHU_DRIVE_PRIORITY_STATE_V2.json';

/**
 * Large scan checkpoints belong in a Drive file, not Script Properties.
 * Script Properties has a small per-value and total storage quota.
 */
function loadPriorityStateRaw_() {
  var props = PropertiesService.getScriptProperties();
  var fileId = props.getProperty(PRIORITY_STATE_FILE_KEY);
  var file = null;
  var folder = tangThuSystemFolder_();

  if (fileId) {
    try {
      file = DriveApp.getFileById(fileId);
      file.moveTo(folder);
      return file.getBlob().getDataAsString('UTF-8');
    } catch (err) {
      priorityLog_('STATE FILE pointer unavailable; searching TangThu_System and legacy root.');
    }
  }

  var files = folder.getFilesByName(PRIORITY_STATE_FILE_NAME);
  if (files.hasNext()) {
    file = files.next();
    props.setProperty(PRIORITY_STATE_FILE_KEY, file.getId());
    return file.getBlob().getDataAsString('UTF-8');
  }

  files = DriveApp.getRootFolder().getFilesByName(PRIORITY_STATE_FILE_NAME);
  if (files.hasNext()) {
    file = files.next();
    file.moveTo(folder);
    props.setProperty(PRIORITY_STATE_FILE_KEY, file.getId());
    return file.getBlob().getDataAsString('UTF-8');
  }

  return props.getProperty(PRIORITY_STATE_KEY);
}

function savePriorityStateRaw_(raw) {
  var props = PropertiesService.getScriptProperties();
  var fileId = props.getProperty(PRIORITY_STATE_FILE_KEY);
  var file = null;
  var folder = tangThuSystemFolder_();

  if (fileId) {
    try {
      file = DriveApp.getFileById(fileId);
      file.moveTo(folder);
      file.setContent(raw);
      return;
    } catch (err) {
      priorityLog_('STATE FILE unavailable; searching TangThu_System.');
    }
  }

  var files = folder.getFilesByName(PRIORITY_STATE_FILE_NAME);
  if (files.hasNext()) {
    file = files.next();
    file.setContent(raw);
  } else {
    files = DriveApp.getRootFolder().getFilesByName(PRIORITY_STATE_FILE_NAME);
    if (files.hasNext()) {
      file = files.next();
      file.moveTo(folder);
      file.setContent(raw);
    } else {
      file = folder.createFile(PRIORITY_STATE_FILE_NAME, raw, MimeType.PLAIN_TEXT);
    }
  }

  props.deleteProperty(PRIORITY_STATE_KEY);
  props.setProperty(PRIORITY_STATE_FILE_KEY, file.getId());
}

function loadPriorityState_(enabled) {
  var raw = loadPriorityStateRaw_();
  var state = raw ? JSON.parse(raw) : {version:2, cursor:0, branches:{}};

  if (!state.branches) state.branches = {};
  if (!state.pending_partial_build || typeof state.pending_partial_build !== 'object') state.pending_partial_build = {};
  if (state.cursor == null) state.cursor = 0;
  if (!Array.isArray(state.refresh_queue)) state.refresh_queue = [];
  if (!Array.isArray(state.new_shelf_queue)) state.new_shelf_queue = [];
  if (!state.new_shelf_status || typeof state.new_shelf_status !== 'object') state.new_shelf_status = {};
  if (!state.refresh_status || typeof state.refresh_status !== 'object') state.refresh_status = {};

  var valid = {};
  enabled.forEach(function(b){
    var id = String(b.id);
    valid[id] = true;

    if (!state.branches[id]) {
      var priority = Number(PRIORITY_INITIAL_BY_BRANCH_ID[id] || 1);

      state.branches[id] = {
        priority: priority,
        locked: priority === 1,
        baseline_complete:false,
        fingerprint:'',
        last_scan:'',
        change_streak:0,
        no_change_streak:0,
        item_count:0,
        total_size:0,
        max_modified_time:'',
        scan_queue:null,
        visited:{},
        item_count_work:0,
        total_size_work:0,
        max_modified_work:'',
        scan_folder_id:'',
        scan_page_token:'',
        full_scan_queue:null,
        full_visited:{},
        full_digest_work:'',
        full_count_work:0,
        full_scan_folder_id:'',
        full_scan_page_token:''
      };

      priorityLog_(
        'INIT ' + String(b.display_name || id) +
        ' -> L' + priority
      );
    }
  });

  Object.keys(state.branches).forEach(function(id){
    if (!valid[id]) delete state.branches[id];
  });

  state.version = 3;
  return state;
}

function savePriorityState_(state) {
  savePriorityStateRaw_(JSON.stringify(state));
}

function isPriorityDue_(e) {
  if (!e.last_scan) return true;
  var p = Number(e.priority || 1);
  return Date.now() - new Date(e.last_scan).getTime() >= PRIORITY_INTERVAL_MS[p];
}


function priorityDriveFolderPage_(folderId, pageToken, apiKey) {
  var accessToken = ScriptApp.getOAuthToken();
  var params =
    'q=' + encodeURIComponent(
      "'" + String(folderId).replace(/'/g, "\\'") + "' in parents and trashed = false"
    ) +
    '&pageSize=1000' +
    '&includeItemsFromAllDrives=true' +
    '&supportsAllDrives=true' +
    '&corpora=allDrives' +
    '&fields=' + encodeURIComponent(
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,webContentLink)'
    );

  if (pageToken) {
    params += '&pageToken=' + encodeURIComponent(pageToken);
  }

  var response = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files?' + params,
    {
      method: 'get',
      muteHttpExceptions: true,
      headers: {
        Authorization: 'Bearer ' + accessToken,
        Accept: 'application/json'
      }
    }
  );

  var status = response.getResponseCode();
  var bodyText = response.getContentText() || '{}';
  var body;

  try {
    body = JSON.parse(bodyText);
  } catch (err) {
    body = {};
  }

  if (status !== 200) {
    return {
      ok: false,
      error: 'HTTP ' + status + ' ' + bodyText
    };
  }

  return {
    ok: true,
    files: body.files || [],
    nextPageToken: String(body.nextPageToken || '')
  };
}


function fingerprintDriveItems_(rows) {
  var normalized = (rows || []).map(function(row) {
    return [
      String(row.id || ''),
      String(row.parent || ''),
      String(row.name || ''),
      String(row.mime || ''),
      String(row.size || ''),
      String(row.modified || ''),
      String(row.created || ''),
      String(row.checksum || ''),
      row.folder ? '1' : '0'
    ].join('\u001f');
  });

  normalized.sort();

  var bytes = Utilities.newBlob(normalized.join('\n')).getBytes();
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    bytes
  );

  return digest.map(function(b) {
    var n = b < 0 ? b + 256 : b;
    return ('0' + n.toString(16)).slice(-2);
  }).join('');
}


function enqueuePartialBuildShelf_(state, shelfId) {
  if (!state.pending_partial_build || typeof state.pending_partial_build !== 'object') state.pending_partial_build = {};
  var id = String(shelfId || '');
  if (!id) return;
  var previous = state.pending_partial_build[id] || {};
  state.pending_partial_build[id] = {version:Number(previous.version || 0) + 1, detected_at:new Date().toISOString()};
}

function validatePartialBuildQueueToken_(body) {
  var expected = PropertiesService.getScriptProperties().getProperty(PARTIAL_BUILD_QUEUE_TOKEN_KEY) || '';
  var supplied = String((body || {}).token || '');
  if (!expected || !supplied || expected !== supplied) throw new Error('Unauthorized partial build queue request.');
}

function getPartialBuildQueue_(body) {
  validatePartialBuildQueueToken_(body);
  var lock = LockService.getScriptLock(); lock.waitLock(PARTIAL_BUILD_QUEUE_LOCK_WAIT_MS);
  try {
    var config = readConfig_();
    var enabled = config.branches.filter(function(b) { return b.enabled; });
    var state = loadPriorityState_(enabled);
    var snapshot = Object.keys(state.pending_partial_build || {}).sort().map(function(id) {
      var row = state.pending_partial_build[id] || {};
      return {shelf_id:id, version:Number(row.version || 0), detected_at:String(row.detected_at || '')};
    });
    return {ok:true, snapshot:snapshot, shelves:snapshot.map(function(row) { return row.shelf_id; })};
  } finally { lock.releaseLock(); }
}

function ackPartialBuildQueue_(body) {
  validatePartialBuildQueueToken_(body);
  var snapshot = Array.isArray(body.snapshot) ? body.snapshot : [];
  var lock = LockService.getScriptLock(); lock.waitLock(PARTIAL_BUILD_QUEUE_LOCK_WAIT_MS);
  try {
    var config = readConfig_();
    var enabled = config.branches.filter(function(b) { return b.enabled; });
    var state = loadPriorityState_(enabled);
    var queue = state.pending_partial_build || {}; var cleared = [];
    snapshot.forEach(function(row) {
      var id = String((row || {}).shelf_id || ''); var version = Number((row || {}).version || 0);
      if (id && queue[id] && Number(queue[id].version || 0) === version) { delete queue[id]; cleared.push(id); }
    });
    state.pending_partial_build = queue; savePriorityState_(state);
    return {ok:true, cleared:cleared, remaining:Object.keys(queue).length};
  } finally { lock.releaseLock(); }
}

function hasPendingPriorityScan_(entry) {
  return !!(entry.scan_queue || entry.full_scan_queue || entry.scan_folder_id || entry.full_scan_folder_id || entry.scan_page_token || entry.full_scan_page_token);
}

function scanPriorityShelf_(branch, entry, shelfStartedAt, forceFull, shelfBudgetMs, globalBudgetMs, globalStartedAt, publishPartialManifest) {
  if (publishPartialManifest !== false) publishPartialManifest = true;
  var apiKey = PropertiesService.getScriptProperties().getProperty('TANGTHU_GOOGLE_API_KEY');
  if (!apiKey) throw new Error('Apps Script chưa được cấu hình TANGTHU_GOOGLE_API_KEY.');

  if (entry.full_scan_queue) {
    var resumedQuick = {
      item_count: Number(entry.item_count_work || 0),
      total_size: Number(entry.total_size_work || 0),
      max_modified_time: String(entry.max_modified_work || '')
    };
    return scanPriorityFull_(branch, entry, shelfStartedAt, apiKey, resumedQuick, shelfBudgetMs, globalBudgetMs, globalStartedAt, publishPartialManifest);
  }

  // Initial baseline is a single resumable FULL scan. Do not spend a second
  // complete traversal on QUICK before any complete fingerprint exists.
  if (!entry.baseline_complete || !entry.snapshot_available) {
    priorityLog_('BASELINE/SNAPSHOT START ' + String(branch.display_name || branch.id) +
      ' | baseline=' + (entry.baseline_complete ? 'DONE' : 'PENDING') +
      ' | snapshot=' + (entry.snapshot_available ? 'RESUME' : 'NEW'));
    return scanPriorityFull_(branch, entry, shelfStartedAt, apiKey,
      {item_count:0,total_size:0,max_modified_time:''},
      shelfBudgetMs, globalBudgetMs, globalStartedAt, publishPartialManifest);
  }

  var quick = scanPriorityQuick_(branch, entry, shelfStartedAt, apiKey, shelfBudgetMs, globalBudgetMs, globalStartedAt);
  if (!quick.completed) return quick;

  var quickChanged = !entry.baseline_complete ||
    quick.item_count !== Number(entry.item_count || 0) ||
    quick.total_size !== Number(entry.total_size || 0) ||
    quick.max_modified_time !== String(entry.max_modified_time || '');

  priorityLog_(
    'QUICK ' + String(branch.display_name || branch.id) +
    ' | items=' + quick.item_count +
    ' | size=' + quick.total_size +
    ' | max_modified=' + quick.max_modified_time +
    ' | changed=' + quickChanged
  );

  if (!forceFull && entry.baseline_complete && !quickChanged) {
    return {completed:true, confirmed_changed:false, fingerprint:entry.fingerprint || '', item_count:quick.item_count, total_size:quick.total_size, max_modified_time:quick.max_modified_time};
  }

  priorityLog_(
    'FULL ' + String(branch.display_name || branch.id) +
    ' | reason=' + (forceFull ? 'forced' : (entry.baseline_complete ? 'quick_changed' : 'baseline'))
  );

  return scanPriorityFull_(branch, entry, shelfStartedAt, apiKey, quick, shelfBudgetMs, globalBudgetMs, globalStartedAt, publishPartialManifest);
}

function scanPriorityQuick_(branch, entry, shelfStartedAt, apiKey, shelfBudgetMs, globalBudgetMs, globalStartedAt) {
  var queue = entry.scan_queue || [String(branch.root_folder_id)];
  var visited = entry.visited || {};
  var itemCount = Number(entry.item_count_work || 0);
  var totalSize = Number(entry.total_size_work || 0);
  var maxModified = String(entry.max_modified_work || '');
  var currentFolderId = String(entry.scan_folder_id || '');
  var currentPageToken = String(entry.scan_page_token || '');

  while (true) {
    // Finish a drained queue before checking the time budget.
    // This prevents a completed scan from being checkpointed as pending.
    if (!currentFolderId) {
      while (queue.length && visited[String(queue[0])]) queue.shift();
      if (!queue.length) {
        return {
          completed:true,
          item_count:itemCount,
          total_size:totalSize,
          max_modified_time:maxModified
        };
      }
    }

    if ((Date.now() - globalStartedAt) >= globalBudgetMs || (Date.now() - shelfStartedAt) >= shelfBudgetMs) {
      entry.scan_queue = queue;
      entry.visited = visited;
      entry.scan_folder_id = currentFolderId;
      entry.scan_page_token = currentPageToken;
      entry.item_count_work = itemCount;
      entry.total_size_work = totalSize;
      entry.max_modified_work = maxModified;
      priorityLog_('CHECKPOINT-QUICK ' + String(branch.display_name || branch.id) +
        ' | items=' + itemCount + ' | queue=' + queue.length +
        ' | folder=' + (currentFolderId || '-') +
        ' | page_token=' + (currentPageToken ? 'yes' : 'no') +
        ' | shelf_elapsed=' + priorityElapsed_(shelfStartedAt) +
        ' | global_elapsed=' + priorityElapsed_(globalStartedAt));
      return {completed:false};
    }

    if (!currentFolderId) {
      currentFolderId = String(queue.shift());
      currentPageToken = '';
      if (visited[currentFolderId]) {
        currentFolderId = '';
        continue;
      }
    }

    var result = priorityDriveFolderPage_(currentFolderId, currentPageToken, apiKey);
    if (!result.ok) throw new Error('Google Drive scan thất bại: ' + result.error);

    (result.files || []).forEach(function(file) {
      itemCount++;
      if (file.size != null && file.size !== '') totalSize += Number(file.size) || 0;
      var modified = String(file.modifiedTime || '');
      if (modified > maxModified) maxModified = modified;
      if (file.mimeType === 'application/vnd.google-apps.folder') {
        queue.push(String(file.id));
      }
    });

    currentPageToken = String(result.nextPageToken || '');
    if (!currentPageToken) {
      visited[currentFolderId] = true;
      currentFolderId = '';
    }
  }
}


function digestBytesToHex_(bytes) {
  return bytes.map(function(b) {
    var n = b < 0 ? b + 256 : b;
    return ('0' + n.toString(16)).slice(-2);
  }).join('');
}

function hexToDigestBytes_(hex) {
  var bytes = [];
  hex = String(hex || '');
  for (var i = 0; i < 64; i += 2) {
    var part = hex.slice(i, i + 2);
    bytes.push(part ? parseInt(part, 16) : 0);
  }
  while (bytes.length < 32) bytes.push(0);
  return bytes.slice(0, 32);
}

function addDigestBytes_(acc, digest) {
  var out = new Array(32);
  var carry = 0;

  for (var i = 31; i >= 0; i--) {
    var sum = Number(acc[i] || 0) + Number(digest[i] || 0) + carry;
    out[i] = sum & 255;
    carry = Math.floor(sum / 256);
  }

  return out;
}

function fingerprintRow_(row) {
  var normalized = [
    String(row.id || ''),
    String(row.parent || ''),
    String(row.name || ''),
    String(row.mime || ''),
    String(row.size || ''),
    String(row.modified || ''),
    String(row.created || ''),
    String(row.checksum || ''),
    row.folder ? '1' : '0'
  ].join('\u001f');

  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.newBlob(normalized).getBytes()
  ).map(function(b) {
    return b < 0 ? b + 256 : b;
  });
}

var SNAPSHOT_MIME = MimeType.PLAIN_TEXT;

// All V4 operational files live in this existing Drive folder.
var TANGTHU_SYSTEM_FOLDER_ID = '1Sjwq0ciRZXmEuIA4JGc_0aE3i2HWkioo';

function tangThuSystemFolder_() {
  return DriveApp.getFolderById(TANGTHU_SYSTEM_FOLDER_ID);
}

/**
 * One-time, non-destructive migration.
 * Moves only V4 state/snapshot files from My Drive root into TangThu_System.
 * Existing Drive file IDs and sharing permissions are preserved.
 * Does not alter triggers, Script Properties, scan checkpoints or fingerprints.
 */
function migratePriorityFilesToSystemFolder() {
  var folder = tangThuSystemFolder_();
  var root = DriveApp.getRootFolder();
  var moved = 0;
  var failed = [];
  var files = root.getFiles();

  while (files.hasNext()) {
    var file = files.next();
    var name = String(file.getName() || '');
    if (name !== PRIORITY_STATE_FILE_NAME && name.indexOf('TANGTHU_SNAPSHOT_') !== 0) continue;

    try {
      file.moveTo(folder);
      moved++;
      priorityLog_('MIGRATE TO TangThu_System | ' + name + ' | id=' + file.getId());
    } catch (err) {
      failed.push(name + ' [' + file.getId() + ']: ' + String(err));
      priorityLog_('MIGRATE FAILED | ' + name + ' | id=' + file.getId() + ' | ' + String(err));
    }
  }

  var stateFiles = folder.getFilesByName(PRIORITY_STATE_FILE_NAME);
  return {
    ok: failed.length === 0,
    folder_id: TANGTHU_SYSTEM_FOLDER_ID,
    moved: moved,
    state_file_in_destination: stateFiles.hasNext(),
    failed: failed
  };
}

/**
 * Cloudflare R2 snapshot V2 adapter.
 *
 * Safe rollout gate:
 *   TANGTHU_R2_SNAPSHOT_ENABLED = "true"
 *
 * Required Script Properties when enabled:
 *   TANGTHU_R2_API_URL   = https://tangthu-storage-api.mienluonngon.workers.dev
 *   TANGTHU_R2_API_TOKEN = the Worker bearer token
 *
 * Every full scan starts a fresh R2 generation. Legacy scan cursors are
 * discarded; snapshot pages and the final manifest are written only to R2.
 * Google Drive is not used as a snapshot destination.
 */
function r2SnapshotEnabled_() {
  return String(PropertiesService.getScriptProperties()
    .getProperty('TANGTHU_R2_SNAPSHOT_ENABLED') || '').toLowerCase() === 'true';
}

function r2SnapshotPut_(key, content) {
  var props = PropertiesService.getScriptProperties();
  var baseUrl = String(props.getProperty('TANGTHU_R2_API_URL') || '').replace(/\/+$/, '');
  var token = String(props.getProperty('TANGTHU_R2_API_TOKEN') || '');
  if (!baseUrl || !token) {
    throw new Error('Thiếu Script Properties TANGTHU_R2_API_URL hoặc TANGTHU_R2_API_TOKEN');
  }

  var encodedKey = String(key).split('/').map(encodeURIComponent).join('/');
  var url = baseUrl + '/v1/objects/' + encodedKey;
  var maxAttempts = 4;
  var delays = [1000, 2000, 4000];
  var lastError = null;

  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    var started = Date.now();
    try {
      var response = UrlFetchApp.fetch(url, {
        method: 'put',
        contentType: 'application/json',
        payload: content,
        headers: {Authorization: 'Bearer ' + token},
        muteHttpExceptions: true
      });
      var status = response.getResponseCode();
      var elapsed = Date.now() - started;

      if (status >= 200 && status < 300) {
        priorityLog_('R2 PUT OK | attempt=' + attempt + '/' + maxAttempts +
          ' | HTTP=' + status + ' | ms=' + elapsed + ' | key=' + key);
        return key;
      }

      var body = response.getContentText().slice(0, 500);
      var retryable = status === 408 || status === 429 || status >= 500;
      lastError = new Error('R2 PUT HTTP ' + status + ': ' + body);
      priorityLog_('R2 PUT HTTP ERROR | attempt=' + attempt + '/' + maxAttempts +
        ' | HTTP=' + status + ' | ms=' + elapsed + ' | retry=' + retryable + ' | key=' + key);
      if (!retryable || attempt === maxAttempts) throw lastError;
    } catch (err) {
      // Transport exceptions (e.g. Address unavailable) have no HTTP response.
      // HTTP errors created above are retried only for 408/429/5xx.
      if (lastError && err === lastError) throw err;
      lastError = err;
      priorityLog_('R2 PUT TRANSPORT ERROR | attempt=' + attempt + '/' + maxAttempts +
        ' | ms=' + (Date.now() - started) + ' | error=' + String(err).slice(0, 300) +
        ' | key=' + key);
      if (attempt === maxAttempts) {
        throw new Error('R2 PUT không kết nối được sau ' + maxAttempts +
          ' lần thử | key=' + key + ' | lỗi cuối: ' + String(lastError));
      }
    }

    Utilities.sleep(delays[attempt - 1]);
  }
  throw lastError || new Error('R2 PUT thất bại không rõ nguyên nhân: ' + key);
}

function r2SnapshotWritePage_(branch, entry, items) {
  var generation = String(entry.r2_snapshot_generation_id || '');
  if (!generation) return null; // Legacy in-flight scan: do not publish a partial R2 generation.

  var pageIndex = Number(entry.r2_snapshot_page_keys.length || 0) + 1;
  var key = 'snapshots/' + String(branch.id) + '/generations/' + generation +
    '/pages/page-' + ('000000' + pageIndex).slice(-6) + '.json';
  r2SnapshotPut_(key, JSON.stringify({items: items}));
  entry.r2_snapshot_page_keys.push(key);
  return key;
}

function r2SnapshotPublishManifest_(branch, entry, complete) {
  var generation = String(entry.r2_snapshot_generation_id || '');
  if (!generation) return false;
  var pages = (entry.r2_snapshot_page_keys || []).slice();
  var manifest = {
    version: 2,
    storage: 'r2',
    branch_id: String(branch.id),
    folder_name: String(branch.display_name || ''),
    generation_id: generation,
    complete: complete === true,
    page_count: pages.length,
    pages: pages,
    item_count: Number(entry.snapshot_item_count || 0),
    updated_at: new Date().toISOString()
  };

  if (manifest.page_count === 0 && manifest.item_count !== 0) {
    throw new Error('R2 manifest không hợp lệ: có item nhưng không có page');
  }
  r2SnapshotPut_('snapshots/' + String(branch.id) + '/manifest.json', JSON.stringify(manifest));
  priorityLog_('R2 SNAPSHOT PUBLISHED | branch=' + branch.id +
    ' | generation=' + generation + ' | pages=' + manifest.page_count +
    ' | items=' + manifest.item_count);

  // Old generations are intentionally retained in R2.
  // Deletion is a manual operation after reviewing auditR2SnapshotGenerations().
  return true;
}

function snapshotPersistPage_(branch, entry, folderId, files) {
  var generation = String(entry.r2_snapshot_generation_id || '');
  if (!generation) {
    throw new Error('R2 snapshot chưa được khởi tạo; từ chối ghi snapshot lên Google Drive.');
  }
  if (!Array.isArray(entry.r2_snapshot_page_keys)) entry.r2_snapshot_page_keys = [];

  var items = (files || []).map(function(file) {
    return {
      id: String(file.id || ''),
      parent_id: String(folderId || ''),
      name: String(file.name || ''),
      mime: String(file.mimeType || ''),
      size: file.size == null ? 0 : Number(file.size),
      modified: String(file.modifiedTime || ''),
      checksum: String(file.md5Checksum || ''),
      folder: file.mimeType === 'application/vnd.google-apps.folder',
      web_content_link: String(file.webContentLink || '')
    };
  });
  if (!items.length) return false;

  r2SnapshotWritePage_(branch, entry, items);
  entry.snapshot_page_index = Number(entry.snapshot_page_index || 0) + 1;
  entry.snapshot_item_count = Number(entry.snapshot_item_count || 0) + items.length;
  return true;
}

/** Write one deterministic batch page without mutating checkpoint state. */
function r2SnapshotWriteBatchPage_(branch, entry, pageIndex, items) {
  var generation = String(entry.r2_snapshot_generation_id || '');
  if (!generation) throw new Error('R2 batch snapshot chưa có generation_id.');
  if (!Array.isArray(items) || !items.length || items.length > R2_SNAPSHOT_BATCH_TARGET_ITEMS_) {
    throw new Error('R2 batch page có số item không hợp lệ: ' + (items && items.length));
  }
  var key = 'snapshots/' + String(branch.id) + '/generations/' + generation +
    '/pages/page-' + ('000000' + pageIndex).slice(-6) + '.json';
  r2SnapshotPut_(key, JSON.stringify({items: items}));
  return key;
}

function queuePublishedSnapshot_(state, shelfId, entry, enqueue) {
  var published = Number(entry.r2_snapshot_published_page_count || 0);
  var queued = Number(entry.r2_snapshot_queued_page_count || 0);
  var finalized = !!entry.r2_snapshot_finalized_pending_queue;
  if (published <= queued && !finalized) return false;

  if (enqueue === false) {
    // Manual Refresh has its own single-shelf workflow; consume this queue marker
    // without adding the shelf to the shared queue.
    entry.r2_snapshot_queued_page_count = published;
    entry.r2_snapshot_finalized_pending_queue = false;
    priorityLog_('PARTIAL SNAPSHOT QUEUE SUPPRESSED FOR SINGLE BUILD | branch=' + shelfId +
      ' | published_pages=' + published + ' | finalized=' + finalized);
    return false;
  }

  enqueuePartialBuildShelf_(state, shelfId);
  entry.r2_snapshot_queued_page_count = published;
  entry.r2_snapshot_finalized_pending_queue = false;
  priorityLog_('PARTIAL SNAPSHOT QUEUED | branch=' + shelfId +
    ' | published_pages=' + published + ' | finalized=' + finalized);
  return true;
}


function priorityIsPublishableBook_(file) {
  if (!file || file.mimeType === 'application/vnd.google-apps.folder') return false;
  var name = String(file.name || '').toLowerCase();
  var size = file.size == null ? 0 : Number(file.size);
  if (!isFinite(size) || size < 0) return false;
  return /\.(epub|mobi|azw3|cbz|lit|chm|prc|pdf|zip|rar|doc|docx|txt|md|cpfont|ttf|otf)$/.test(name);
}

function scanPriorityFull_(branch, entry, shelfStartedAt, apiKey, quick, shelfBudgetMs, globalBudgetMs, globalStartedAt, publishPartialManifest) {
  if (publishPartialManifest !== false) publishPartialManifest = true;
  if (!publishPartialManifest) {
    priorityLog_('R2 PARTIAL MANIFEST DISABLED | branch=' + branch.id + ' | publish=full_only');
  }
  /*
   * Full scan is resumable at Drive API page level.
   * Existing in-flight generations retain their original per-folder page layout.
   * Only newly-created generations use 1,000-item batch pages.
   */
  if (!r2SnapshotEnabled_()) {
    throw new Error('R2 snapshot đang tắt. Không cho phép fallback ghi snapshot lên Google Drive.');
  }
  if (!entry.r2_snapshot_generation_id) {
    entry.snapshot_scan_id = Utilities.getUuid().replace(/-/g, '');
    entry.r2_snapshot_generation_id = entry.snapshot_scan_id;
    entry.r2_snapshot_page_keys = [];
    entry.snapshot_page_index = 0;
    entry.snapshot_item_count = 0;
    entry.r2_snapshot_book_count = 0;
    entry.r2_snapshot_batch_version = R2_SNAPSHOT_BATCH_VERSION_;
    entry.r2_snapshot_batch_buffer = [];
    entry.item_count_work = 0;
    entry.total_size_work = 0;
    entry.max_modified_work = '';
    entry.scan_queue = null;
    entry.visited = {};
    entry.scan_folder_id = '';
    entry.scan_page_token = '';

    // Discard old full-scan checkpoints; preserve configuration, fingerprint
    // baseline and scheduler metadata. No old Drive snapshot is read or deleted.
    entry.full_scan_queue = [String(branch.root_folder_id)];
    entry.full_visited = {};
    entry.full_digest_work = '';
    entry.full_count_work = 0;
    entry.full_scan_folder_id = '';
    entry.full_scan_page_token = '';
    entry.full_rows = null;

    // Keep the currently published manifest active while this generation is scanned.
    // L3 mode does not publish this generation until the Full Scan is complete.
    entry.snapshot_page_file_ids = [];
    entry.snapshot_previous_page_file_ids = [];
    entry.r2_snapshot_published_page_count = 0;
    entry.r2_snapshot_queued_page_count = 0;
    entry.r2_snapshot_finalized_pending_queue = false;

    priorityLog_('R2 FRESH BATCH SCAN START | branch=' + branch.id +
      ' | generation=' + entry.r2_snapshot_generation_id +
      ' | target_items_per_page=' + R2_SNAPSHOT_BATCH_TARGET_ITEMS_);
  }
  if (!Array.isArray(entry.r2_snapshot_page_keys)) entry.r2_snapshot_page_keys = [];
  if (!isFinite(Number(entry.r2_snapshot_book_count))) entry.r2_snapshot_book_count = 0;
  if (!isFinite(Number(entry.r2_snapshot_published_page_count))) entry.r2_snapshot_published_page_count = 0;

  // A generation without the batch marker was started by the previous V4
  // writer. Let it finish in its original format; never mix page layouts.
  var batchMode = Number(entry.r2_snapshot_batch_version || 0) === R2_SNAPSHOT_BATCH_VERSION_;
  var batchBuffer = [];
  if (batchMode) {
    if (!Array.isArray(entry.r2_snapshot_batch_buffer)) {
      if (Number(entry.snapshot_item_count || 0) !== Number(entry.full_count_work || 0)) {
        throw new Error('R2 batch checkpoint thiếu buffer trong khi snapshot_item_count khác full_count_work.');
      }
      entry.r2_snapshot_batch_buffer = [];
    }
    batchBuffer = entry.r2_snapshot_batch_buffer.slice();
    if (batchBuffer.length >= R2_SNAPSHOT_BATCH_TARGET_ITEMS_) {
      throw new Error('R2 batch checkpoint buffer vượt ngưỡng.');
    }
    if (Number(entry.snapshot_page_index || 0) !== entry.r2_snapshot_page_keys.length) {
      throw new Error('R2 batch checkpoint page index không khớp danh sách page keys.');
    }
    if (Number(entry.snapshot_item_count || 0) + batchBuffer.length !== Number(entry.full_count_work || 0)) {
      throw new Error('R2 batch checkpoint item count không khớp: persisted + buffer != full_count_work.');
    }
  }

  // Recover a page PUT that succeeded before its manifest PUT failed.
  var partialPublished = false;
  if (publishPartialManifest && Number(entry.r2_snapshot_published_page_count || 0) < entry.r2_snapshot_page_keys.length) {
    r2SnapshotPublishManifest_(branch, entry, false);
    entry.r2_snapshot_published_page_count = entry.r2_snapshot_page_keys.length;
    entry.snapshot_available = true;
    entry.snapshot_complete = false;
    priorityLog_('R2 PARTIAL MANIFEST RECOVERED | branch=' + branch.id +
      ' | pages=' + entry.r2_snapshot_published_page_count);
  }
  partialPublished = publishPartialManifest && Number(entry.r2_snapshot_published_page_count || 0) >
    Number(entry.r2_snapshot_queued_page_count || 0);

  var queue = entry.full_scan_queue || [String(branch.root_folder_id)];
  var visited = entry.full_visited || {};
  var digest = hexToDigestBytes_(entry.full_digest_work || '');
  var rowCount = Number(entry.full_count_work || 0);
  var currentFolderId = String(entry.full_scan_folder_id || '');
  var currentPageToken = String(entry.full_scan_page_token || '');

  /* Discard checkpoints from the old full_rows implementation. */
  if (entry.full_rows) {
    entry.full_rows = null;
    entry.full_scan_queue = [String(branch.root_folder_id)];
    entry.full_visited = {};
    entry.full_digest_work = '';
    entry.full_count_work = 0;
    entry.full_scan_folder_id = '';
    entry.full_scan_page_token = '';
    queue = entry.full_scan_queue;
    visited = entry.full_visited;
    digest = hexToDigestBytes_('');
    rowCount = 0;
    currentFolderId = '';
    currentPageToken = '';
    if (batchMode) {
      if (entry.r2_snapshot_page_keys.length) {
        throw new Error('Batch generation có full_rows legacy và đã có page; dừng để tránh reset không an toàn.');
      }
      batchBuffer = [];
      entry.r2_snapshot_batch_buffer = [];
    }
  }

  while (true) {
    // Finish a drained queue before checking the time budget.
    if (!currentFolderId) {
      while (queue.length && visited[String(queue[0])]) queue.shift();
      if (!queue.length) break;
    }

    if ((Date.now() - globalStartedAt) >= globalBudgetMs || (Date.now() - shelfStartedAt) >= shelfBudgetMs) {
      // A new shelf must not wait for the 1,000-item batch target. Flush all
      // successfully scanned metadata into a deterministic page at the burst
      // boundary so the first partial build can expose real books.
      if (batchMode && batchBuffer.length && publishPartialManifest) {
        var burstPageIndex = Number(entry.snapshot_page_index || 0) + 1;
        var burstPageKey = r2SnapshotWriteBatchPage_(branch, entry, burstPageIndex, batchBuffer);
        entry.r2_snapshot_page_keys.push(burstPageKey);
        entry.snapshot_page_index = burstPageIndex;
        entry.snapshot_item_count = Number(entry.snapshot_item_count || 0) + batchBuffer.length;
        entry.r2_snapshot_batch_buffer = [];
        batchBuffer = [];
      }
      if (publishPartialManifest && entry.r2_snapshot_page_keys.length > 0 &&
          Number(entry.r2_snapshot_published_page_count || 0) < entry.r2_snapshot_page_keys.length) {
        r2SnapshotPublishManifest_(branch, entry, false);
        entry.r2_snapshot_published_page_count = entry.r2_snapshot_page_keys.length;
        entry.snapshot_available = true;
        entry.snapshot_complete = false;
        partialPublished = true;
        priorityLog_('R2 PARTIAL SNAPSHOT PUBLISHED AT BUDGET | branch=' + branch.id +
          ' | pages=' + entry.r2_snapshot_published_page_count +
          ' | items=' + entry.snapshot_item_count +
          ' | books=' + Number(entry.r2_snapshot_book_count || 0));
      }
      entry.full_scan_queue = queue;
      entry.full_visited = visited;
      entry.full_digest_work = digestBytesToHex_(digest);
      entry.full_count_work = rowCount;
      entry.full_scan_folder_id = currentFolderId;
      entry.full_scan_page_token = currentPageToken;
      entry.full_rows = null;
      if (batchMode) entry.r2_snapshot_batch_buffer = batchBuffer.slice();
      priorityLog_('CHECKPOINT-FULL ' + String(branch.display_name || branch.id) +
        ' | rows=' + rowCount +
        ' | persisted_items=' + Number(entry.snapshot_item_count || 0) +
        ' | buffered_items=' + (batchMode ? batchBuffer.length : 0) +
        ' | queue=' + queue.length +
        ' | folder=' + (currentFolderId || '-') +
        ' | page_token=' + (currentPageToken ? 'yes' : 'no') +
        ' | shelf_elapsed=' + priorityElapsed_(shelfStartedAt) +
        ' | global_elapsed=' + priorityElapsed_(globalStartedAt));
      return {completed:false};
    }

    if (!currentFolderId) {
      currentFolderId = String(queue.shift());
      currentPageToken = '';
      if (visited[currentFolderId]) {
        currentFolderId = '';
        continue;
      }
    }

    // Critical checkpoint: queue.shift() has already removed this folder.
    // Save it as the in-flight folder BEFORE the Drive request so a transport
    // error can resume this exact folder/page instead of losing it.
    entry.full_scan_queue = queue;
    entry.full_visited = visited;
    entry.full_scan_folder_id = currentFolderId;
    entry.full_scan_page_token = currentPageToken;
    if (batchMode) entry.r2_snapshot_batch_buffer = batchBuffer.slice();

    var result = priorityDriveFolderPage_(currentFolderId, currentPageToken, apiKey);
    if (!result.ok) {
      throw new Error('Google Drive full scan thất bại: ' + result.error);
    }

    // Preserve the original replay cursor semantics: do not advance digest,
    // row count, queue or Drive cursor until all snapshot writes succeed.
    entry.full_scan_queue = queue;
    entry.full_visited = visited;
    entry.full_digest_work = digestBytesToHex_(digest);
    entry.full_count_work = rowCount;
    entry.full_scan_folder_id = currentFolderId;
    entry.full_scan_page_token = currentPageToken;
    entry.full_rows = null;

    // Prepare fingerprint and traversal changes locally. They are committed
    // only after the snapshot page PUT succeeds.
    // Only now commit Drive traversal and fingerprint progress. If a PUT had
    // an ambiguous outcome, the saved pre-GET cursor replays this same API page;
    // the deterministic R2 key makes the retry idempotent.
    var nextDigest = digest;
    var nextRowCount = rowCount;
    var nextBookCount = Number(entry.r2_snapshot_book_count || 0);
    var foldersToAdd = [];
    (result.files || []).forEach(function(file) {
      if (priorityIsPublishableBook_(file)) nextBookCount++;
      var row = {
        id: String(file.id || ''),
        parent: currentFolderId,
        name: String(file.name || ''),
        mime: String(file.mimeType || ''),
        size: file.size == null ? '' : String(file.size),
        modified: String(file.modifiedTime || ''),
        created: String(file.createdTime || ''),
        checksum: String(file.md5Checksum || ''),
        folder: file.mimeType === 'application/vnd.google-apps.folder'
      };
      nextDigest = addDigestBytes_(nextDigest, fingerprintRow_(row));
      nextRowCount++;
      if (row.folder) foldersToAdd.push(String(file.id));
    });

    var pageWritten = false;
    var nextPageKeys = null;
    var nextSnapshotItemCount = Number(entry.snapshot_item_count || 0);
    var nextSnapshotPageIndex = Number(entry.snapshot_page_index || 0);
    var nextBatchBuffer = batchMode ? batchBuffer.slice() : null;

    if (batchMode) {
      var newItems = [];
      (result.files || []).forEach(function(file) {
        var isFolder = file.mimeType === 'application/vnd.google-apps.folder';
        newItems.push({
          id: String(file.id || ''),
          parent_id: String(currentFolderId || ''),
          name: String(file.name || ''),
          mime: String(file.mimeType || ''),
          size: file.size == null ? 0 : Number(file.size),
          modified: String(file.modifiedTime || ''),
          checksum: String(file.md5Checksum || ''),
          folder: isFolder,
          web_content_link: String(file.webContentLink || '')
        });
      });
      nextBatchBuffer = nextBatchBuffer.concat(newItems);
      if (nextBatchBuffer.length >= R2_SNAPSHOT_BATCH_TARGET_ITEMS_) {
        var batchItems = nextBatchBuffer.slice(0, R2_SNAPSHOT_BATCH_TARGET_ITEMS_);
        var pageIndex = Number(entry.snapshot_page_index || 0) + 1;
        var batchKey = r2SnapshotWriteBatchPage_(branch, entry, pageIndex, batchItems);
        nextPageKeys = entry.r2_snapshot_page_keys.slice();
        nextPageKeys.push(batchKey);
        nextSnapshotItemCount += batchItems.length;
        nextSnapshotPageIndex = pageIndex;
        nextBatchBuffer = nextBatchBuffer.slice(R2_SNAPSHOT_BATCH_TARGET_ITEMS_);
        pageWritten = true;
      }
    } else {
      pageWritten = snapshotPersistPage_(branch, entry, currentFolderId, result.files || []);
      nextPageKeys = entry.r2_snapshot_page_keys;
      nextSnapshotItemCount = Number(entry.snapshot_item_count || 0);
      nextSnapshotPageIndex = Number(entry.snapshot_page_index || 0);
    }

    if (batchMode) {
      if (!nextPageKeys) nextPageKeys = entry.r2_snapshot_page_keys.slice();
      entry.r2_snapshot_page_keys = nextPageKeys;
      entry.snapshot_item_count = nextSnapshotItemCount;
      entry.snapshot_page_index = nextSnapshotPageIndex;
      entry.r2_snapshot_batch_buffer = nextBatchBuffer;
      batchBuffer = nextBatchBuffer;
    }

    foldersToAdd.forEach(function(folderId) { queue.push(folderId); });
    currentPageToken = String(result.nextPageToken || '');
    if (!currentPageToken) {
      visited[currentFolderId] = true;
      currentFolderId = '';
    }
    digest = nextDigest;
    rowCount = nextRowCount;
    entry.r2_snapshot_book_count = nextBookCount;

    entry.full_scan_queue = queue;
    entry.full_visited = visited;
    entry.full_digest_work = digestBytesToHex_(digest);
    entry.full_count_work = rowCount;
    entry.full_scan_folder_id = currentFolderId;
    entry.full_scan_page_token = currentPageToken;
    entry.full_rows = null;

    if (pageWritten && publishPartialManifest) {
      r2SnapshotPublishManifest_(branch, entry, false);
      entry.r2_snapshot_published_page_count = entry.r2_snapshot_page_keys.length;
      entry.snapshot_available = true;
      entry.snapshot_complete = false;
      partialPublished = true;
      priorityLog_('R2 PARTIAL SNAPSHOT PUBLISHED | branch=' + branch.id +
        ' | pages=' + entry.r2_snapshot_published_page_count +
        ' | items=' + entry.snapshot_item_count);
    }
  }

  // Flush the last short page only when the Drive traversal is complete.
  if (batchMode && batchBuffer.length) {
    var finalPageIndex = Number(entry.snapshot_page_index || 0) + 1;
    var finalKey = r2SnapshotWriteBatchPage_(branch, entry, finalPageIndex, batchBuffer);
    entry.r2_snapshot_page_keys.push(finalKey);
    entry.snapshot_page_index = finalPageIndex;
    entry.snapshot_item_count = Number(entry.snapshot_item_count || 0) + batchBuffer.length;
    entry.r2_snapshot_batch_buffer = [];
    batchBuffer = [];
  }

  if (batchMode && Number(entry.snapshot_item_count || 0) !== rowCount) {
    throw new Error('R2 snapshot item count mismatch: persisted=' + Number(entry.snapshot_item_count || 0) +
      ' scanned=' + rowCount + ' buffered=' + batchBuffer.length);
  }

  var fingerprint = String(rowCount) + ':' + digestBytesToHex_(digest);
  var confirmedChanged = !!entry.fingerprint && fingerprint !== entry.fingerprint;

  // Publish the final state. A final queue version protects complete=true
  // from an in-flight build that consumed an older partial manifest.
  var finalSnapshotPageCount = entry.r2_snapshot_page_keys.length;
  var partialGenerationFinalized = finalSnapshotPageCount > 0;
  r2SnapshotPublishManifest_(branch, entry, true);
  entry.snapshot_available = true;
  entry.snapshot_complete = true;
  if (partialGenerationFinalized) entry.r2_snapshot_finalized_pending_queue = true;
  entry.r2_snapshot_generation_id = '';
  entry.r2_snapshot_page_keys = [];
  entry.r2_snapshot_published_page_count = 0;
  entry.r2_snapshot_queued_page_count = 0;
  entry.snapshot_previous_page_file_ids = [];
  delete entry.r2_snapshot_batch_version;
  delete entry.r2_snapshot_batch_buffer;
  priorityLog_('R2 SNAPSHOT ACTIVE | branch=' + branch.id + ' | snapshot stored only in R2');

  entry.full_scan_queue = null;
  entry.full_visited = {};
  entry.full_digest_work = '';
  entry.full_count_work = 0;
  entry.full_scan_folder_id = '';
  entry.full_scan_page_token = '';
  entry.full_rows = null;

  priorityLog_(
    'FULL DONE ' + String(branch.display_name || branch.id) +
    ' | rows=' + rowCount +
    ' | pages=' + finalSnapshotPageCount +
    ' | confirmed_changed=' + confirmedChanged
  );

  return {
    completed:true,
    full_scan:true,
    confirmed_changed:confirmedChanged,
    partial_published:partialPublished,
    partial_generation_finalized:partialGenerationFinalized,
    fingerprint:fingerprint,
    item_count:rowCount,
    total_size:quick.total_size,
    max_modified_time:quick.max_modified_time
  };
}
