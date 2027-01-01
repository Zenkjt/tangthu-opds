/**
 * TANG THU — YEN 3 CATALOG V3 RAW DATA AUDIT (READ ONLY)
 * Reads the raw R2 pages produced by Yen3CatalogV3Scanner.gs.
 * Writes only its own audit checkpoint/report files in TangThu_System.
 * Never modifies raw R2 objects, scanner state, or production data.
 * Dependencies: tangThuSystemFolder_().
 */
var Y3A_BATCH_PAGES = 24;
var Y3A_SLICE_MS = 38000;
var Y3A_STATE_PROP = 'TANGTHU_YEN3_V3_AUDIT_STATE_FILE_ID';
var Y3A_SOURCE_PROP = 'TANGTHU_YEN3_V3_CHECKPOINT_FILE_ID';
var Y3A_HANDLER = 'runYen3CatalogV3Audit';
var Y3A_ROOT_ID = '1k8L2FsxhRmnRBMVv_v_qbF-Px35dPwOD';
var Y3A_FOLDER_MIME = 'application/vnd.google-apps.folder';
var Y3A_BOOK_EXT = {epub:1,pdf:1,mobi:1,azw:1,azw3:1,kepub:1,fb2:1,cbz:1,cbr:1,txt:1,rtf:1,doc:1,docx:1};

