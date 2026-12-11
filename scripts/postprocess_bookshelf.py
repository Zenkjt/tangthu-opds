#!/usr/bin/env python3
from pathlib import Path
import json
import secrets
import re
import sys

# Partial builds restore an already-processed index.html from site-state.
# In this mode, update only the embedded bookshelf icon assignment.
if "--icons-only" in sys.argv:
    index = Path("docs/index.html")
    html = index.read_text(encoding="utf-8")
    icon_files = [
        "book-blue.png", "book-brown.png", "book-green.png", "book-purple.png",
        "book-red.png", "book-teal.png", "book-black.png", "book-gold.png",
        "book-orange.png", "book-pink.png",
    ]

    count = 0
    for path in (Path("docs/catalog.json"), Path("config/branches.json")):
        if path.exists():
            try:
                count = len(json.loads(path.read_text(encoding="utf-8")).get("branches", []))
            except (OSError, ValueError, TypeError):
                count = 0
            if count:
                break

    count = max(count, len(icon_files))
    rng = secrets.SystemRandom()
    assignment = []
    while len(assignment) < count:
        batch = icon_files[:]
        rng.shuffle(batch)
        if assignment and batch[0] == assignment[-1]:
            swap = next(i for i, name in enumerate(batch[1:], 1) if name != assignment[-1])
            batch[0], batch[swap] = batch[swap], batch[0]
        assignment.extend(batch)

    replacement = "var iconNames=" + json.dumps(assignment[:count], ensure_ascii=False) + ";"
    html, replacements = re.subn(
        r"var iconNames\s*=\s*\[[^\]]*\];",
        lambda _match: replacement,
        html,
        count=1,
    )
    if replacements != 1:
        raise SystemExit(
            "Expected exactly one existing bookshelf iconNames array in docs/index.html; "
            f"found {replacements}. No file changed."
        )
    index.write_text(html, encoding="utf-8")
    print(f"Refreshed random bookshelf icons for {count} shelves.")
    raise SystemExit(0)

INDEX = Path("docs/index.html")
text = INDEX.read_text(encoding="utf-8")


# Deduplicate in-flight shard requests and cap network concurrency.
old_fetch = "  function fetchJSON(path,revision){var url=path+(path.indexOf('?')>=0?'&':'?')+'v='+encodeURIComponent(revision||'');return fetch(url,{cache:'force-cache'}).then(function(r){if(!r.ok)throw new Error(path+' HTTP '+r.status);return r.json()})}"
new_fetch = """  var fetchQueue=[],fetchActive=0,fetchInflight=Object.create(null),fetchLimit=6;
  function pumpFetchQueue(){while(fetchActive<fetchLimit&&fetchQueue.length){(function(job){fetchActive++;fetch(job.url,{cache:'force-cache'}).then(function(r){if(!r.ok)throw new Error(job.path+' HTTP '+r.status);return r.json()}).then(job.resolve,job.reject).then(function(){fetchActive--;delete fetchInflight[job.url];pumpFetchQueue()})})(fetchQueue.shift())}}
  function fetchJSON(path,revision){var url=path+(path.indexOf('?')>=0?'&':'?')+'v='+encodeURIComponent(revision||'');if(fetchInflight[url])return fetchInflight[url];var promise=new Promise(function(resolve,reject){fetchQueue.push({url:url,path:path,resolve:resolve,reject:reject});pumpFetchQueue()});fetchInflight[url]=promise;promise.catch(function(){if(fetchInflight[url]===promise)delete fetchInflight[url]});return promise}"""
if text.count(old_fetch)!=1: raise SystemExit('Bookshelf patch anchor missing or ambiguous: fetchJSON')
text=text.replace(old_fetch,new_fetch,1)

