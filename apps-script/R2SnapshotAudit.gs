
/**
 * Read the priority-state file without moving it or changing Script Properties.
 */
function auditReadPriorityState_() {
  var props = PropertiesService.getScriptProperties();
  var fileId = props.getProperty(PRIORITY_STATE_FILE_KEY);
  var folder = tangThuSystemFolder_();
  var file = null;

  if (fileId) {
    try {
      file = DriveApp.getFileById(fileId);
      return file.getBlob().getDataAsString('UTF-8');
    } catch (err) {
      // Fall through to read-only filename lookup.
    }
  }

  var files = folder.getFilesByName(PRIORITY_STATE_FILE_NAME);
  if (files.hasNext()) {
    return files.next().getBlob().getDataAsString('UTF-8');
  }

  files = DriveApp.getRootFolder().getFilesByName(PRIORITY_STATE_FILE_NAME);
  if (files.hasNext()) {
    return files.next().getBlob().getDataAsString('UTF-8');
  }

  return props.getProperty(PRIORITY_STATE_KEY);
}

/**
 * Read-only R2 Snapshot audit.
 *
 * Run auditR2SnapshotGenerations() from the Apps Script editor.
 * This function NEVER deletes or modifies R2 objects or priority state.
 *
 * Output is written to the execution log. Only generations marked
 * CANDIDATE_OLD_UNREFERENCED should be considered for manual review.
 */
function auditR2SnapshotGenerations() {
  var props = PropertiesService.getScriptProperties();
  var baseUrl = String(props.getProperty('TANGTHU_R2_API_URL') || '').replace(/\/+$/, '');
  var token = String(props.getProperty('TANGTHU_R2_API_TOKEN') || '');

  if (!baseUrl || !token) {
    throw new Error('Thiếu Script Properties TANGTHU_R2_API_URL hoặc TANGTHU_R2_API_TOKEN.');
  }

  var config = readConfig_();
  var branches = config.branches || [];
  var rawState = auditReadPriorityState_();
  var state = rawState ? JSON.parse(rawState) : {branches: {}};
  if (!state.branches || typeof state.branches !== 'object') state.branches = {};

  var report = {
    generated_at: new Date().toISOString(),
    read_only: true,
    branch_count: branches.length,
    generation_count: 0,
    candidates_count: 0,
    branches: []
  };

  priorityLog_('R2 AUDIT START | branches=' + branches.length + ' | READ ONLY');

  branches.forEach(function(branch) {
    var branchId = String(branch.id || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(branchId)) {
      priorityLog_('R2 AUDIT SKIP | invalid branch id=' + branchId);
      return;
    }

    var entry = state.branches[branchId] || null;
    var writerGeneration = String(entry && entry.r2_snapshot_generation_id || '');
    var generations = [];
    var looseObjects = [];
    var manifest = null;
    var cursor = '';
    var pageCount = 0;

    do {
      var url = baseUrl + '/v1/snapshots/' +
        encodeURIComponent(branchId) + '/inventory';
      if (cursor) url += '?cursor=' + encodeURIComponent(cursor);

      var response = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: {Authorization: 'Bearer ' + token},
        muteHttpExceptions: true
      });
      var status = response.getResponseCode();
      var body = response.getContentText();

      if (status < 200 || status >= 300) {
        throw new Error('R2 inventory HTTP ' + status +
          ' | branch=' + branchId + ' | ' + body.slice(0, 500));
      }

      var data = JSON.parse(body);
      if (data.success !== true || String(data.branch_id || '') !== branchId) {
        throw new Error('R2 inventory response không hợp lệ | branch=' + branchId);
      }

      if (pageCount === 0) manifest = data.manifest || null;
      (data.generation_prefixes || []).forEach(function(prefix) {
        generations.push(String(prefix));
      });
      (data.loose_objects || []).forEach(function(object) {
        looseObjects.push(object);
      });

      cursor = data.truncated ? String(data.cursor || '') : '';
      if (data.truncated && !cursor) {
        throw new Error('R2 inventory thiếu cursor khi truncated=true | branch=' + branchId);
      }
      pageCount++;
      if (pageCount > 100) {
        throw new Error('R2 inventory vượt quá 100 trang | branch=' + branchId);
      }
    } while (cursor);

    var manifestGeneration = String(manifest && manifest.generation_id || '');
    var seenManifestGeneration = false;
    var branchReport = {
      branch_id: branchId,
      shelf: String(branch.display_name || branchId),
      enabled: branch.enabled === true,
      manifest_generation: manifestGeneration,
      manifest_complete: manifest ? manifest.complete === true : false,
      writer_generation: writerGeneration,
      state_entry_found: !!entry,
      generations: [],
      loose_objects: looseObjects
    };

    generations.sort();
    generations.forEach(function(prefix) {
      var generationId = prefix.slice(('snapshots/' + branchId + '/generations/').length)
        .replace(/\/+$/, '');
      if (!generationId || generationId.indexOf('/') >= 0) return;

      var classification;
      if (!entry) {
        classification = 'REVIEW_STATE_UNKNOWN';
      } else if (generationId === manifestGeneration && generationId === writerGeneration) {
        classification = 'KEEP_MANIFEST_AND_WRITING';
      } else if (generationId === manifestGeneration) {
        classification = 'KEEP_MANIFEST';
      } else if (generationId === writerGeneration) {
        classification = 'KEEP_WRITING';
      } else {
        classification = 'CANDIDATE_OLD_UNREFERENCED';
      }

      if (generationId === manifestGeneration) seenManifestGeneration = true;
      var item = {
        generation_id: generationId,
        classification: classification,
        r2_path: prefix
      };
      branchReport.generations.push(item);
      report.generation_count++;
      if (classification === 'CANDIDATE_OLD_UNREFERENCED') report.candidates_count++;

      priorityLog_('R2 AUDIT | ' + branchReport.shelf +
        ' | ' + classification + ' | ' + prefix);
    });

    if (manifestGeneration && !seenManifestGeneration) {
      branchReport.warning = 'MANIFEST_GENERATION_PREFIX_NOT_FOUND';
      priorityLog_('R2 AUDIT WARNING | ' + branchReport.shelf +
        ' | manifest generation prefix not found: ' + manifestGeneration);
    }

    looseObjects.forEach(function(object) {
      priorityLog_('R2 AUDIT LOOSE OBJECT | ' + branchReport.shelf +
        ' | ' + String(object.key || ''));
    });

    report.branches.push(branchReport);
    priorityLog_('R2 AUDIT SHELF DONE | ' + branchReport.shelf +
      ' | generations=' + branchReport.generations.length +
      ' | loose_objects=' + looseObjects.length);
  });

  priorityLog_('R2 AUDIT DONE | generations=' + report.generation_count +
    ' | candidates=' + report.candidates_count +
    ' | READ ONLY');
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}
