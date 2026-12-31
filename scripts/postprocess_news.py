#!/usr/bin/env python3
from pathlib import Path

path = Path("docs/index.html")
text = path.read_text(encoding="utf-8")

tool_anchor = '<button class="tool" id="shelfBtn"><span class="ico">📚</span><span class="lbl">Tủ sách</span></button>'
if 'id="newsBtn"' not in text:
    if tool_anchor not in text:
        raise SystemExit("News UI patch anchor missing: shelfBtn")
    text = text.replace(
        tool_anchor,
        tool_anchor + '\n    <button class="tool" id="newsBtn"><span class="ico">📰</span><span class="lbl">Tin tức</span></button>',
        1,
    )

anchor = "  function showShelf(){"
if anchor not in text:
    raise SystemExit("News UI patch anchor missing: showShelf")

if "function showNews(){" in text:
    start = text.index("  function showNews(){")
    end = text.index("\n  }\n\n", start) + len("\n  }")
    text = text[:start] + text[end:]

news_fn = r'''  function showNews(){
    var draft={branch:null,mode:'text',sources:[],selected:{},touched:{},pending:{}};
    var guard=function(e){
      var t=e.target;
      if(!t||!t.closest)return;
      var input=t.closest('#newsSourceUrl, #newsShelfUrl, #newsSources input');
      if(input&&(e.key==='Backspace'||e.key==='Delete'))e.stopImmediatePropagation();
    };
    window.addEventListener('keydown',guard,true);

    modal('THƯ VIỆN NGUỒN TIN',
      '<fieldset><legend>Thêm nguồn tin (không bắt buộc)</legend>'+
      '<div class="news-url-row"><div class="news-url-field">'+
      '<label for="newsSourceUrl">URL nguồn</label>'+
      '<input id="newsSourceUrl" type="url" placeholder="https://..." value="" autocomplete="off">'+
      '</div><button id="newsCheckBtn" class="news-inline-btn" type="button">Kiểm tra</button></div>'+
      '<div class="lookup-state" id="newsCheck">Chưa kiểm tra nguồn.</div></fieldset>'+

      '<fieldset><legend>Nguồn đang có</legend>'+
      '<div class="news-hint">Chọn nguồn tin và số bài báo lấy về mỗi ngày (5-25 bài)</div>'+
      '<div id="newsSources" class="news-sources"><div class="empty">Đang tải danh sách nguồn tin...</div></div>'+
      '<div class="lookup-state" id="newsSummary">Tổng cộng: 0 nguồn · 0 bài</div></fieldset>'+

      '<fieldset><legend>Chế độ bản tin</legend>'+
      '<label><input type="radio" name="newsMode" value="text" checked> Chỉ chữ (tối đa 200 bài)</label>'+
      '<label><input type="radio" name="newsMode" value="images"> Có hình (tối đa 100 bài)</label>'+
      '<div class="news-warning" id="newsModeWarning"></div></fieldset>'+

      '<fieldset><legend>Địa chỉ nhận tin</legend>'+
      '<div class="news-hint">Dán địa chỉ tủ sách của bạn bên dưới và chọn đăng ký, chú ý Google folder phải để chế độ public/everyone can edit.</div>'+
      '<input id="newsShelfUrl" type="url" placeholder="https://drive.google.com/drive/folders/..." autocomplete="off">'+
      '<div class="lookup-state" id="newsShelfStatus">Tủ sách nhận tin</div>'+
      '<div class="modal-actions news-register-actions"><button id="newsRegisterBtn" disabled type="button">Đăng ký</button></div>'+
      '</fieldset>');

    var newsWorkerUrl='https://tangthu-news-worker.mienluonngon.workers.dev';
    var configUrl=newsWorkerUrl+'/news/config';
    var registry=[],subscriptions=[],branchesList=[];

    function canonicalize(value){
      try{
        var u=new URL(String(value||'').trim());
        if(u.protocol!=='http:'&&u.protocol!=='https:')return '';
        u.hash='';
        if(u.pathname.length>1)u.pathname=u.pathname.replace(/\/+$/,'');
        return u.toString();
      }catch(e){return '';}
    }

    function repairMojibake(value){
      var text=String(value||'');
      if(!/[ÃÂ]/.test(text))return text;
      try{
        var bytes=Uint8Array.from(text,function(ch){return ch.charCodeAt(0)&255;});
        return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      }catch(e){return text;}
    }

    function displaySourceName(value){
      return repairMojibake(value).replace(/\s+/g,' ').trim();
    }

    function workerPost(path,body){
      return fetch(newsWorkerUrl+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
        .then(function(r){
          return r.json().catch(function(){return {};}).then(function(d){
            if(!r.ok||d.ok===false)throw new Error(d.error||('HTTP '+r.status));
            return d;
          });
        });
    }

    function loadJSON(url){
      return fetch(url,{cache:'no-store'}).then(function(r){
        if(!r.ok)throw new Error('HTTP '+r.status);
        return r.json();
      });
    }

    function selectedSources(){
      return draft.sources.filter(function(s){
        return draft.selected[s.id]&&draft.selected[s.id].checked;
      }).map(function(s){
        var n=Number(draft.selected[s.id].count);
        if(!Number.isFinite(n))n=5;
        n=Math.max(5,Math.min(25,Math.round(n)));
        return {id:s.id,count:n};
      });
    }

    function selectedTotal(){
      return selectedSources().reduce(function(total,item){return total+item.count;},0);
    }

    function updateRegisterState(){
      var btn=$('newsRegisterBtn');
      if(!btn)return;
      var hasExisting=draft.branch&&subscriptions.some(function(x){return x.branch_id===draft.branch.id&&x.enabled!==false;});
      btn.disabled=!(draft.branch&&(selectedSources().length||hasExisting));
      btn.textContent=hasExisting?'Cập nhật đăng ký':'Đăng ký';
    }

    function enforceMode(){
      var total=selectedTotal();
      var img=document.querySelector('input[name="newsMode"][value="images"]');
      var txt=document.querySelector('input[name="newsMode"][value="text"]');
      var warning=$('newsModeWarning');
      if(!img||!txt||!warning)return;
      if(total>200){
        draft.mode='text';
        txt.checked=true;
        img.checked=false;
        warning.textContent='Tổng số bài tối đa là 200. Vui lòng giảm số bài.';
      }else if(draft.mode==='images'&&total>100){
        draft.mode='text';
        txt.checked=true;
        img.checked=false;
        warning.textContent='Có hình tối đa 100 bài. Đã tự chuyển về “Chỉ chữ”; nếu muốn dùng hình, vui lòng giảm tổng số bài xuống 100 hoặc ít hơn.';
      }else{
        warning.textContent='';
      }
    }

    function updateSummary(){
      var summary=$('newsSummary');
      if(summary)summary.textContent='Tổng cộng: '+selectedSources().length+' nguồn · '+selectedTotal()+' bài';
      enforceMode();
      updateRegisterState();
    }

    function branchFromUrl(value){
      var raw=String(value||'').trim(),id='';
      try{
        var u=new URL(raw),m=u.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
        id=m?m[1]:(u.searchParams.get('id')||'');
      }catch(e){}
      if(!id){
        var m=raw.match(/^[a-zA-Z0-9_-]{10,}$/);
        if(m)id=m[0];
      }
      return id?(branchesList.find(function(b){return b.enabled!==false&&b.root_folder_id===id;})||null):null;
    }

    function syncSelectionForBranch(){
      draft.sources.forEach(function(s){
        if(draft.touched[s.id])return;
        var sub=draft.branch?subscriptions.find(function(x){
          return x.branch_id===draft.branch.id&&x.source_id===s.id&&x.enabled!==false;
        }):null;
        draft.selected[s.id]={checked:!!sub,count:sub?(Number(sub.article_count)||5):5};
      });
    }

    function renderSources(){
      var host=$('newsSources');
      if(!host)return;
      var active=draft.sources.filter(function(s){return s.enabled!==false;});
      if(!active.length){
        host.innerHTML='<div class="empty">Chưa có nguồn tin.</div>';
        updateSummary();
        return;
      }

      host.innerHTML=active.map(function(s){
        var sel=draft.selected[s.id]||{checked:false,count:5};
        var name=displaySourceName(s.name||s.url);
        var fullName=repairMojibake(s.name||s.url);
        var count=Math.max(5,Math.min(25,Number(sel.count)||5));
        return '<div class="news-source-row">'+
          '<label class="news-source-main">'+
          '<input class="news-source-check" type="checkbox" data-id="'+esc(s.id)+'" '+(sel.checked?'checked':'')+'>'+
          '<span title="'+esc(fullName)+'"><a href="'+esc(s.url)+'" target="_blank" rel="noopener">'+esc(name)+'</a></span>'+
          '</label>'+
          '<input class="news-count" data-id="'+esc(s.id)+'" type="number" min="5" max="25" value="'+count+'" '+(sel.checked?'':'disabled')+'>'+
          '</div>';
      }).join('');

      host.querySelectorAll('.news-source-check').forEach(function(box){
        box.addEventListener('change',function(e){
          e.stopPropagation();
          var id=box.dataset.id;
          var input=host.querySelector('.news-count[data-id="'+id+'"]');
          if(!draft.selected[id])draft.selected[id]={checked:false,count:5};
          draft.selected[id].checked=box.checked;
          draft.touched[id]=true;
          if(input)input.disabled=!box.checked;
          if(draft.branch)$('newsShelfStatus').textContent='Tủ sách: '+(draft.branch.display_name||draft.branch.id);
          else $('newsShelfStatus').textContent='Tủ sách nhận tin';
          updateSummary();
        });
      });

      host.querySelectorAll('.news-count').forEach(function(input){
        input.addEventListener('input',function(e){
          e.stopPropagation();
          var id=input.dataset.id,n=Number(input.value);
          if(!draft.selected[id])draft.selected[id]={checked:false,count:5};
          if(Number.isFinite(n))draft.selected[id].count=Math.max(5,Math.min(25,Math.round(n)));
          draft.touched[id]=true;
          updateSummary();
        });
      });

      updateSummary();
    }

    function resetSourceForm(){
      $('newsSourceUrl').value='';
      $('newsCheck').textContent='Chưa kiểm tra nguồn.';
      $('newsCheckBtn').textContent='Kiểm tra';
      $('newsCheckBtn').disabled=false;
      $('newsCheckBtn').onclick=checkSource;
    }

    function addDraftSource(source){
      var canonical=canonicalize(source.url);
      var existing=draft.sources.find(function(s){return s.id===source.id||canonicalize(s.url)===canonical;});
      if(existing)return existing;
      var copy=JSON.parse(JSON.stringify(source));
      copy.url=canonical||copy.url;
      copy.name=copy.url;
      copy.enabled=true;
      draft.sources.push(copy);
      if(!draft.selected[copy.id])draft.selected[copy.id]={checked:false,count:5};
      return copy;
    }

    function checkSource(){
      var canonical=canonicalize($('newsSourceUrl').value);
      if(!canonical){
        $('newsCheck').textContent='URL không hợp lệ.';
        return;
      }
      $('newsCheckBtn').disabled=true;
      $('newsCheck').textContent='Đang kiểm tra nguồn...';

      workerPost('/source/check',{url:canonical}).then(function(result){
        var source=result.source||{};
        if(!source.id||!source.url)throw new Error('Worker trả về thông tin nguồn không hợp lệ');
        source.url=canonicalize(source.url)||canonical;
        source.name=source.url;
        var existing=draft.sources.find(function(s){return s.id===source.id||canonicalize(s.url)===source.url;});
        if(existing){
          $('newsCheck').textContent='Nguồn này đã có trong thư viện.';
          $('newsCheckBtn').textContent='Đã có';
          $('newsCheckBtn').disabled=true;
          return;
        }
        $('newsCheck').textContent='Nguồn hợp lệ: '+displaySourceName(source.url);
        $('newsCheckBtn').textContent='Thêm nguồn';
        $('newsCheckBtn').disabled=false;
        $('newsCheckBtn').onclick=function(){
          $('newsCheckBtn').disabled=true;
          $('newsCheck').textContent='Đang thêm nguồn...';
          workerPost('/source/add',{url:source.url}).then(function(result){
            var added=result.source||source;
            added.url=canonicalize(added.url)||source.url;
            added.name=added.url;
            addDraftSource(added);
            $('newsCheck').textContent='Đã thêm nguồn: '+displaySourceName(added.url);
            renderSources();
            resetSourceForm();
          }).catch(function(err){
            $('newsCheck').textContent='Không thể thêm nguồn: '+err.message;
            $('newsCheckBtn').textContent='Thêm nguồn';
            $('newsCheckBtn').disabled=false;
          });
        };
      }).catch(function(err){
        $('newsCheck').textContent='Không thể kiểm tra nguồn: '+err.message;
        $('newsCheckBtn').textContent='Kiểm tra';
        $('newsCheckBtn').disabled=false;
        $('newsCheckBtn').onclick=checkSource;
      });
    }

    $('newsSourceUrl').addEventListener('input',function(e){
      e.stopPropagation();
      $('newsCheck').textContent='Chưa kiểm tra nguồn.';
      $('newsCheckBtn').textContent='Kiểm tra';
      $('newsCheckBtn').disabled=false;
      $('newsCheckBtn').onclick=checkSource;
    });

    $('newsSourceUrl').addEventListener('keydown',function(e){e.stopPropagation();});
    $('newsCheckBtn').onclick=checkSource;

    $('newsShelfUrl').addEventListener('input',function(e){
      e.stopPropagation();
      draft.branch=null;
      $('newsShelfStatus').textContent='Tủ sách nhận tin';
      $('newsRegisterBtn').disabled=true;
      clearTimeout(window.__tangthuNewsShelfTimer);
      window.__tangthuNewsShelfTimer=setTimeout(checkShelf,300);
    });

    $('newsShelfUrl').addEventListener('keydown',function(e){e.stopPropagation();});

    document.querySelectorAll('input[name="newsMode"]').forEach(function(radio){
      radio.addEventListener('change',function(e){
        e.stopPropagation();
        draft.mode=this.value;
        $('newsShelfStatus').textContent=draft.branch?'Tủ sách: '+(draft.branch.display_name||draft.branch.id):'Tủ sách nhận tin';
        updateSummary();
      });
    });

    function checkShelf(){
      var raw=$('newsShelfUrl').value.trim();
      if(!raw){
        draft.branch=null;
        $('newsShelfStatus').textContent='Tủ sách nhận tin';
        updateRegisterState();
        return;
      }

      var branch=branchFromUrl(raw);
      if(!branch){
        draft.branch=null;
        $('newsShelfStatus').textContent='tủ sách không tồn tại, vui lòng tạo tủ';
        updateRegisterState();
        return;
      }

      draft.branch=branch;
      syncSelectionForBranch();
      $('newsShelfStatus').textContent='Tủ sách: '+(branch.display_name||branch.id);
      renderSources();
    }

    $('newsRegisterBtn').onclick=function(e){
      e.preventDefault();
      e.stopPropagation();

      var branch=draft.branch;
      var selected=selectedSources();
      var total=selectedTotal();
      var mode=draft.mode;

      if(!branch)return;
      if(total>200){enforceMode();return;}
      if(mode==='images'&&total>100){enforceMode();return;}

      var btn=$('newsRegisterBtn');
      btn.disabled=true;
      $('newsShelfStatus').textContent='Đang đăng ký nhận tin...';

      var newSources=draft.sources.filter(function(s){return draft.pending[s.id];}).map(function(s){
        return {id:s.id,name:s.name,url:s.url,enabled:true};
      });

      if(window.__tangthuModalSetBusy)window.__tangthuModalSetBusy(true,'đăng ký nhận tin');
      workerPost('/news/register',{
        branch_id:branch.id,
        edition_mode:mode,
        total_articles:total,
        new_sources:newSources,
        subscriptions:selected.map(function(x){
          return {source_id:x.id,article_count:x.count};
        })
      }).then(function(result){
        if(window.__tangthuModalSetBusy)window.__tangthuModalSetBusy(false,'');
        var anySelected=selected.length>0;
        $('newsShelfStatus').textContent=anySelected?((result.branch_name||branch.display_name||branch.id)+' đăng ký nhận tin thành công'):((result.branch_name||branch.display_name||branch.id)+' đã hủy nhận tin');
        btn.disabled=true;
        draft.pending={};
        loadJSON(configUrl).then(function(cfg){subscriptions=Array.isArray(cfg.subscriptions)?cfg.subscriptions:subscriptions;syncSelectionForBranch();renderSources();});
      }).catch(function(err){
        if(window.__tangthuModalSetBusy)window.__tangthuModalSetBusy(false,'');
        $('newsShelfStatus').textContent='Không thể đăng ký nhận tin: '+err.message;
        btn.disabled=false;
      });
    };

    loadJSON(configUrl).then(function(cfg){
      registry=Array.isArray(cfg.sources)?cfg.sources.map(function(s){
        s.name=s.url||repairMojibake(s.name);
        return s;
      }):[];
      subscriptions=Array.isArray(cfg.subscriptions)?cfg.subscriptions:[];
      branchesList=Array.isArray(cfg.branches)?cfg.branches:[];
      draft.sources=registry.slice();
      syncSelectionForBranch();
      renderSources();
      updateRegisterState();
    }).catch(function(err){
      $('newsSources').innerHTML='<div class="empty">Không tải được Bulletin Registry: '+esc(String(err))+'</div>';
      updateRegisterState();
    });
  }

'''