old_directory = "  function loadDirectory(b,parent){return loadRootShard(b).then(function(c){if(c.dirs[parent])return c.dirs[parent];var paths=parent===b.root_folder_id?c.rootShards:(directoryMeta(b,parent)||{}).shards;if(!paths)throw new Error('Không tìm thấy shard thư mục '+parent);if(!paths.length){c.dirs[parent]=[];return c.dirs[parent]}return Promise.all(paths.map(function(path){return fetchJSON(path,b.revision)})).then(function(pages){var items=[];pages.forEach(function(data){if(data.branch_id!==b.id||data.folder_id!==parent)throw new Error('Directory shard không khớp');items=items.concat(data.items||[])});c.dirs[parent]=items;return items})})}"
new_directory = """  function loadDirectory(b,parent){var c=cacheFor(b);if(c.dirs[parent])return Promise.resolve(c.dirs[parent]);if(!c.dirPromises)c.dirPromises=Object.create(null);if(c.dirPromises[parent])return c.dirPromises[parent];var task=loadRootShard(b).then(function(){if(c.dirs[parent])return c.dirs[parent];var paths=parent===b.root_folder_id?c.rootShards:(directoryMeta(b,parent)||{}).shards;if(!paths)throw new Error('Không tìm thấy shard thư mục '+parent);if(!paths.length){c.dirs[parent]=[];return c.dirs[parent]}return Promise.all(paths.map(function(path){return fetchJSON(path,b.revision)})).then(function(pages){var items=[];pages.forEach(function(data){if(data.branch_id!==b.id||data.folder_id!==parent)throw new Error('Directory shard không khớp');items=items.concat(data.items||[])});c.dirs[parent]=items;return items})});c.dirPromises[parent]=task;task.catch(function(){if(c.dirPromises[parent]===task)delete c.dirPromises[parent]});return task}"""
if text.count(old_directory)!=1: raise SystemExit('Bookshelf patch anchor missing or ambiguous: loadDirectory')
text=text.replace(old_directory,new_directory,1)

# Search now uses the prebuilt per-shelf index; no loadAllFiles patch is needed.

css_marker = "/* TANGTHU_BOOKSHELF_V10 */"
css = r'''
.searchbar #searchClear{position:fixed;right:18px;bottom:24px;z-index:1000;display:none;min-width:0;height:42px;padding:0 16px;border:1px solid #444;border-radius:22px;background:#333;color:#fff;font-weight:bold;box-shadow:0 2px 8px rgba(0,0,0,.35);cursor:pointer}
.searchbar #searchClear:hover{background:#111}
@media(max-width:600px){.searchbar #searchClear{right:14px;bottom:16px;height:40px;padding:0 14px}}
/* TANGTHU_BOOKSHELF_V10 */
.shelf-view{padding:12px;background:#fff;min-height:100%;overflow:hidden}
.shelf-row{position:relative;margin:0 0 18px;padding:10px 12px 30px;min-height:196px;background:#c0c0c0;overflow:hidden}
.shelf-row::after{display:none}
.shelf-row:last-child{margin-bottom:0}
.shelf-line{position:absolute;height:12px;background:linear-gradient(to bottom,#a66a1f 0,#d08a28 38%,#8a5416 62%,#5f3a0d 100%);border:2px solid #5b370c;box-sizing:border-box;box-shadow:0 2px 0 #2b1a07,0 -1px 0 #e2a34b;pointer-events:none}
.shelf-books{display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-end;gap:18px 18px;min-height:166px;width:100%}
.shelf-book{position:relative;width:220px;min-width:220px;display:grid;grid-template-columns:112px 1fr;grid-template-rows:132px auto;column-gap:10px;align-items:end;justify-content:center;padding:0;cursor:pointer;border:1px dotted transparent;background:transparent;color:#111}
.shelf-book:hover{background:#f5f5f5;border-color:#777}
.shelf-book:focus{outline:1px dotted #000;outline-offset:-1px}
.shelf-book-cover{position:relative;width:108px;height:132px;grid-column:1;grid-row:1;display:flex;align-items:center;justify-content:center}
.shelf-book img{width:108px;height:132px;object-fit:contain;display:block;image-rendering:auto}
.shelf-book-name{position:absolute;left:16px;right:16px;top:79px;margin:0;padding:0 3px;text-align:left;font-weight:bold;font-size:12px;line-height:1.12;color:#fff;background:transparent;border:0;box-shadow:none;text-shadow:-1px -1px 0 #000,1px -1px 0 #000,-1px 1px 0 #000,1px 1px 0 #000;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;min-height:0;z-index:2;box-sizing:border-box}
.shelf-book-stats{grid-column:2;grid-row:1;align-self:center;width:100%;margin:0;padding:4px 0;text-align:left;font-size:11px;line-height:1.35;color:#333;white-space:normal;overflow:visible}
.shelf-book-stats span{display:block}
.shelf-book::after{content:"";grid-column:1 / -1;grid-row:2;height:6px}
.main.shelf-only{grid-template-columns:1fr}
.main.shelf-only #shelfPanel{display:none}
@media(max-width:1050px){.shelf-books{gap:18px 12px}.shelf-book{width:200px;min-width:200px;grid-template-columns:100px 1fr;column-gap:8px}.shelf-book-cover,.shelf-book img{width:100px;height:124px}.shelf-book-name{left:14px;right:14px;top:74px;font-size:11px;padding:0 3px}.shelf-book-stats{font-size:10px}}
@media(max-width:760px){.shelf-view{padding:8px}.shelf-row{padding-left:7px;padding-right:7px}.shelf-books{gap:16px 10px}.shelf-book{width:180px;min-width:180px;grid-template-columns:88px 1fr;column-gap:6px}.shelf-book-cover,.shelf-book img{width:82px;height:108px}.shelf-book-name{left:11px;right:11px;top:63px;font-size:10px;padding:0 3px}.shelf-book-stats{font-size:10px}}
@media(max-width:500px){.shelf-books{gap:12px 8px}.shelf-book{width:165px;min-width:165px;grid-template-columns:78px 1fr}.shelf-book-cover,.shelf-book img{width:78px;height:102px}.shelf-book-name{left:10px;right:10px;top:58px;font-size:9px;padding:0 2px}}
.shelf-book-stats{font-size:8px;font-weight:800}
'''

