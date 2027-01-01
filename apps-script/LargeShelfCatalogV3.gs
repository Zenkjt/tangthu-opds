/**
 * TANG THU — GENERIC LARGE SHELF CATALOG V3
 * One reusable scanner + raw catalog audit for any registered shelf.
 *
 * Dependencies in the main Tàng Thư Apps Script project:
 *   readConfig_()
 *   tangThuSystemFolder_()
 *   r2SnapshotPut_()
 *
 * Usage:
 *   configureLargeShelfV3("g-xxxxxxxxxxxx");
 *   startLargeShelfV3Scan();
 *   statusLargeShelfV3Scan();
 *   resumeLargeShelfV3Scan();
 *   startLargeShelfV3Audit();
 *   statusLargeShelfV3Audit();
 *
 * One active shelf job at a time. Each shelf has an isolated checkpoint
 * property and R2 prefix. This script does not alter branches.json,
 * legacy DrivePriority state, or existing Catalog V3 generations.
 */

var LSV3 = {
  CONFIG_PROP: 'TANGTHU_LARGE_SHELF_V3_CONFIG',
  ACTIVE_PROP: 'TANGTHU_LARGE_SHELF_V3_ACTIVE_BRANCH',
  PREFIX: 'checkpoints/large-shelf-v3/',
  HANDLER: 'runLargeShelfV3Scan',
  AUDIT_HANDLER: 'runLargeShelfV3Audit',
  SLICE_MS: 38000,
  PARALLEL: 4,
  PAGE_SIZE: 1000,
  AUDIT_BATCH: 12,
  FOLDER_MIME: 'application/vnd.google-apps.folder',
  BOOK_EXT: {epub:1,pdf:1,mobi:1,azw:1,azw3:1,kepub:1,fb2:1,cbz:1,cbr:1,txt:1,rtf:1,doc:1,docx:1}
};

function lsv3Prop_(branchId, suffix) {
  return 'TANGTHU_LSV3_' + String(branchId).replace(/[^a-zA-Z0-9_-]/g, '_') + '_' + suffix;
}
function lsv3ReadConfig_() {
  var raw = PropertiesService.getScriptProperties().getProperty(LSV3.CONFIG_PROP);
  if (!raw) throw new Error('Chưa cấu hình tủ. Chạy configureLargeShelfV3(branch_id) trước.');
  var c = JSON.parse(raw);
  if (!c.branch_id || !c.root_folder_id) throw new Error('Cấu hình tủ thiếu branch_id/root_folder_id.');
  return c;
}
function lsv3SetActive_(branchId) {
  PropertiesService.getScriptProperties().setProperty(LSV3.ACTIVE_PROP, String(branchId));
}
function lsv3ActiveConfig_() {
  var id = PropertiesService.getScriptProperties().getProperty(LSV3.ACTIVE_PROP);
  if (!id) throw new Error('Chưa có tủ đang active. Chạy configureLargeShelfV3(branch_id).');
  var c = lsv3ReadConfig_();
  if (String(c.branch_id) !== String(id)) throw new Error('Active branch không khớp cấu hình. Hãy configure lại.');
  return c;
}