text = text.replace(anchor, news_fn + anchor, 1)

marker = "$('shelfBtn').onclick=showShelf;"
if "  $('newsBtn').onclick=showNews;" not in text:
    if marker not in text:
        raise SystemExit("News UI patch anchor missing: shelfBtn handler")
    text = text.replace(marker, marker + "\n  $('newsBtn').onclick=showNews;", 1)

if ".news-source-row{" not in text:
    css = r''' .news-url-row{display:flex;align-items:flex-end;gap:10px}.news-url-field{flex:1;min-width:0}.news-inline-btn{height:38px;min-width:120px}.news-sources{display:flex;flex-direction:column;gap:4px}.news-source-row{display:flex;align-items:center;gap:8px;padding:6px 4px;border-bottom:1px dotted #aaa}.news-source-main{display:flex;align-items:center;gap:7px;min-width:0;flex:1}.news-source-main span{min-width:0;overflow-wrap:anywhere;word-break:break-word;white-space:normal}.news-source-main a{color:#000}.news-count{width:70px;height:30px;padding:3px 5px;border:2px solid #777;border-right-color:#fff;border-bottom-color:#fff;background:#fff}.news-count:disabled{background:#ddd;color:#777}.news-hint{margin:0 0 8px;font-size:12px;color:#555}.news-warning{margin-top:7px;color:#555}.news-warning:empty{display:none}.news-register-actions{justify-content:flex-end}'''
    text = text.replace("</style>", css + "</style>", 1)

