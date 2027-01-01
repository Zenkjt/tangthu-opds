#!/usr/bin/env python3
import os
from pathlib import Path

path = Path("docs/index.html")
text = path.read_text(encoding="utf-8")

# Keep the three registration/export actions usable on narrow mobile screens.
text = text.replace(
    ".modal-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:12px}",
    ".modal-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin-top:12px}",
    1,
)

# The Web App URL is injected at build time from the repository variable:
# TANGTHU_APPS_SCRIPT_URL
APPS_SCRIPT_URL = os.environ.get("TANGTHU_APPS_SCRIPT_URL", "").strip()

start = text.find("  function showShelf(){")
if start < 0:
    raise SystemExit("Registration patch anchor missing: showShelf")

end = text.find("\n  function runSearch(){", start)
if end < 0:
    raise SystemExit("Registration patch anchor missing: showShelf end")

new_fn = r"""
  function showShelf(){
    var apiUrl=__API_URL__;
    var state={mode:'none',found:null,checkedId:'',folderName:'',check:null};

    modal('ĐĂNG KÝ / ĐỔI TÊN TỦ SÁCH',
      '<fieldset><legend>Google Drive</legend>'+
      '<label for="driveLink">Đường link thư mục</label>'+
      '<input id="driveLink" type="url" placeholder="https://drive.google.com/drive/folders/..." value="">'+
      '<div class="lookup-state" id="folderInfo">Chưa kiểm tra link.</div>'+
      '</fieldset>'+
      '<fieldset><legend>Tên hiển thị</legend>'+
      '<label for="shelfName">Tên tủ sách</label>'+
      '<input id="shelfName" type="text" placeholder="Tên muốn hiển thị trên Tàng Thư" value="">'+
      '</fieldset>'+
      '<div class="note">Tên <strong>Folder Google Drive</strong> là tên thật của thư mục trên Drive. Tên <strong>Tủ sách</strong> là tên hiển thị trong Tàng Thư và có thể đặt khác.</div>'+
      '<div class="note" id="inventoryInfo" hidden>Nút <strong>TTlistFull</strong> xuất danh mục sách của toàn bộ Tàng Thư và lưu vào thư mục gốc của tủ đang dán link. Danh mục gồm 13 định dạng sách; không tính font.</div>'+
      '<div class="lookup-state" id="shelfMsg">Chưa kiểm tra link.</div>'+
      '<div class="modal-actions"><button id="lookupBtn">Kiểm tra link</button><button id="shareBtn" disabled>Kiểm tra link trước</button><button id="inventoryBtn" disabled>TTlistFull</button></div>');

    var setMessage=function(s){$('shelfMsg').textContent=s};
    var setFolder=function(s){$('folderInfo').textContent=s};


    var updateAction=function(){
      var name=$('shelfName').value.trim();
      var isDelete=!!state.found && name.toUpperCase()==='DELETE';
      var btn=$('shareBtn');
      var blocked=state.check && state.check.can_mutate===false;

      if(state.mode==='create'){
        btn.textContent='Tạo tủ';
        btn.disabled=!state.checkedId || !name;
      }else if(state.mode==='rename'){
        if(isDelete){
          btn.textContent='Xóa tủ';
          btn.disabled=!state.checkedId || blocked;
        }else{
          btn.textContent='Đổi tên';
          btn.disabled=!state.checkedId || !name || blocked;
        }
      }else if(state.mode==='delete'){
        btn.textContent='Xóa tủ';
        btn.disabled=!state.checkedId || blocked;
      }else{
        btn.textContent='Kiểm tra link trước';
        btn.disabled=true;
      }
      var inventory=$('inventoryBtn');
      var inventoryReady=!!state.checkedId && !!state.found && state.found.enabled!==false;
      inventory.disabled=!apiUrl || !inventoryReady;
      $('inventoryInfo').hidden=!inventoryReady;
      inventory.title=inventory.disabled?'Chỉ xuất danh mục vào tủ đã đăng ký và đang hoạt động.':'Xuất danh mục toàn Tàng Thư vào tủ này.';
    };

    var localLookup=function(id){
      return branches().find(function(x){
        return String(x.root_folder_id)===String(id);
      }) || null;
    };

    $('lookupBtn').onclick=function(){
      var link=$('driveLink').value.trim();
      var id=parseDriveId(link);

      if(!id){
        state={mode:'none',found:null,checkedId:'',folderName:'',check:null};
        setFolder('Không nhận ra Folder ID từ đường link Google Drive này.');
        setMessage('Hãy kiểm tra lại đường link.');
        $('shelfName').value='';
        updateAction();
        return;
      }

      if(!apiUrl){
        var local=localLookup(id);
        state.checkedId=id;
        state.mode=local?'rename':'create';
        state.folderName='';
        state.found=local;
        setFolder(local
          ? 'Folder đã đăng ký trong Tàng Thư.'
          : 'Apps Script chưa được cấu hình.');
        $('shelfName').value=local?local.name:'';
        setMessage(local
          ? 'Đã nhận ra tủ hiện tại. Đổi tên hoặc nhập DELETE để xóa.'
          : 'Link hợp lệ về cú pháp nhưng cần Apps Script để kiểm tra folder thật.');
        updateAction();
        return;
      }

      setFolder('Đang kiểm tra Google Drive...');
      setMessage('Đang kiểm tra link...');
      $('lookupBtn').disabled=true;

      var url=apiUrl+'?action=check&drive='+encodeURIComponent(link);

      fetch(url,{method:'GET',redirect:'follow'})
        .then(function(r){
          if(!r.ok) throw new Error('HTTP '+r.status);
          return r.json();
        })
        .then(function(data){
          if(modalGeneration!==window.__tangthuModalGeneration)return;
          if(!data.ok){
            state={mode:'none',found:null,checkedId:'',folderName:'',check:data};
            setFolder(data.error||'Không thể kiểm tra folder.');
            setMessage('Link chưa sẵn sàng để đăng ký.');
            $('shelfName').value='';
            updateAction();
            return;
          }

          var found=localLookup(data.folder_id);
          state.checkedId=data.folder_id;
          state.folderName=data.folder_name||'';
          state.found=found;

          if(found){
            state.mode='rename';
            $('shelfName').value=found.name;
            setFolder('Folder Google Drive: '+(data.folder_name||'—'));
            setMessage('Đã nhận ra tủ "'+found.name+'". Đổi tên hoặc nhập DELETE để xóa.');
          }else{
            state.mode='create';
            $('shelfName').value='';
            setFolder('Folder Google Drive: '+(data.folder_name||'—'));
            setMessage('Folder chưa đăng ký. Nhập tên tủ rồi bấm Tạo tủ.');
          }

          updateAction();
        })
        .catch(function(err){
          state={mode:'none',found:null,checkedId:'',folderName:'',check:null};
          setFolder('Không gọi được Apps Script.');
          setMessage(String(err));
          updateAction();
        })
        .finally(function(){
          $('lookupBtn').disabled=false;
        });
    };

    $('shelfName').oninput=updateAction;

    $('driveLink').oninput=function(){
      state={mode:'none',found:null,checkedId:'',folderName:'',check:null};
      setFolder('Đã thay đổi link. Bấm Kiểm tra link.');
      setMessage('Chưa kiểm tra link.');
      updateAction();
    };

    $('inventoryBtn').onclick=function(){
      var id=state.checkedId;
      if(!id || !state.found)return;
      var button=$('inventoryBtn');
      var lookup=$('lookupBtn');
      button.disabled=true;
      lookup.disabled=true;
      setMessage('Đang lấy catalog mới nhất và tạo TTlist.xlsx…');
      fetch('/api/export-inventory',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({folder_id:id})
      })
        .then(function(r){return r.json().then(function(data){if(!r.ok)throw new Error(data.error||('HTTP '+r.status));return data;});})
        .then(function(data){
          if(!data.ok)throw new Error(data.error||'Không thể tạo danh mục.');
          setMessage('Đã tạo '+(data.filename||'TTlist.xlsx')+' trong thư mục gốc của tủ "'+state.found.name+'". '+(data.book_count||0)+' file sách, '+(data.shelf_count||0)+' tủ.');
        })
        .catch(function(err){setMessage('Không xuất được TTlist.xlsx: '+String(err));})
        .finally(function(){button.disabled=false;lookup.disabled=false;updateAction();});
    };

    $('shareBtn').onclick=function(){
      var link=$('driveLink').value.trim();
      var id=parseDriveId(link);
      var name=$('shelfName').value.trim();

      if(!apiUrl || !id || id!==state.checkedId)return;

      var isDelete=!!state.found && name.toUpperCase()==='DELETE';
      var action=isDelete?'delete':state.mode;

      if(action==='create' && !name)return;
      if(action==='rename' && !name)return;
      if(action==='delete' && !isDelete)return;
      if(state.check && state.check.can_mutate===false){
        setMessage('Tủ này đang trong thời gian chờ 24 giờ.');
        updateAction();
        return;
      }

      if(action==='delete'){
        if(!window.confirm('Xóa tủ "'+(state.found ? state.found.name : '')+'" khỏi Tàng Thư?'))return;
      }

      var btn=$('shareBtn');
      var lookup=$('lookupBtn');
      btn.disabled=true;
      lookup.disabled=true;
      setMessage(action==='create'
        ? 'Đang tạo tủ...'
        : action==='rename'
          ? 'Đang đổi tên tủ...'
          : 'Đang xóa tủ...');
      var modalGeneration=window.__tangthuModalGeneration;
      modalSetBusy(true,action==='create'?'đăng ký tủ sách':action==='rename'?'đổi tên tủ sách':'xóa tủ sách');

      fetch(apiUrl,{
        method:'POST',
        headers:{'Content-Type':'text/plain;charset=utf-8'},
        body:JSON.stringify({
          action:action,
          drive_url:link,
          display_name:action==='delete' ? 'DELETE' : name
        })
      })
        .then(function(r){
          return r.text().then(function(t){
            var data={};
            try{data=JSON.parse(t||'{}')}catch(e){throw new Error('Apps Script trả về dữ liệu không hợp lệ: '+t)}
            if(!r.ok) throw new Error('HTTP '+r.status);
            return data;
          });
        })
        .then(function(data){
          if(!data.ok){
            modalSetBusy(false,'');
            setMessage(data.error||'Không thể thực hiện thao tác.');
            if(data.next_mutation_at){
              setMessage((data.error||'Không thể thực hiện thao tác.')+
                ' Có thể thử lại sau '+data.next_mutation_at+'.');
            }
            return;
          }

          if(!data.queued && !data.build_dispatched){
            modalSetBusy(false,'');
            setMessage('Đã lưu tủ nhưng chưa xếp được luồng quét ưu tiên: '+(data.build_error||'lỗi không xác định')+'. Hãy thử lại thao tác đăng ký sau ít phút.');
            return;
          }

          setMessage(data.already_registered
            ? 'Tủ này đã được đăng ký. Đang kiểm tra và hoàn tất lần build còn thiếu…'
            : action==='create'
              ? 'Đã đăng ký tủ. Đang công bố metadata; tủ sẽ xuất hiện trước khi quét Drive hoàn tất…'
            : action==='rename'
              ? 'Đã đổi tên tủ. Đang chờ website cập nhật…'
              : 'Đã xóa tủ. Đang chờ website cập nhật…');

          waitForCatalogMutation(apiUrl,setMessage,action,data.branch_id,data.display_name||name,0,modalGeneration);
        })
        .catch(function(err){
          if(modalGeneration!==window.__tangthuModalGeneration)return;
          modalSetBusy(false,'');
          setMessage('Lỗi: '+String(err));
        })
        .finally(function(){
          lookup.disabled=false;
          updateAction();
        });
    };
  }

  function waitForCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt,modalGeneration){
    if(modalGeneration!==window.__tangthuModalGeneration)return;
    attempt=attempt||0;
    if(attempt>=720){
      modalSetBusy(false,'');
      closeModal(true);
      $('statusLeft').textContent='Tủ vẫn đang được xử lý. Mày có thể tải lại trang sau; hệ thống sẽ tiếp tục quét theo checkpoint.';
      return;
    }
    fetch('catalog.json?mutation='+Date.now(),{cache:'no-store'})
      .then(function(r){if(!r.ok)throw new Error('catalog '+r.status);return r.json();})
      .then(function(catalog){
        var shelf=(catalog.branches||[]).find(function(x){return String(x.id)===String(branchId)});
        // Registration publication is independent from Drive scanning.
        // An empty shelf is ready as soon as its catalog/root metadata is valid.
        var ready=action==='create' ? !!shelf
          : action==='rename' ? !!shelf && shelf.name===expectedName
          : action==='delete' ? !shelf : false;
        if(!ready){
          retryCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt,modalGeneration);
          return;
        }

        if(action!=='create'){
          modalSetBusy(false,'');
          closeModal(true);
          location.reload();
          return;
        }

        // Metadata-only publication is valid: the root shard may contain no
        // directories yet. Drive scanning and later Partial Build fill content.
        shelfMetadataReady(shelf).then(function(complete){
          if(modalGeneration!==window.__tangthuModalGeneration)return;
          if(!complete){
            retryCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt,modalGeneration);
            return;
          }
          publishNewShelf(apiUrl,catalog,shelf);
        }).catch(function(){
          retryCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt,modalGeneration);
        });
      })
      .catch(function(){
        window.setTimeout(function(){waitForCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt+1,modalGeneration);},5000);
      });
  }

  function retryCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt,modalGeneration){
    if(modalGeneration!==window.__tangthuModalGeneration)return;
    setMessage('Đã lưu. Đang chờ metadata và dữ liệu tủ được xuất bản… ('+(attempt+1)+'/720)');
    window.setTimeout(function(){waitForCatalogMutation(apiUrl,setMessage,action,branchId,expectedName,attempt+1,modalGeneration);},5000);
  }

  function shelfMetadataReady(shelf){
    if(!shelf || !shelf.id || !shelf.name || !shelf.root_folder_id ||
       !(Number(shelf.shelf_no)>0) || !shelf.root_shard || !shelf.revision)return Promise.resolve(false);
    var url=shelf.root_shard+'?metadata_check='+Date.now();
    return fetch(url,{cache:'no-store'}).then(function(r){
      if(!r.ok)throw new Error('root shard HTTP '+r.status);
      return r.json();
    }).then(function(root){
      return !!root && Number(root.version)>=2 &&
        String(root.branch_id)===String(shelf.id) &&
        String(root.root_folder_id)===String(shelf.root_folder_id) &&
        Array.isArray(root.root_shards) && Array.isArray(root.directories);
    });
  }

  function publishNewShelf(apiUrl,catalog,shelf){
    state.catalog=catalog;
    if(!state.branch){state.branch=shelf.id;state.parent=shelf.root_folder_id;}
    renderBranches();
    renderContent();
    modalSetBusy(false,'');
    closeModal(true);
    $('statusLeft').textContent='Tủ mới đã được đăng ký và công bố. Nội dung sẽ được bổ sung khi quét Drive hoàn tất.';
  }

"""

