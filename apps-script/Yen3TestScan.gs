/**
 * TANG THU — YEN 3 CATALOG V3 SCANNER (ISOLATED STAGING)
 * Adds a parallel, resumable Drive scanner. It does not touch production state.
 * Dependencies: tangThuSystemFolder_(), r2SnapshotPut_().
 * Drive API v3 OAuth is obtained from ScriptApp.getOAuthToken().
 */
var Y3V3_ROOT_ID = '1k8L2FsxhRmnRBMVv_v_qbF-Px35dPwOD';
var Y3V3_PREFIX = 'checkpoints/yen3-catalog-v3/';
var Y3V3_PROP_FILE = 'TANGTHU_YEN3_V3_CHECKPOINT_FILE_ID';
var Y3V3_PROP_RUN = 'TANGTHU_YEN3_V3_RUN_ID';
var Y3V3_HANDLER = 'runYen3CatalogV3Scan';
var Y3V3_SLICE_MS = 38000;
var Y3V3_PARALLEL = 8; // bounded concurrency; tune only after observing quota/latency
var Y3V3_PAGE_SIZE = 1000;

function y3v3Props_(){ return PropertiesService.getScriptProperties(); }
function y3v3Config_(){
  var p=y3v3Props_(), base=String(p.getProperty('TANGTHU_R2_API_URL')||'').replace(/\/+$/,'');
  if(!base || !p.getProperty('TANGTHU_R2_API_TOKEN')) throw new Error('Missing R2 API URL/token Script Properties.');
  return {base:base, token:p.getProperty('TANGTHU_R2_API_TOKEN')};
}
function y3v3CheckpointFile_(){
  var id=y3v3Props_().getProperty(Y3V3_PROP_FILE);
  if(!id) throw new Error('No V3 checkpoint. Run startYen3CatalogV3Scan().');
  return DriveApp.getFileById(id);
}
function y3v3Read_(){
  var s=JSON.parse(y3v3CheckpointFile_().getBlob().getDataAsString('UTF-8'));
  if(s.root_id!==Y3V3_ROOT_ID) throw new Error('Checkpoint root mismatch; refusing to continue.');
  return s;
}
function y3v3Save_(s){ s.updated_at=new Date().toISOString(); y3v3CheckpointFile_().setContent(JSON.stringify(s)); }
function y3v3ClearTriggers_(){ ScriptApp.getProjectTriggers().forEach(function(t){if(t.getHandlerFunction()===Y3V3_HANDLER) ScriptApp.deleteTrigger(t);}); }
function y3v3Schedule_(){ y3v3ClearTriggers_(); ScriptApp.newTrigger(Y3V3_HANDLER).timeBased().after(60000).create(); }
function y3v3NewState_(run){ return {
  schema_version:1, run_id:run, root_id:Y3V3_ROOT_ID, status:'running',
  started_at:new Date().toISOString(), updated_at:'', completed_at:'',
  // Tasks are independent folder/page requests; different folders are fetched concurrently.
  queue:[{folder_id:Y3V3_ROOT_ID,page_token:''}],
  seen_tasks:{}, folder_parent:{}, seen_ids:{},
  raw_page_count:0, record_count:0, folder_count:0, file_count:0,
  raw_page_keys:[], last_error:'', error_count:0
}; }
function startYen3CatalogV3Scan(){
  var lock=LockService.getScriptLock(); if(!lock.tryLock(1000)) throw new Error('Another script task is running.');
  try{
    y3v3Config_();
    var p=y3v3Props_(), oldId=p.getProperty(Y3V3_PROP_FILE);
    if(oldId){ var old=JSON.parse(DriveApp.getFileById(oldId).getBlob().getDataAsString('UTF-8'));
      if(old.status==='running'||old.status==='retry_wait') throw new Error('Existing V3 scan is '+old.status+'. Resume or stop it first.'); }
    var run=Utilities.getUuid().replace(/-/g,''); var s=y3v3NewState_(run);
    var f=tangThuSystemFolder_().createFile('Yen3-Catalog-V3-Checkpoint-'+run+'.json',JSON.stringify(s),MimeType.PLAIN_TEXT);
    p.setProperty(Y3V3_PROP_FILE,f.getId()); p.setProperty(Y3V3_PROP_RUN,run); y3v3ClearTriggers_();
  } finally { lock.releaseLock(); }
  return runYen3CatalogV3Scan();
}
function resumeYen3CatalogV3Scan(){
  var lock=LockService.getScriptLock(); if(!lock.tryLock(1000)) throw new Error('Another script task is running.');
  try{ var s=y3v3Read_(); if(s.status==='complete') return y3v3Summary_(s);
    if(['running','retry_wait','stopped','paused_error'].indexOf(s.status)<0) throw new Error('Cannot resume state '+s.status);
    s.status='running'; s.error_count=0; s.last_error=''; y3v3Save_(s);
  } finally {lock.releaseLock();}
  return runYen3CatalogV3Scan();
}
function y3v3DriveRequests_(tasks, token){
  var headers={Authorization:'Bearer '+token};
  return tasks.map(function(t){
    var q="'"+t.folder_id.replace(/'/g,"\\'")+"' in parents and trashed = false";
    var params={q:q,pageSize:Y3V3_PAGE_SIZE,orderBy:'name',fields:'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,md5Checksum,webViewLink,parents,shortcutDetails)',supportsAllDrives:true,includeItemsFromAllDrives:true};
    if(t.page_token) params.pageToken=t.page_token;
    var query=Object.keys(params).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(params[k]);}).join('&');
    return {url:'https://www.googleapis.com/drive/v3/files?'+query,method:'get',headers:headers,muteHttpExceptions:true};
  });
}
function y3v3FetchBatch_(tasks, token){
  var req=y3v3DriveRequests_(tasks,token), res=UrlFetchApp.fetchAll(req);
  return res.map(function(r,i){ var code=r.getResponseCode(), body=r.getContentText();
    if(code<200||code>=300) throw new Error('Drive API HTTP '+code+' for folder '+tasks[i].folder_id+': '+body.slice(0,400));
    return JSON.parse(body);
  });
}
function y3v3PutRaw_(run,index,items){
  var key=Y3V3_PREFIX+run+'/raw/page-'+('000000'+index).slice(-6)+'.json';
  r2SnapshotPut_(key,JSON.stringify({items:items})); return key;
}
function runYen3CatalogV3Scan(){
  var lock=LockService.getScriptLock(); if(!lock.tryLock(1000)){y3v3Schedule_();return {ok:false,busy:true};}
  var started=Date.now();
  try{
    var cfg=y3v3Config_(), s=y3v3Read_(); if(s.status==='complete'){y3v3ClearTriggers_();return y3v3Summary_(s);}
    if(s.status!=='running'&&s.status!=='retry_wait') return y3v3Summary_(s);
    var oauth=ScriptApp.getOAuthToken();
    while(s.queue.length && Date.now()-started<Y3V3_SLICE_MS){
      var batch=s.queue.splice(0,Y3V3_PARALLEL);
      // Remove already committed folder/page tasks before issuing network requests.
      batch=batch.filter(function(t){var k=t.folder_id+'|'+t.page_token;if(s.seen_tasks[k])return false;s.seen_tasks[k]=true;return true;});
      if(!batch.length) continue;
      var payloads=y3v3FetchBatch_(batch,oauth);
      for(var i=0;i<batch.length;i++){
        var task=batch[i], data=payloads[i], files=data.files||[], rows=[];
        files.forEach(function(f){
          var folder=f.mimeType==='application/vnd.google-apps.folder';
          var row={id:String(f.id||''),parent_id:task.folder_id,name:String(f.name||''),mime:String(f.mimeType||''),size:f.size==null?0:Number(f.size)||0,modified:String(f.modifiedTime||''),created:String(f.createdTime||''),checksum:String(f.md5Checksum||''),folder:folder,web_view_link:String(f.webViewLink||''),shortcut_target:folder?'':String((f.shortcutDetails||{}).targetId||'')};
          rows.push(row); s.record_count++;
          if(folder){s.folder_count++;s.folder_parent[row.id]=task.folder_id;s.queue.push({folder_id:row.id,page_token:''});}
          else s.file_count++;
        });
        if(rows.length){var key=y3v3PutRaw_(s.run_id,++s.raw_page_count,rows);s.raw_page_keys.push(key);}
        if(data.nextPageToken) s.queue.push({folder_id:task.folder_id,page_token:String(data.nextPageToken)});
      }
      y3v3Save_(s);
    }
    if(!s.queue.length){
      s.status='scan_complete'; s.scan_completed_at=new Date().toISOString();
      s.raw_manifest_key=Y3V3_PREFIX+s.run_id+'/raw-manifest.json';
      r2SnapshotPut_(s.raw_manifest_key,JSON.stringify({schema_version:1,stage:'raw-drive-scan',complete:true,run_id:s.run_id,root_id:s.root_id,raw_page_count:s.raw_page_count,record_count:s.record_count,folder_count:s.folder_count,file_count:s.file_count,raw_pages:s.raw_page_keys,folder_parent:s.folder_parent,started_at:s.started_at,completed_at:s.scan_completed_at}));
      y3v3Save_(s); y3v3ClearTriggers_(); return y3v3Summary_(s);
    }
    s.status='running'; y3v3Save_(s); y3v3Schedule_(); return y3v3Summary_(s);
  }catch(e){
    try{var f=y3v3Read_();f.error_count=(f.error_count||0)+1;f.last_error=String(e);f.status=f.error_count>=5?'paused_error':'retry_wait';y3v3Save_(f);if(f.status==='retry_wait')y3v3Schedule_();else y3v3ClearTriggers_();}catch(ignore){}
    throw e;
  }finally{lock.releaseLock();}
}
function y3v3Summary_(s){return {ok:true,status:s.status,run_id:s.run_id,raw_pages:s.raw_page_count,records:s.record_count,folders:s.folder_count,files:s.file_count,queued_tasks:(s.queue||[]).length,raw_manifest_key:s.raw_manifest_key||'',last_error:s.last_error||''};}
function statusYen3CatalogV3Scan(){return y3v3Summary_(y3v3Read_());}
function stopYen3CatalogV3Scan(){var lock=LockService.getScriptLock();lock.waitLock(30000);try{var s=y3v3Read_();if(s.status!=='scan_complete')s.status='stopped';y3v3Save_(s);y3v3ClearTriggers_();return y3v3Summary_(s);}finally{lock.releaseLock();}}
function logYen3CatalogV3Scan() {
  Logger.log(JSON.stringify(statusYen3CatalogV3Scan(), null, 2));
}