# News modal UX: keep the title bar and close control visible while the source list scrolls.
if ".modal-title{position:sticky" not in text:
    if "</style>" not in text:
        raise SystemExit("News UI patch anchor missing: </style>")
    text = text.replace("</style>", ' .modal{overflow:hidden!important}.modal-title{position:sticky;top:0;z-index:30}.modal-body{overflow:auto;max-height:calc(90vh - 42px)}.news-help-panel{margin:0 0 12px;padding:10px;background:#ffffcc;border:1px solid #888;line-height:1.5}.news-help-panel p{margin:0 0 9px}.news-help-panel p:last-child{margin-bottom:0}.news-help-panel strong{font-weight:bold}.news-help-panel code{font-family:Consolas,monospace}#newsHelpBtn{min-width:28px;height:24px;padding:0 7px;margin-left:auto;margin-right:5px;background:#c0c0c0;color:#000;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555;font-weight:bold}#newsHelpBtn:active{border-color:#555 #fff #fff #555;padding:1px 6px 0 8px}' + "</style>", 1)
    if "</body>" in text:
        text = text.replace("</body>", '<script>\n(function(){\n  function installNewsModalUX(){\n    var title=document.getElementById(\'modalTitle\');\n    var body=document.getElementById(\'modalBody\');\n    var close=document.getElementById(\'modalClose\');\n    if(!title||!body)return;\n\n    function isNews(){\n      return (title.textContent||\'\').trim()===\'THƯ VIỆN NGUỒN TIN\';\n    }\n\n    function removeHelp(){\n      var btn=document.getElementById(\'newsHelpBtn\');\n      if(btn)btn.remove();\n      var panel=body.querySelector(\'.news-help-panel\');\n      if(panel)panel.remove();\n    }\n\n    function ensureHelp(){\n      if(!isNews()){\n        removeHelp();\n        return;\n      }\n      if(document.getElementById(\'newsHelpBtn\'))return;\n\n      var btn=document.createElement(\'button\');\n      btn.id=\'newsHelpBtn\';\n      btn.type=\'button\';\n      btn.title=\'Hướng dẫn\';\n      btn.setAttribute(\'aria-label\',\'Hướng dẫn\');\n      btn.textContent=\'?\';\n\n      btn.addEventListener(\'click\',function(e){\n        e.preventDefault();\n        e.stopPropagation();\n        var panel=body.querySelector(\'.news-help-panel\');\n        if(panel){\n          panel.remove();\n          return;\n        }\n\n        panel=document.createElement(\'div\');\n        panel.className=\'news-help-panel\';\n        panel.innerHTML=\n          \'<p><strong>Đăng ký để có bản tin mỗi ngày trong tủ sách của bạn.</strong></p>\'+\n          \'<p>Tin được cập nhật mỗi ngày lúc 7h sáng giờ Hà Nội vào file <code>0neNews.epub</code> trong thư mục chia sẻ (tủ sách) của bạn để sẵn sàng tải về máy đọc sách qua OPDS.</p>\'+\n          \'<p><strong>Chuẩn bị:</strong> thư mục Google chia sẻ của bạn cần được để chế độ public - Anyone with the link can EDIT (để Tàng Thư có thể cập nhật file tin tức).</p>\'+\n          \'<p>Tick chọn nguồn tin bạn muốn + số bài báo lấy từ mỗi nguồn + ảnh hoặc chỉ text.</p>\'+\n          \'<p>Bạn cũng có thể đóng góp thêm nguồn tin bằng cách chép đường dẫn báo/chuyên mục vào ô "thêm nguồn" và bấm kiểm tra/thêm.</p>\'+\n          \'<p>Dán địa chỉ thư mục Google vào ô "Địa chỉ nhận tin" và bấm đăng ký. Sau này muốn điều chỉnh nguồn tin/số bài, bạn quay lại đây, dán địa chỉ tủ sách và thực hiện điều chỉnh.</p>\'+\n          \'<p>Happy reading.<br>Zenkjt</p>\';\n\n        body.insertBefore(panel,body.firstChild);\n      });\n\n      if(close&&close.parentNode)close.parentNode.insertBefore(btn,close);\n      else title.appendChild(btn);\n    }\n\n    ensureHelp();\n    var observer=new MutationObserver(ensureHelp);\n    observer.observe(title,{childList:true,subtree:true,characterData:true});\n  }\n\n  if(document.readyState===\'loading\'){\n    document.addEventListener(\'DOMContentLoaded\',installNewsModalUX);\n  }else{\n    installNewsModalUX();\n  }\n})();\n</script>\n' + "\n</body>", 1)
    elif "</html>" in text:
        text = text.replace("</html>", '<script>\n(function(){\n  function installNewsModalUX(){\n    var title=document.getElementById(\'modalTitle\');\n    var body=document.getElementById(\'modalBody\');\n    var close=document.getElementById(\'modalClose\');\n    if(!title||!body)return;\n\n    function isNews(){\n      return (title.textContent||\'\').trim()===\'THƯ VIỆN NGUỒN TIN\';\n    }\n\n    function removeHelp(){\n      var btn=document.getElementById(\'newsHelpBtn\');\n      if(btn)btn.remove();\n      var panel=body.querySelector(\'.news-help-panel\');\n      if(panel)panel.remove();\n    }\n\n    function ensureHelp(){\n      if(!isNews()){\n        removeHelp();\n        return;\n      }\n      if(document.getElementById(\'newsHelpBtn\'))return;\n\n      var btn=document.createElement(\'button\');\n      btn.id=\'newsHelpBtn\';\n      btn.type=\'button\';\n      btn.title=\'Hướng dẫn\';\n      btn.setAttribute(\'aria-label\',\'Hướng dẫn\');\n      btn.textContent=\'?\';\n\n      btn.addEventListener(\'click\',function(e){\n        e.preventDefault();\n        e.stopPropagation();\n        var panel=body.querySelector(\'.news-help-panel\');\n        if(panel){\n          panel.remove();\n          return;\n        }\n\n        panel=document.createElement(\'div\');\n        panel.className=\'news-help-panel\';\n        panel.innerHTML=\n          \'<p><strong>Đăng ký để có bản tin mỗi ngày trong tủ sách của bạn.</strong></p>\'+\n          \'<p>Tin được cập nhật mỗi ngày lúc 7h sáng giờ Hà Nội vào file <code>0neNews.epub</code> trong thư mục chia sẻ (tủ sách) của bạn để sẵn sàng tải về máy đọc sách qua OPDS.</p>\'+\n          \'<p><strong>Chuẩn bị:</strong> thư mục Google chia sẻ của bạn cần được để chế độ public - Anyone with the link can EDIT (để Tàng Thư có thể cập nhật file tin tức).</p>\'+\n          \'<p>Tick chọn nguồn tin bạn muốn + số bài báo lấy từ mỗi nguồn + ảnh hoặc chỉ text.</p>\'+\n          \'<p>Bạn cũng có thể đóng góp thêm nguồn tin bằng cách chép đường dẫn báo/chuyên mục vào ô "thêm nguồn" và bấm kiểm tra/thêm.</p>\'+\n          \'<p>Dán địa chỉ thư mục Google vào ô "Địa chỉ nhận tin" và bấm đăng ký. Sau này muốn điều chỉnh nguồn tin/số bài, bạn quay lại đây, dán địa chỉ tủ sách và thực hiện điều chỉnh.</p>\'+\n          \'<p>Happy reading.<br>Zenkjt</p>\';\n\n        body.insertBefore(panel,body.firstChild);\n      });\n\n      if(close&&close.parentNode)close.parentNode.insertBefore(btn,close);\n      else title.appendChild(btn);\n    }\n\n    ensureHelp();\n    var observer=new MutationObserver(ensureHelp);\n    observer.observe(title,{childList:true,subtree:true,characterData:true});\n  }\n\n  if(document.readyState===\'loading\'){\n    document.addEventListener(\'DOMContentLoaded\',installNewsModalUX);\n  }else{\n    installNewsModalUX();\n  }\n})();\n</script>\n' + "\n</html>", 1)
    else:
        raise SystemExit("News UI patch anchor missing: </body>/<html>")

path.write_text(text, encoding="utf-8")