new_fn = new_fn.replace("__API_URL__", repr(APPS_SCRIPT_URL))
text = text[:start] + new_fn + text[end:]

# Inject shelf-help CSS into the existing stylesheet, not the bare <head>.
if "</style>" not in text:
    raise SystemExit("Registration patch anchor missing: </style>")

help_css = """
/* Shelf registration help */
.shelf-help-panel{margin:0 0 12px;padding:10px;background:#ffffcc;border:1px solid #888;line-height:1.5}
.shelf-help-panel p{margin:0 0 9px}
.shelf-help-panel p:last-child{margin-bottom:0}
.shelf-help-panel code{font-family:Consolas,monospace}
#shelfHelpBtn{min-width:28px;height:24px;padding:0 7px;margin:0 4px 0 0;background:#c0c0c0;color:#000;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555;font-weight:bold;cursor:pointer;flex:0 0 auto}
#shelfHelpBtn:active{border-color:#555 #fff #fff #555;padding:1px 6px 0 8px}
.modal-title{display:flex;align-items:center;gap:4px}
#modalTitle{flex:1 1 auto;min-width:0}
.modal-title #shelfHelpBtn{margin-left:0;margin-right:2px}
.modal-title #modalClose{flex:0 0 auto;margin-left:0}
"""

# Rebuild from the original generated HTML every run; remove any old help CSS safely.
# Previous versions inserted CSS via </head>, causing the CSS source to be visible as page text.
import re
shelf_help_block = re.compile(r"/\* Shelf registration help \*/.*?(?=</style>)", re.S)
text = shelf_help_block.sub("", text)
text = text.replace("</style>", help_css + "\n</style>", 1)