function startYen3CatalogV3Audit() {
  var lock=LockService.getScriptLock(); if(!lock.tryLock(1000)) throw new Error('Một tác vụ Apps Script khác đang chạy.');
  try {
    var props=PropertiesService.getScriptProperties(), sourceId=props.getProperty(Y3A_SOURCE_PROP);
    if(!sourceId) throw new Error('Thiếu checkpoint scanner: '+Y3A_SOURCE_PROP);
    var source=JSON.parse(DriveApp.getFileById(sourceId).getBlob().getDataAsString('UTF-8'));
    if(source.root_id!==Y3A_ROOT_ID) throw new Error('Checkpoint không thuộc nguồn Yến 3.');
    if(!source.raw_page_keys || !source.raw_page_keys.length) throw new Error('Chưa có raw_page_keys để audit.');
    var oldId=props.getProperty(Y3A_STATE_PROP);
    if(oldId){var old=JSON.parse(DriveApp.getFileById(oldId).getBlob().getDataAsString('UTF-8')); if(old.status==='running') throw new Error('Audit đang chạy: '+old.run_id+'. Dùng resumeYen3CatalogV3Audit().');}
    var run=Utilities.getUuid().replace(/-/g,'');
    var state={schema_version:1,run_id:run,source_run_id:source.run_id,source_status:source.status,source_started_at:source.started_at||'',source_completed_at:source.scan_completed_at||'',source_page_count:source.raw_page_keys.length,next_page:0,status:'running',started_at:new Date().toISOString(),updated_at:'',totals:{records:0,folders:0,files:0,bytes:0,missing_id:0,duplicate_ids:0,missing_parent:0,duplicate_names_in_parent:0,shortcuts:0,book_files:0,zero_byte_files:0},mime_counts:{},extension_counts:{},folder_ids:{},folder_child_counts:{},folder_names:{},folder_has_book:{},id_seen:{},parent_seen:{},pack512:{shards:0,records:0,bytes:12,oversize:0},pack1024:{shards:0,records:0,bytes:12,oversize:0},largest_files:[],largest_pages:[],page_metrics:[],errors:[],report_file_id:''};
    var f=tangThuSystemFolder_().createFile('Yen3-Catalog-V3-Audit-State-'+run+'.json',JSON.stringify(state),MimeType.PLAIN_TEXT);
    props.setProperty(Y3A_STATE_PROP,f.getId()); y3aClearTriggers_();
  } finally {lock.releaseLock();}
  return runYen3CatalogV3Audit();
}
function resumeYen3CatalogV3Audit(){var s=y3aReadState_();if(s.status==='complete')return y3aSummary_(s);if(s.status!=='running'&&s.status!=='paused_error')throw new Error('Không thể resume trạng thái '+s.status);s.status='running';s.last_error='';y3aSaveState_(s);return runYen3CatalogV3Audit();}
function runYen3CatalogV3Audit(){
  var lock=LockService.getScriptLock();if(!lock.tryLock(1000)){y3aSchedule_();return {ok:false,busy:true};}
  var started=Date.now();
  try{
    var s=y3aReadState_();if(s.status==='complete'){y3aClearTriggers_();return y3aSummary_(s);}if(s.status!=='running')return y3aSummary_(s);
    var source=y3aReadSource_();if(source.run_id!==s.source_run_id)throw new Error('Scanner checkpoint đã đổi run_id; từ chối audit nhầm dữ liệu.');if(!s.source_folder_parent)s.source_folder_parent=source.folder_parent||{};
    var keys=source.raw_page_keys.slice(s.next_page,Math.min(s.next_page+Y3A_BATCH_PAGES,source.raw_page_keys.length));
    var payloads=y3aGetR2Batch_(keys);
    for(var i=0;i<payloads.length;i++){
      var rows=payloads[i].items||[];var pageBytes=0;
      for(var j=0;j<rows.length;j++){var r=rows[j];y3aAddRecord_(s,r);pageBytes+=Utilities.newBlob(JSON.stringify(r),'application/json').getBytes().length;}
      s.page_metrics.push({page:s.next_page+1,key:keys[i],records:rows.length,record_json_bytes:pageBytes});
      s.next_page++;
    }
    s.updated_at=new Date().toISOString();
    if(s.next_page>=source.raw_page_keys.length){s.source_status=source.status;s.source_completed_at=source.scan_completed_at||'';s.source_page_count=source.raw_page_keys.length;y3aFinalize_(s,source);y3aClearTriggers_();}
    else {y3aSaveState_(s);y3aSchedule_();}
    return y3aSummary_(s);
  }catch(e){try{var x=y3aReadState_();x.status='paused_error';x.last_error=String(e);y3aSaveState_(x);}catch(ignore){}y3aClearTriggers_();throw e;}
  finally{lock.releaseLock();}
}
function y3aAddRecord_(s,r){
  var id=String(r.id||''),parent=String(r.parent_id||''),name=String(r.name||''),mime=String(r.mime||'(missing)'),folder=!!r.folder||mime===Y3A_FOLDER_MIME,size=Math.max(0,Number(r.size)||0);
  var bytes=Utilities.newBlob(JSON.stringify(r),'application/json').getBytes().length;y3aPackAdd_(s.pack512,bytes,512*1024);y3aPackAdd_(s.pack1024,bytes,1024*1024);
  s.totals.records++;s.totals.bytes+=size;if(!id)s.totals.missing_id++;else if(s.id_seen[id])s.totals.duplicate_ids++;else s.id_seen[id]=true;
  if(!parent)s.totals.missing_parent++;else{s.folder_child_counts[parent]=(s.folder_child_counts[parent]||0)+1;var nk=parent+'\n'+name;if(s.parent_seen[nk])s.totals.duplicate_names_in_parent++;else s.parent_seen[nk]=true;}
  s.mime_counts[mime]=(s.mime_counts[mime]||0)+1;
  if(folder){s.totals.folders++;if(id){s.folder_ids[id]=true;s.folder_names[id]=name;}}
  else{
    s.totals.files++;if(size===0)s.totals.zero_byte_files++;if(mime==='application/vnd.google-apps.shortcut'||r.shortcut_target)s.totals.shortcuts++;
    var dot=name.lastIndexOf('.'),ext=dot>0?name.slice(dot+1).toLowerCase():'(no extension)';s.extension_counts[ext]=(s.extension_counts[ext]||0)+1;if(Y3A_BOOK_EXT[ext]){s.totals.book_files++;var cur=parent,guard=0;while(cur&&guard++<100){s.folder_has_book[cur]=true;cur=(s.source_folder_parent||{})[cur]||'';}}
    s.largest_files.push({id:id,parent_id:parent,name:name,mime:mime,size:size,record_bytes:bytes});s.largest_files.sort(function(a,b){return b.size-a.size;});if(s.largest_files.length>30)s.largest_files.length=30;
  }
}
function y3aFinalize_(s,source){
  if(s.pack512.records)s.pack512.shards++;if(s.pack1024.records)s.pack1024.shards++;
  var orphanParents=Object.keys(s.folder_child_counts).filter(function(id){return id!==Y3A_ROOT_ID&&!s.folder_ids[id];});var empty=[],nonempty=0,noBook=[];Object.keys(s.folder_ids).forEach(function(id){if(!s.folder_child_counts[id])empty.push({id:id,name:s.folder_names[id]});else nonempty++;if(!s.folder_has_book[id])noBook.push({id:id,name:s.folder_names[id],direct_children:s.folder_child_counts[id]||0});});
  var top=Object.keys(s.folder_child_counts).map(function(id){return {folder_id:id,child_count:s.folder_child_counts[id],name:s.folder_names[id]||''};}).sort(function(a,b){return b.child_count-a.child_count;}).slice(0,50);
   var report={schema_version:1,report_type:'yen3-catalog-v3-raw-audit',generated_at:new Date().toISOString(),source:{run_id:s.source_run_id,status:s.source_status,complete:s.source_status==='scan_complete',root_id:Y3A_ROOT_ID,started_at:s.source_started_at,completed_at:s.source_completed_at,raw_pages:s.source_page_count,pages_read:s.next_page},coverage:s.source_status==='scan_complete'?'complete':'partial — scanner was not scan_complete when audit started',totals:s.totals,folder_analysis:{folders_with_children:nonempty,empty_folders:empty.length,empty_folder_sample:empty.slice(0,100),folders_without_book_descendants:noBook.length,folders_without_book_descendants_sample:noBook.slice(0,200),folders_with_book_descendants:Object.keys(s.folder_has_book).length,top_folders_by_direct_children:top},mime_counts:y3aSortCounts_(s.mime_counts),extension_counts:y3aSortCounts_(s.extension_counts),packing_simulation:{policy:'max 1000 records and JSON payload <= byte ceiling; record bytes measured from JSON.stringify(record)', '512_KiB':s.pack512,'1_MiB':s.pack1024},largest_files:s.largest_files,page_metrics:{count:s.page_metrics.length,smallest_records:Math.min.apply(null,s.page_metrics.map(function(p){return p.records;})),largest_records:Math.max.apply(null,s.page_metrics.map(function(p){return p.records;})),average_records:Math.round(s.totals.records/Math.max(1,s.page_metrics.length)),largest_pages:s.page_metrics.slice().sort(function(a,b){return b.record_json_bytes-a.record_json_bytes;}).slice(0,20)},integrity:{missing_id:s.totals.missing_id,duplicate_ids:s.totals.duplicate_ids,missing_parent:s.totals.missing_parent,orphan_parent_ids:orphanParents.length,orphan_parent_sample:orphanParents.slice(0,100),duplicate_names_in_parent:s.totals.duplicate_names_in_parent,shortcuts:s.totals.shortcuts,zero_byte_files:s.totals.zero_byte_files}};
  var f=tangThuSystemFolder_().createFile('Yen3-Catalog-V3-Audit-'+s.run_id+'.json',JSON.stringify(report,null,2),MimeType.PLAIN_TEXT);
  s.report_file_id=f.getId();s.report_name=f.getName();s.report_summary={records:s.totals.records,folders:s.totals.folders,files:s.totals.files,bytes:s.totals.bytes,book_files:s.totals.book_files,empty_folders:empty.length,duplicate_ids:s.totals.duplicate_ids,missing_parent:s.totals.missing_parent};s.status='complete';s.completed_at=new Date().toISOString();
  // Keep detailed results in report; shrink checkpoint after finalization.
  s.id_seen={};s.folder_ids={};s.folder_child_counts={};s.folder_names={};s.folder_has_book={};s.source_folder_parent={};s.pack512={};s.pack1024={};s.parent_seen={};s.page_metrics=[];s.largest_files=[];s.mime_counts={};s.extension_counts={};y3aSaveState_(s);
}
function y3aPackAdd_(p,recordBytes,limit){var extra=recordBytes+(p.records?1:0);if(p.records&&(p.records>=1000||p.bytes+extra>limit)){p.shards++;p.records=0;p.bytes=11;extra=recordBytes;}if(recordBytes+12>limit){p.oversize++;p.shards++;p.records=0;p.bytes=11;return;}p.records++;p.bytes+=extra;}
function y3aSortCounts_(o){return Object.keys(o).map(function(k){return {value:k,count:o[k]};}).sort(function(a,b){return b.count-a.count;});}
function y3aReadSource_(){var id=PropertiesService.getScriptProperties().getProperty(Y3A_SOURCE_PROP);if(!id)throw new Error('Thiếu scanner checkpoint property '+Y3A_SOURCE_PROP);var s=JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));if(s.root_id!==Y3A_ROOT_ID)throw new Error('Source root mismatch.');return s;}
function y3aGetR2Batch_(keys){var p=PropertiesService.getScriptProperties(),base=String(p.getProperty('TANGTHU_R2_API_URL')||'').replace(/\/+$/,''),token=String(p.getProperty('TANGTHU_R2_API_TOKEN')||'');if(!base||!token)throw new Error('Thiếu R2 API URL/token.');var req=keys.map(function(k){return {url:base+'/v1/objects/'+encodeURIComponent(k),method:'get',headers:{Authorization:'Bearer '+token},muteHttpExceptions:true};});return UrlFetchApp.fetchAll(req).map(function(r,i){var c=r.getResponseCode();if(c!==200)throw new Error('R2 GET HTTP '+c+' key='+keys[i]+' body='+r.getContentText().slice(0,250));return JSON.parse(r.getContentText());});}
function y3aReadState_(){var id=PropertiesService.getScriptProperties().getProperty(Y3A_STATE_PROP);if(!id)throw new Error('Chưa có audit. Chạy startYen3CatalogV3Audit().');return JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));}
function y3aSaveState_(s){s.updated_at=new Date().toISOString();var id=PropertiesService.getScriptProperties().getProperty(Y3A_STATE_PROP);DriveApp.getFileById(id).setContent(JSON.stringify(s));}
function y3aSchedule_(){y3aClearTriggers_();ScriptApp.newTrigger(Y3A_HANDLER).timeBased().after(60000).create();}
function y3aClearTriggers_(){ScriptApp.getProjectTriggers().forEach(function(t){if(t.getHandlerFunction()===Y3A_HANDLER)ScriptApp.deleteTrigger(t);});}
function statusYen3CatalogV3Audit(){return y3aSummary_(y3aReadState_());}
function logYen3CatalogV3Audit(){var s=y3aReadState_();Logger.log('AUDIT STATUS\n'+JSON.stringify(y3aSummary_(s),null,2));if(s.report_file_id){var report=JSON.parse(DriveApp.getFileById(s.report_file_id).getBlob().getDataAsString('UTF-8'));Logger.log('AUDIT REPORT\n'+JSON.stringify(report,null,2));return report;}return y3aSummary_(s);}
function getYen3CatalogV3AuditReport(){var s=y3aReadState_();if(!s.report_file_id)throw new Error('Audit chưa hoàn tất.');return JSON.parse(DriveApp.getFileById(s.report_file_id).getBlob().getDataAsString('UTF-8'));}
function y3aSummary_(s){return {ok:s.status==='complete'||s.status==='running',status:s.status,run_id:s.run_id,source_run_id:s.source_run_id,source_status:s.source_status,pages_read:s.next_page,source_page_count:s.source_page_count,report_name:s.report_name||'',report_file_id:s.report_file_id||'',report_summary:s.report_summary||{},last_error:s.last_error||''};}