for marker in ("/* TANGTHU_BOOKSHELF_V10 */", "/* TANGTHU_BOOKSHELF_V9 */"):
    if marker in text:
        pos = text.find(marker)
        end = text.find("\n</style>", pos)
        if end < 0:
            raise SystemExit("Bookshelf patch anchor missing: </style>")
        text = text[:pos] + text[end + 1:]

pos = text.rfind("</style>")
if pos < 0:
    raise SystemExit("Bookshelf patch anchor missing: </style>")
text = text[:pos] + css + "\n" + text[pos:]

start = text.find("  function renderShelfStats(){")
if start < 0:
    raise SystemExit("Bookshelf patch anchor missing: renderShelfStats")
end = text.find("  function renderContent(){", start)
if end < 0:
    raise SystemExit("Bookshelf patch anchor missing: renderContent")

# Generate a balanced random icon sequence at build time.
ICON_FILES = [
    'book-blue.png', 'book-brown.png', 'book-green.png', 'book-purple.png',
    'book-red.png', 'book-teal.png', 'book-black.png', 'book-gold.png',
    'book-orange.png', 'book-pink.png',
]

def build_icon_assignment():
    count = 0
    for path in (Path('docs/catalog.json'), Path('config/branches.json')):
        if path.exists():
            try:
                count = len(json.loads(path.read_text(encoding='utf-8')).get('branches', []))
            except (OSError, ValueError, TypeError):
                count = 0
            if count:
                break
    count = max(count, len(ICON_FILES))
    rng = secrets.SystemRandom()
    result = []
    while len(result) < count:
        batch = ICON_FILES[:]
        rng.shuffle(batch)
        if result and batch[0] == result[-1]:
            swap = next(i for i, name in enumerate(batch[1:], 1) if name != result[-1])
            batch[0], batch[swap] = batch[swap], batch[0]
        result.extend(batch)
    return result[:count]