/** Register one existing shelf as the target. No Drive scan is started here. */
function configureLargeShelfV3(branchId) {
  branchId = String(branchId || '').trim();
  if (!branchId) throw new Error('Cần branch_id của tủ.');
  var propsBefore = PropertiesService.getScriptProperties();
  var activeBefore = propsBefore.getProperty(LSV3.ACTIVE_PROP);
  if (activeBefore) {
    var oldConfigRaw = propsBefore.getProperty(LSV3.CONFIG_PROP);
    if (oldConfigRaw) {
      var oldConfig = JSON.parse(oldConfigRaw);
      var oldScanId = lsv3CheckpointId_(oldConfig);
      if (oldScanId) {
        var oldScan = JSON.parse(DriveApp.getFileById(oldScanId).getBlob().getDataAsString('UTF-8'));
        if (oldScan.status === 'running' || oldScan.status === 'retry_wait') {
          throw new Error('Tủ đang có scanner active (' + oldConfig.branch_id + '). Hãy stop hoặc đợi hoàn tất trước khi đổi tủ.');
        }
      }
      var oldAuditId = propsBefore.getProperty(lsv3AuditProp_(oldConfig));
      if (oldAuditId) {
        var oldAudit = JSON.parse(DriveApp.getFileById(oldAuditId).getBlob().getDataAsString('UTF-8'));
        if (oldAudit.status === 'running') {
          throw new Error('Audit đang chạy cho ' + oldConfig.branch_id + '. Hãy đợi hoàn tất trước khi đổi tủ.');
        }
      }
    }
  }
  var config = readConfig_();
  var branch = null;
  (config.branches || []).some(function(b) {
    if (String(b.id) === branchId) { branch = b; return true; }
    return false;
  });
  if (!branch) throw new Error('Không tìm thấy branch_id trong branches.json: ' + branchId);
  if (branch.enabled === false) throw new Error('Tủ đang disabled trong branches.json.');
  var root = String(branch.root_folder_id || '').trim();
  if (!root) throw new Error('Tủ không có root_folder_id.');
  var c = {
    schema_version: 1,
    branch_id: branchId,
    display_name: String(branch.display_name || branch.name || branchId),
    root_folder_id: root,
    configured_at: new Date().toISOString()
  };
  var p = PropertiesService.getScriptProperties();
  p.setProperty(LSV3.CONFIG_PROP, JSON.stringify(c));
  lsv3SetActive_(branchId);
  Logger.log(JSON.stringify(c, null, 2));
  return c;
}
function lsv3CheckpointId_(c) {
  return PropertiesService.getScriptProperties().getProperty(lsv3Prop_(c.branch_id, 'CHECKPOINT_FILE_ID'));
}
function lsv3ReadState_(c) {
  var id = lsv3CheckpointId_(c);
  if (!id) throw new Error('Chưa có checkpoint cho ' + c.branch_id + '. Chạy startLargeShelfV3Scan().');
  var s = JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));
  if (s.branch_id !== c.branch_id || s.root_id !== c.root_folder_id) {
    throw new Error('Checkpoint identity mismatch. Từ chối tiếp tục.');
  }
  return s;
}
function lsv3SaveState_(c, s) {
  s.updated_at = new Date().toISOString();
  DriveApp.getFileById(lsv3CheckpointId_(c)).setContent(JSON.stringify(s));
}
function lsv3ClearTriggers_(handler) {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === handler) ScriptApp.deleteTrigger(t);
  });
}
function lsv3Schedule_(handler) {
  lsv3ClearTriggers_(handler);
  ScriptApp.newTrigger(handler).timeBased().after(60000).create();
}
function lsv3NewState_(c, run) {
  return {
    schema_version: 1, run_id: run, branch_id: c.branch_id,
    display_name: c.display_name, root_id: c.root_folder_id,
    status: 'running', started_at: new Date().toISOString(),
    updated_at: '', scan_completed_at: '',
    queue: [{folder_id: c.root_folder_id, page_token: ''}],
    seen_tasks: {}, folder_parent: {}, raw_page_keys: [],
    raw_page_count: 0, record_count: 0, folder_count: 0, file_count: 0,
    last_error: '', error_count: 0
  };
}