# Keep the help button script outside CSS and attach it to the shelf modal only.
help_script = r"""
<script>
(function(){
  var HELP_ID='shelfHelpBtn', PANEL_ID='shelfHelpPanel';
  function isShelfModal(){
    var t=document.getElementById('modalTitle');
    if(!t)return false;
    var s=(t.textContent||'').trim().toUpperCase();
    return s==='ĐĂNG KÝ / ĐỔI TÊN TỦ SÁCH';
  }
  function sync(){
    var title=document.getElementById('modalTitle'),body=document.getElementById('modalBody'),close=document.getElementById('modalClose');
    if(!title||!body||!close)return;
    var b=document.getElementById(HELP_ID),p=document.getElementById(PANEL_ID);
    if(!isShelfModal()){if(b)b.remove();if(p)p.remove();return;}
    if(!b){
      b=document.createElement('button');b.id=HELP_ID;b.type='button';b.textContent='?';
      b.title='Hướng dẫn đăng ký tủ sách';
      b.onclick=function(){var x=document.getElementById(PANEL_ID);if(x)x.hidden=!x.hidden;};
      close.parentNode.insertBefore(b,close);
    }
    if(!p){
      p=document.createElement('div');p.id=PANEL_ID;p.className='shelf-help-panel';p.hidden=true;
      p.innerHTML=
        '<p>Đăng ký tủ sách để có thể dễ dàng tải sách từ thư mục của bạn về máy đọc sách qua hệ thống OPDS.</p>'+
        '<p><strong>Chuẩn bị:</strong> thư mục Google chia sẻ của bạn cần được để chế độ public - any one with the link can view, chép sách, font vào đó, sách hỗ trợ EPUB, MOBI, AZW3, CBZ, LIT, CHM, PRC, PDF, ZIP, RAR, DOC, DOCX, TXT và MD; không giới hạn dung lượng file do Tàng Thư áp dụng.</p>'+
        '<p>Dán địa chỉ thư mục đó vào ô <strong>"Đường link"</strong>, đặt tên tủ sao cho dễ nhớ (trong ô <strong>"Tên tủ"</strong>).</p>'+
        '<p>Bấm <strong>kiểm tra link</strong>, rồi bấm <strong>tạo tủ</strong>.</p>'+
        '<p>Bạn có thể đổi tên/xóa tủ bằng cách dán lại địa chỉ thư mục Google vào ô <strong>"Đường link"</strong>.</p>'+
        '<p>Trên máy đọc sách của bạn, trong cài đặt OPDS server điền địa chỉ: <code>https://tangthu.pages.dev/opds</code></p>'+
        '<p>Truy cập OPDS trên máy đọc sách để tải sách về theo nhu cầu.</p>'+
        '<p>Nếu google folder của bạn không truy cập được vì bạn xóa hay khóa thư mục, tủ sách của bạn sẽ bị tạm treo và sau 1 tuần sẽ bị ẩn khỏi Tàng thư.</p>'+
        '<p>Thư mục chứa sách của bạn hoàn toàn do bạn quản lý, không ai can thiệp thêm, xóa file được ngoài chính bạn. Tuy nhiên vẫn nên sử dụng tài khoản Google phụ cho việc này.</p>'+
        '<p>Happy reading<br>Zenkjt</p>';
      body.insertBefore(p,body.firstChild);
    }
  }
  var obs=new MutationObserver(sync);
  function start(){sync();var t=document.getElementById('modalTitle');if(t)obs.observe(t,{childList:true,subtree:true,characterData:true});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
</script>
"""

# Replace only our prior script if present, so the patch remains safe on reruns.
old_script_start=text.find("<script>\\n(function(){\\n  var HELP_ID=")
if old_script_start < 0:
    old_script_start=text.find("<script>\n(function(){\n  var HELP_ID=")
if old_script_start >= 0:
    old_script_end=text.find("</script>",old_script_start)
    if old_script_end < 0:
        raise SystemExit("Registration patch anchor missing: help script end")
    text=text[:old_script_start]+text[old_script_end+len("</script>"):]
if "var HELP_ID='shelfHelpBtn'" not in text:
    text=text.replace("</body>", help_script + "\n</body>", 1)

path.write_text(text, encoding="utf-8")

print(f"Đã tạo file hoàn chỉnh: {path}")
print("Đã sửa CSS help vào đúng <style>, căn nút ? sát nút ×; giữ nguyên logic nghiệp vụ.")