ICON_ASSIGNMENT_JS = json.dumps(build_icon_assignment(), ensure_ascii=False)

renderer = r'''  var shelfResizeObserver=null;
  function renderShelfStats(){
    var body=$('contentBody');
    body.innerHTML='';
    $('pathBar').textContent='Tất cả tủ sách';
    var bs=branches();
    $('itemCount').textContent=bs.length+' tủ';
    if(!bs.length){body.innerHTML='<div class="empty">Chưa có tủ sách.</div>';return}

    renderShelfStatsLoaded(bs,body);
    return;
  }

  function renderShelfStatsLoaded(bs,body){
    if(shelfResizeObserver){shelfResizeObserver.disconnect();shelfResizeObserver=null;}
    var main=document.querySelector('.main');
    if(main)main.classList.add('shelf-only');

    var view=document.createElement('div');
    view.className='shelf-view';
    var iconNames=__ICON_ASSIGNMENT__;

    function statsLines(shelf){
      var counts=shelf.format_counts||{};
      var bookCount=Number(shelf.book_count)||0;
      var fontCount=Number(shelf.font_count)||0;
      var bookFormats=['EPUB','MOBI','AZW3','CBZ','LIT','CHM','PRC','PDF','ZIP','RAR','DOC','DOCX','TXT','MD'];
      var lines=[];
      if(bookCount>0)lines.push(bookCount+' sách');
      bookFormats.forEach(function(format){var count=Number(counts[format])||0;if(count>0)lines.push(format+' '+count);});
      if(fontCount>0)lines.push(fontCount+' font');
      return lines;
    }
    function stats(shelf){return statsLines(shelf).join(' · ');}
    function openShelf(shelf){
      state.view='list';
      state.branch=shelf.id;
      state.parent=shelf.root_folder_id;
      state.selected=null;
      state.search='';$('searchInput').value='';
      $('searchClear').style.display='none';
      history.replaceState(navState(),'');
      $('viewsBtn').querySelector('.lbl').textContent='Views';
      var main=document.querySelector('.main');
      if(main)main.classList.remove('shelf-only');
      renderBranches();
      renderContent();
    }

    var row=document.createElement('div');
    row.className='shelf-row';
    var books=document.createElement('div');
    books.className='shelf-books';

    bs.forEach(function(shelf,index){
        var item=document.createElement('button');
        item.type='button';
        item.className='shelf-book';
        item.title=shelf.display_name||shelf.name||'';
        item.setAttribute('aria-label',(shelf.display_name||shelf.name||'')+' — '+stats(shelf));

        var cover=document.createElement('div');
        cover.className='shelf-book-cover';

        var img=document.createElement('img');
        img.src='assets/bookshelf/'+iconNames[index%iconNames.length];
        img.alt='';
        img.draggable=false;

        var name=document.createElement('div');
        name.className='shelf-book-name';
        name.textContent=shelf.display_name||shelf.name||'';

        cover.appendChild(img);
        cover.appendChild(name);

        var meta=document.createElement('div');
        meta.className='shelf-book-stats';
        statsLines(shelf).forEach(function(line){var lineEl=document.createElement('span');lineEl.textContent=line;meta.appendChild(lineEl)});

        item.appendChild(cover);
        item.appendChild(meta);
        item.onclick=(function(sh){return function(){openShelf(sh);};})(shelf);
        books.appendChild(item);
    });

    row.appendChild(books);
    view.appendChild(row);
    body.appendChild(view);

    function resizeShelves(){
      row.querySelectorAll('.shelf-line').forEach(function(el){el.remove();});
      var items=Array.prototype.slice.call(books.querySelectorAll('.shelf-book'));
      if(!items.length)return;
      var groups=[];
      items.forEach(function(item){
        var top=item.offsetTop;
        var group=groups.length?groups[groups.length-1]:null;
        if(!group || Math.abs(group.top-top)>2){group={top:top,items:[]};groups.push(group);}
        group.items.push(item);
      });
      var rowRect=row.getBoundingClientRect();
      groups.forEach(function(group){
        var first=group.items[0].getBoundingClientRect();
        var last=group.items[group.items.length-1].getBoundingClientRect();
        var left=Math.max(0,first.left-rowRect.left-12);
        var right=Math.max(left,last.right-rowRect.left-12);
        var line=document.createElement('div');
        line.className='shelf-line';
        line.style.left=left+'px';
        line.style.width=(right-left)+'px';
        line.style.top=(group.top+group.items[0].offsetHeight+8)+'px';
        row.appendChild(line);
      });
    }
    resizeShelves();
    if(window.ResizeObserver){
      shelfResizeObserver=new ResizeObserver(function(){resizeShelves();});
      shelfResizeObserver.observe(books);
    }
  }


'''
renderer = renderer.replace('__ICON_ASSIGNMENT__', ICON_ASSIGNMENT_JS)
text = text[:start] + renderer + text[end:]