/** Starts a fresh full scan. Existing completed/paused checkpoints are retained. */
function startLargeShelfV3Scan() {
  var c = lsv3ActiveConfig_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Một tác vụ Apps Script khác đang chạy.');
  try {
    var oldId = lsv3CheckpointId_(c);
    if (oldId) {
      var old = JSON.parse(DriveApp.getFileById(oldId).getBlob().getDataAsString('UTF-8'));
      if (old.status === 'running' || old.status === 'retry_wait') throw new Error('Tủ đang có lượt quét active. Hãy status/resume hoặc stop trước.');
    }
    var run = Utilities.getUuid().replace(/-/g, '');
    var state = lsv3NewState_(c, run);
    var file = tangThuSystemFolder_().createFile(
      'Large-Shelf-V3-' + c.branch_id + '-' + run + '.json',
      JSON.stringify(state), MimeType.PLAIN_TEXT
    );
    PropertiesService.getScriptProperties().setProperty(
      lsv3Prop_(c.branch_id, 'CHECKPOINT_FILE_ID'), file.getId()
    );
    lsv3ClearTriggers_(LSV3.HANDLER);
  } finally { lock.releaseLock(); }
  return runLargeShelfV3Scan();
}
function resumeLargeShelfV3Scan() {
  var c = lsv3ActiveConfig_(), lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Một tác vụ Apps Script khác đang chạy.');
  try {
    var s = lsv3ReadState_(c);
    if (s.status === 'scan_complete') return lsv3ScanSummary_(s);
    if (['stopped','paused_error','retry_wait','running'].indexOf(s.status) < 0) {
      throw new Error('Không thể resume trạng thái: ' + s.status);
    }
    s.status = 'running'; s.last_error = ''; lsv3SaveState_(c, s);
  } finally { lock.releaseLock(); }
  return runLargeShelfV3Scan();
}
function lsv3DriveRequests_(tasks, token) {
  var headers = {Authorization: 'Bearer ' + token, Accept: 'application/json'};
  return tasks.map(function(t) {
    var q = "'" + String(t.folder_id).replace(/'/g, "\\'") + "' in parents and trashed = false";
    var params = {
      q: q, pageSize: LSV3.PAGE_SIZE, orderBy: 'name',
      fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,webViewLink,parents,shortcutDetails)',
      supportsAllDrives: true, includeItemsFromAllDrives: true
    };
    if (t.page_token) params.pageToken = t.page_token;
    var query = Object.keys(params).map(function(k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }).join('&');
    return {url: 'https://www.googleapis.com/drive/v3/files?' + query,
      method: 'get', headers: headers, muteHttpExceptions: true};
  });
}
function lsv3FetchBatch_(tasks, token) {
  var responses = UrlFetchApp.fetchAll(lsv3DriveRequests_(tasks, token));
  return responses.map(function(r, i) {
    var code = r.getResponseCode(), body = r.getContentText() || '';
    if (code !== 200) throw new Error('Drive API HTTP ' + code +
      ' | folder=' + tasks[i].folder_id + ' | ' + body.slice(0, 500));
    return JSON.parse(body);
  });
}
function lsv3PutRaw_(c, run, index, items) {
  var prefix = LSV3.PREFIX + c.branch_id + '/' + run + '/raw/';
  var key = prefix + 'page-' + ('000000' + index).slice(-6) + '.json';
  lsv3R2PutOnce_(key, JSON.stringify({items: items}));
  return key;
}

function lsv3R2PutOnce_(key, content) {
  var p = PropertiesService.getScriptProperties();
  var base = String(p.getProperty('TANGTHU_R2_API_URL') || '').replace(/\/+$/,'');
  var token = String(p.getProperty('TANGTHU_R2_API_TOKEN') || '');
  if (!base || !token) throw new Error('Thiếu TANGTHU_R2_API_URL/TANGTHU_R2_API_TOKEN.');
  var encoded = String(key).split('/').map(encodeURIComponent).join('/');
  var response = UrlFetchApp.fetch(base + '/v1/objects/' + encoded, {
    method:'put', contentType:'application/json', payload:content,
    headers:{Authorization:'Bearer '+token}, muteHttpExceptions:true
  });
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('R2 PUT HTTP '+code+' key='+key+' '+response.getContentText().slice(0,400));
  }
  return key;
}