# Keep the floating exit control synchronized with browser-history restoration.
old_restore_search = "    $('searchInput').value=state.search;"
new_restore_search = old_restore_search + "\n    $('searchClear').style.display=state.search?'block':'none';"
if text.count(old_restore_search) != 1:
    raise SystemExit("Floating search exit patch anchor missing or ambiguous: restore state")
text = text.replace(old_restore_search, new_restore_search, 1)

# Exact wildcard-extension queries bypass fuzzy matching and compare only the suffix.
old_extension_query = "    var q=state.search.trim();"
new_extension_query = "    var q=state.search.trim();\n    var extensionMatch=/^\\*\\.([a-z0-9]+)$/i.exec(q);\n    var requestedExtension=extensionMatch?extensionMatch[1].toUpperCase():'';"
if text.count(old_extension_query) != 1:
    raise SystemExit("Search extension patch anchor missing or ambiguous: query")
text = text.replace(old_extension_query, new_extension_query, 1)

old_match = "var target=[f.name,f.mime,shelf.name,f.path].join(' ');if(fuzzyMatch(q,target))rows.push({file:f,shelf:shelf})"
new_match = "var target=[f.name,f.mime,shelf.name,f.path].join(' ');if(extensionMatch?ext(f.name)===requestedExtension:fuzzyMatch(q,target))rows.push({file:f,shelf:shelf})"
if text.count(old_match) != 1:
    raise SystemExit("Search extension patch anchor missing or ambiguous: match predicate")
text = text.replace(old_match, new_match, 1)


old_state = "var state={catalog:null,branch:null,parent:null,view:'list',selected:null,search:'',fileCache:{},renderToken:0};"
new_state = "var state={catalog:null,branch:null,parent:null,view:'shelves',selected:null,search:'',fileCache:{},renderToken:0};"
if old_state not in text:
    raise SystemExit("Bookshelf patch anchor missing: state initializer")
text = text.replace(old_state, new_state, 1)

old_render = "  function renderContent(){if(state.view==='shelves'){renderShelfStats();return;}"
new_render = "  function renderContent(){if(state.view==='shelves'){renderShelfStats();return;}if(shelfResizeObserver){shelfResizeObserver.disconnect();shelfResizeObserver=null;}var main=document.querySelector('.main');if(main)main.classList.remove('shelf-only');"
if old_render not in text:
    raise SystemExit("Bookshelf patch anchor missing: renderContent wrapper")
text = text.replace(old_render, new_render, 1)

old_branch_variants = [
    "main.onclick=function(){\n        state.branch=b.id;\n        state.parent=b.root_folder_id;\n        state.selected=null;\n        renderBranches();\n        renderContent();\n      };",
    "main.onclick=function(){\n        state.branch=b.id;state.parent=b.root_folder_id;state.selected=null;\n        renderBranches();renderContent();\n      };",
]
new_branch = "main.onclick=function(){\n        state.view='list';\n        $('viewsBtn').querySelector('.lbl').textContent='Views';\n        state.branch=b.id;\n        state.parent=b.root_folder_id;\n        state.search='';$('searchInput').value='';\n        $('searchClear').style.display='none';\n        state.selected=null;\n        history.replaceState(navState(),'');\n        renderBranches();\n        renderContent();\n      };"
matched_branch = next((anchor for anchor in old_branch_variants if text.count(anchor) == 1), None)
if matched_branch is None:
    raise SystemExit("Bookshelf patch anchor missing or ambiguous: sidebar branch click")
text = text.replace(matched_branch, new_branch, 1)

# Keep search exit reachable without scrolling back to the top of long results.
search_button_anchor = '<button id="searchDo">Tìm</button>'
search_button_replacement = search_button_anchor + '<button id="searchClear" type="button" title="Thoát tìm kiếm">Thoát</button>'
if text.count(search_button_anchor) != 1:
    raise SystemExit("Search exit button anchor missing or ambiguous")
text = text.replace(search_button_anchor, search_button_replacement, 1)


old_search = "  function runSearch(){state.search=$('searchInput').value;state.searchScope=$('searchScope').value||'all';state.selected=null;pushNavState();renderContent()}"
new_search = "  function runSearch(){state.view='list';$('viewsBtn').querySelector('.lbl').textContent='Views';state.search=$('searchInput').value;$('searchClear').style.display=state.search?'block':'none';state.searchScope=$('searchScope').value||'all';state.selected=null;pushNavState();renderContent()}"
if old_search not in text:
    raise SystemExit("Bookshelf patch anchor missing: runSearch")
text = text.replace(old_search, new_search, 1)

exit_search_js = """  function exitSearch(){
    var scope=state.searchScope||'all';
    state.search='';$('searchInput').value='';
    $('searchClear').style.display='none';
    state.selected=null;
    if(scope==='all'){
      state.view='shelves';
      $('viewsBtn').querySelector('.lbl').textContent='List';
    }else{
      state.view='list';
      $('viewsBtn').querySelector('.lbl').textContent='Views';
    }
    pushNavState();
    renderContent();
  }
  $('searchClear').addEventListener('click',exitSearch);
"""
if text.count(new_search) != 1:
    raise SystemExit("Search exit handler anchor missing or ambiguous")
# IMPORTANT: registration post-processing replaces showShelf() up to runSearch().
# Put the exit handler AFTER runSearch so that later post-processors cannot erase it.
text = text.replace(new_search, new_search + "\n" + exit_search_js, 1)


old_views = "$('viewsBtn').onclick=function(){state.view=state.view==='list'?'compact':'list';$('viewsBtn').querySelector('.lbl').textContent=state.view==='list'?'Views':'List'};"
new_views = "$('viewsBtn').onclick=function(){state.view=state.view==='shelves'?'list':'shelves';$('viewsBtn').querySelector('.lbl').textContent=state.view==='shelves'?'List':'Views';var main=document.querySelector('.main');if(main)main.classList.toggle('shelf-only',state.view==='shelves');renderContent()};"
if old_views not in text:
    raise SystemExit("Bookshelf patch anchor missing: Views button")
text = text.replace(old_views, new_views, 1)

# Add a global count to the bottom status bar. Keep the exact same file
# extensions used by renderShelfStats(): 14 book formats plus 3 font formats.
old_status = "$('statusLeft').textContent='Sẵn sàng. '+bs.length+' tủ sách.'"
new_status = """var totalItems=bs.reduce(function(total,shelf){return total+(Number(shelf.book_count)||0)},0);
    var totalFonts=bs.reduce(function(total,shelf){return total+(Number(shelf.font_count)||0)},0);
    $('statusLeft').textContent='Sẵn sàng. '+bs.length+' tủ sách · '+totalItems.toLocaleString('vi-VN')+' sách · '+totalFonts.toLocaleString('vi-VN')+' font.';"""
if text.count(old_status) != 1:
    raise SystemExit("Global inventory count patch anchor missing or ambiguous: statusLeft")
text = text.replace(old_status, new_status, 1)

INDEX.write_text(text, encoding="utf-8")