function runLargeShelfV3Scan() {
  var c = lsv3ActiveConfig_(), lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { lsv3Schedule_(LSV3.HANDLER); return {ok:false,busy:true}; }
  var started = Date.now();
  try {
    var s = lsv3ReadState_(c);
    if (s.status === 'scan_complete') { lsv3ClearTriggers_(LSV3.HANDLER); return lsv3ScanSummary_(s); }
    if (s.status !== 'running') return lsv3ScanSummary_(s);
    var oauth = ScriptApp.getOAuthToken();
    while (s.queue.length && Date.now() - started < LSV3.SLICE_MS) {
      var batch = s.queue.splice(0, LSV3.PARALLEL);
      batch = batch.filter(function(t) {
        var k = t.folder_id + '|' + t.page_token;
        if (s.seen_tasks[k]) return false;
        s.seen_tasks[k] = true; return true;
      });
      if (!batch.length) continue;
      var payloads = lsv3FetchBatch_(batch, oauth);
      for (var i = 0; i < batch.length; i++) {
        var task = batch[i], data = payloads[i], files = data.files || [], rows = [];
        files.forEach(function(f) {
          var folder = f.mimeType === LSV3.FOLDER_MIME;
          var row = {
            id: String(f.id || ''), parent_id: task.folder_id,
            name: String(f.name || ''), mime: String(f.mimeType || ''),
            size: f.size == null ? 0 : Number(f.size) || 0,
            modified: String(f.modifiedTime || ''), created: String(f.createdTime || ''),
            checksum: String(f.md5Checksum || ''), folder: folder,
            web_view_link: String(f.webViewLink || ''),
            shortcut_target: folder ? '' : String((f.shortcutDetails || {}).targetId || '')
          };
          rows.push(row); s.record_count++;
          if (folder) {
            s.folder_count++; s.folder_parent[row.id] = task.folder_id;
            s.queue.push({folder_id: row.id, page_token: ''});
          } else s.file_count++;
        });
        if (rows.length) {
          var key = lsv3PutRaw_(c, s.run_id, ++s.raw_page_count, rows);
          s.raw_page_keys.push(key);
        }
        if (data.nextPageToken) s.queue.push({
          folder_id: task.folder_id, page_token: String(data.nextPageToken)
        });
      }
      lsv3SaveState_(c, s);
    }
    if (!s.queue.length) {
      s.status = 'scan_complete'; s.scan_completed_at = new Date().toISOString();
      s.raw_manifest_key = LSV3.PREFIX + c.branch_id + '/' + s.run_id + '/raw-manifest.json';
      r2SnapshotPut_(s.raw_manifest_key, JSON.stringify({
        schema_version: 1, stage: 'raw-drive-scan', complete: true,
        branch_id: c.branch_id, display_name: c.display_name, run_id: s.run_id,
        root_id: s.root_id, raw_page_count: s.raw_page_count,
        record_count: s.record_count, folder_count: s.folder_count,
        file_count: s.file_count, raw_pages: s.raw_page_keys,
        folder_parent: s.folder_parent, started_at: s.started_at,
        completed_at: s.scan_completed_at
      }));
      lsv3SaveState_(c, s); lsv3ClearTriggers_(LSV3.HANDLER);
    } else {
      s.status = 'running'; lsv3SaveState_(c, s); lsv3Schedule_(LSV3.HANDLER);
    }
    return lsv3ScanSummary_(s);
  } catch (e) {
    try {
      var x = lsv3ReadState_(c);
      x.error_count = (x.error_count || 0) + 1;
      x.last_error = String(e);
      // Do not auto-retry quota errors. Preserve checkpoint for manual resume.
      var msg = String(e).toLowerCase();
      var quota = msg.indexOf('too many times for one day') >= 0 ||
        msg.indexOf('quá nhiều lần trong một ngày') >= 0 ||
        msg.indexOf('service invoked too many times') >= 0;
      x.status = quota || x.error_count >= 5 ? 'paused_error' : 'retry_wait';
      lsv3SaveState_(c, x);
      if (x.status === 'retry_wait') lsv3Schedule_(LSV3.HANDLER);
      else lsv3ClearTriggers_(LSV3.HANDLER);
    } catch (ignore) {}
    throw e;
  } finally { lock.releaseLock(); }
}
function stopLargeShelfV3Scan() {
  var c = lsv3ActiveConfig_(), lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var s = lsv3ReadState_(c);
    if (s.status !== 'scan_complete') s.status = 'stopped';
    lsv3SaveState_(c, s); lsv3ClearTriggers_(LSV3.HANDLER);
    return lsv3ScanSummary_(s);
  } finally { lock.releaseLock(); }
}
function statusLargeShelfV3Scan() { return lsv3ScanSummary_(lsv3ReadState_(lsv3ActiveConfig_())); }
function lsv3ScanSummary_(s) {
  return {ok:true,status:s.status,branch_id:s.branch_id,display_name:s.display_name,
    run_id:s.run_id,raw_pages:s.raw_page_count,records:s.record_count,
    folders:s.folder_count,files:s.file_count,queued_tasks:(s.queue||[]).length,
    raw_manifest_key:s.raw_manifest_key||'',last_error:s.last_error||''};
}

/* ======================== RAW AUDIT ======================== */

function lsv3AuditProp_(c) { return lsv3Prop_(c.branch_id, 'AUDIT_FILE_ID'); }
function lsv3ReadAudit_(c) {
  var id = PropertiesService.getScriptProperties().getProperty(lsv3AuditProp_(c));
  if (!id) throw new Error('Chưa có audit. Chạy startLargeShelfV3Audit().');
  var a = JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));
  if (a.branch_id !== c.branch_id) throw new Error('Audit branch mismatch.');
  return a;
}
function lsv3SaveAudit_(c, a) {
  a.updated_at = new Date().toISOString();
  DriveApp.getFileById(PropertiesService.getScriptProperties().getProperty(lsv3AuditProp_(c)))
    .setContent(JSON.stringify(a));
}
function startLargeShelfV3Audit() {
  var c = lsv3ActiveConfig_(), source = lsv3ReadState_(c);
  if (source.status !== 'scan_complete') throw new Error('Chỉ audit khi scanner status=scan_complete.');
  var oldId = PropertiesService.getScriptProperties().getProperty(lsv3AuditProp_(c));
  if (oldId) {
    var old = JSON.parse(DriveApp.getFileById(oldId).getBlob().getDataAsString('UTF-8'));
    if (old.status === 'running') throw new Error('Audit đang chạy; dùng resumeLargeShelfV3Audit().');
  }
  var a = {
    schema_version:1, branch_id:c.branch_id, source_run_id:source.run_id,
    status:'running', started_at:new Date().toISOString(), updated_at:'',
    next_page:0, totals:{records:0,folders:0,files:0,bytes:0,book_files:0,
      missing_id:0,duplicate_ids:0,missing_parent:0,duplicate_names_in_parent:0,
      shortcuts:0,zero_byte_files:0},
    mime_counts:{},extension_counts:{},id_seen:{},folder_ids:{},
    folder_child_counts:{},folder_names:{},folder_has_book:{},parent_seen:{},
    largest_files:[],page_metrics:[],pack512:{shards:0,records:0,bytes:12,oversize:0},
    pack1024:{shards:0,records:0,bytes:12,oversize:0},last_error:''
  };
  var f = tangThuSystemFolder_().createFile(
    'Large-Shelf-V3-Audit-' + c.branch_id + '-' + source.run_id + '.json',
    JSON.stringify(a), MimeType.PLAIN_TEXT
  );
  PropertiesService.getScriptProperties().setProperty(lsv3AuditProp_(c), f.getId());
  lsv3ClearTriggers_(LSV3.AUDIT_HANDLER);
  return runLargeShelfV3Audit();
}
function resumeLargeShelfV3Audit() {
  var c = lsv3ActiveConfig_(), a = lsv3ReadAudit_(c);
  if (a.status === 'complete') return lsv3AuditSummary_(a);
  if (a.status !== 'running' && a.status !== 'paused_error') throw new Error('Audit status không thể resume: ' + a.status);
  a.status = 'running'; a.last_error = ''; lsv3SaveAudit_(c, a);
  return runLargeShelfV3Audit();
}
function lsv3GetR2Batch_(keys) {
  var p = PropertiesService.getScriptProperties();
  var base = String(p.getProperty('TANGTHU_R2_API_URL') || '').replace(/\/+$/,'');
  var token = String(p.getProperty('TANGTHU_R2_API_TOKEN') || '');
  if (!base || !token) throw new Error('Thiếu R2 API URL/token.');
  var req = keys.map(function(k) {
    var encoded = String(k).split('/').map(encodeURIComponent).join('/');
    return {url:base+'/v1/objects/'+encoded,method:'get',
      headers:{Authorization:'Bearer '+token},muteHttpExceptions:true};
  });
  return UrlFetchApp.fetchAll(req).map(function(r,i) {
    var code=r.getResponseCode(), body=r.getContentText()||'';
    if (code !== 200) throw new Error('R2 GET HTTP '+code+' key='+keys[i]+' '+body.slice(0,300));
    return JSON.parse(body);
  });
}
function runLargeShelfV3Audit() {
  var c = lsv3ActiveConfig_(), lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { lsv3Schedule_(LSV3.AUDIT_HANDLER); return {ok:false,busy:true}; }
  var started = Date.now();
  try {
    var a = lsv3ReadAudit_(c), source = lsv3ReadState_(c);
    if (a.status === 'complete') { lsv3ClearTriggers_(LSV3.AUDIT_HANDLER); return lsv3AuditSummary_(a); }
    if (source.run_id !== a.source_run_id || source.status !== 'scan_complete') {
      throw new Error('Scanner generation không khớp audit source. Dừng để tránh audit nhầm dữ liệu.');
    }
    var keys = source.raw_page_keys.slice(a.next_page, Math.min(a.next_page + LSV3.AUDIT_BATCH, source.raw_page_keys.length));
    var payloads = lsv3GetR2Batch_(keys);
    for (var i=0;i<payloads.length;i++) {
      var rows = payloads[i].items || [], pageBytes = 0;
      for (var j=0;j<rows.length;j++) {
        var r=rows[j], id=String(r.id||''), parent=String(r.parent_id||''),
          name=String(r.name||''), mime=String(r.mime||'(missing)'),
          folder=!!r.folder||mime===LSV3.FOLDER_MIME, size=Math.max(0,Number(r.size)||0);
        var bytes=Utilities.newBlob(JSON.stringify(r),'application/json').getBytes().length;
        pageBytes += bytes; lsv3PackAdd_(a.pack512,bytes,512*1024); lsv3PackAdd_(a.pack1024,bytes,1024*1024);
        a.totals.records++; a.totals.bytes += size;
        if (!id) a.totals.missing_id++; else if(a.id_seen[id]) a.totals.duplicate_ids++; else a.id_seen[id]=true;
        if (!parent) a.totals.missing_parent++;
        else {
          a.folder_child_counts[parent]=(a.folder_child_counts[parent]||0)+1;
          var nk=parent+'\n'+name;
          if(a.parent_seen[nk])a.totals.duplicate_names_in_parent++;else a.parent_seen[nk]=true;
        }
        a.mime_counts[mime]=(a.mime_counts[mime]||0)+1;
        if(folder) {
          a.totals.folders++; if(id){a.folder_ids[id]=true;a.folder_names[id]=name;}
        } else {
          a.totals.files++; if(size===0)a.totals.zero_byte_files++;
          if(mime==='application/vnd.google-apps.shortcut'||r.shortcut_target)a.totals.shortcuts++;
          var dot=name.lastIndexOf('.'), ext=dot>0?name.slice(dot+1).toLowerCase():'(no extension)';
          a.extension_counts[ext]=(a.extension_counts[ext]||0)+1;
          if(LSV3.BOOK_EXT[ext]) {
            a.totals.book_files++; var cur=parent, guard=0;
            while(cur&&guard++<100){a.folder_has_book[cur]=true;cur=(source.folder_parent||{})[cur]||'';}
          }
          a.largest_files.push({id:id,parent_id:parent,name:name,mime:mime,size:size,record_bytes:bytes});
          a.largest_files.sort(function(x,y){return y.size-x.size;});
          if(a.largest_files.length>30)a.largest_files.length=30;
        }
      }
      a.page_metrics.push({page:a.next_page+1,key:keys[i],records:rows.length,record_json_bytes:pageBytes});
      a.next_page++;
    }
    if(a.next_page>=source.raw_page_keys.length) {
      lsv3FinalizeAudit_(c,a,source); lsv3ClearTriggers_(LSV3.AUDIT_HANDLER);
    } else { lsv3SaveAudit_(c,a); lsv3Schedule_(LSV3.AUDIT_HANDLER); }
    return lsv3AuditSummary_(a);
  } catch(e) {
    try { var x=lsv3ReadAudit_(c);x.status='paused_error';x.last_error=String(e);lsv3SaveAudit_(c,x); } catch(ignore) {}
    lsv3ClearTriggers_(LSV3.AUDIT_HANDLER); throw e;
  } finally { lock.releaseLock(); }
}
function lsv3PackAdd_(p,bytes,limit) {
  var extra=bytes+(p.records?1:0);
  if(p.records&&(p.records>=1000||p.bytes+extra>limit)){p.shards++;p.records=0;p.bytes=11;extra=bytes;}
  if(bytes+12>limit){p.oversize++;p.shards++;p.records=0;p.bytes=11;return;}
  p.records++;p.bytes+=extra;
}
function lsv3FinalizeAudit_(c,a,source) {
  if(a.pack512.records)a.pack512.shards++;
  if(a.pack1024.records)a.pack1024.shards++;
  var orphan=Object.keys(a.folder_child_counts).filter(function(id){return id!==source.root_id&&!a.folder_ids[id];});
  var empty=[],noBook=[],nonempty=0;
  Object.keys(a.folder_ids).forEach(function(id){
    if(!a.folder_child_counts[id])empty.push({id:id,name:a.folder_names[id]});
    else nonempty++;
    if(!a.folder_has_book[id])noBook.push({id:id,name:a.folder_names[id],direct_children:a.folder_child_counts[id]||0});
  });
  var report={
    schema_version:1,report_type:'large-shelf-catalog-v3-raw-audit',
    generated_at:new Date().toISOString(),
    source:{branch_id:c.branch_id,display_name:c.display_name,run_id:a.source_run_id,
      status:source.status,complete:source.status==='scan_complete',root_id:source.root_id,
      raw_pages:source.raw_page_count,pages_read:a.next_page},
    totals:a.totals,
    folder_analysis:{folders_with_children:nonempty,empty_folders:empty.length,
      empty_folder_sample:empty.slice(0,100),folders_without_book_descendants:noBook.length,
      folders_without_book_descendants_sample:noBook.slice(0,200),
      folders_with_book_descendants:Object.keys(a.folder_has_book).length},
    mime_counts:lsv3SortCounts_(a.mime_counts),
    extension_counts:lsv3SortCounts_(a.extension_counts),
    packing_simulation:{policy:'max 1000 records and JSON payload byte ceiling',
      '512_KiB':a.pack512,'1_MiB':a.pack1024},
    largest_files:a.largest_files,
    page_metrics:{count:a.page_metrics.length,
      smallest_records:a.page_metrics.length?Math.min.apply(null,a.page_metrics.map(function(x){return x.records;})):0,
      largest_records:a.page_metrics.length?Math.max.apply(null,a.page_metrics.map(function(x){return x.records;})):0,
      average_records:Math.round(a.totals.records/Math.max(1,a.page_metrics.length)),
      largest_pages:a.page_metrics.slice().sort(function(x,y){return y.record_json_bytes-x.record_json_bytes;}).slice(0,20)},
    integrity:{missing_id:a.totals.missing_id,duplicate_ids:a.totals.duplicate_ids,
      missing_parent:a.totals.missing_parent,orphan_parent_ids:orphan.length,
      orphan_parent_sample:orphan.slice(0,100),
      duplicate_names_in_parent:a.totals.duplicate_names_in_parent,
      shortcuts:a.totals.shortcuts,zero_byte_files:a.totals.zero_byte_files}
  };
  var f=tangThuSystemFolder_().createFile(
    'Large-Shelf-V3-Audit-Report-'+c.branch_id+'-'+a.source_run_id+'.json',
    JSON.stringify(report,null,2),MimeType.PLAIN_TEXT);
  a.report_file_id=f.getId();a.report_name=f.getName();a.report_summary={
    records:a.totals.records,folders:a.totals.folders,files:a.totals.files,
    bytes:a.totals.bytes,book_files:a.totals.book_files,
    duplicate_ids:a.totals.duplicate_ids,missing_parent:a.totals.missing_parent
  };
  a.status='complete';a.completed_at=new Date().toISOString();
  a.id_seen={};a.folder_ids={};a.folder_child_counts={};a.folder_names={};
  a.folder_has_book={};a.parent_seen={};a.page_metrics=[];a.largest_files=[];
  a.mime_counts={};a.extension_counts={};lsv3SaveAudit_(c,a);
}
function lsv3SortCounts_(o) {
  return Object.keys(o).map(function(k){return {value:k,count:o[k]};})
    .sort(function(a,b){return b.count-a.count;});
}
function statusLargeShelfV3Audit() { return lsv3AuditSummary_(lsv3ReadAudit_(lsv3ActiveConfig_())); }
function getLargeShelfV3AuditReport() {
  var a=lsv3ReadAudit_(lsv3ActiveConfig_());
  if(!a.report_file_id)throw new Error('Audit chưa hoàn tất.');
  return JSON.parse(DriveApp.getFileById(a.report_file_id).getBlob().getDataAsString('UTF-8'));
}
function lsv3AuditSummary_(a) {
  return {ok:a.status==='complete'||a.status==='running',status:a.status,
    branch_id:a.branch_id,source_run_id:a.source_run_id,pages_read:a.next_page,
    report_name:a.report_name||'',report_file_id:a.report_file_id||'',
    report_summary:a.report_summary||{},last_error:a.last_error||''};
}
