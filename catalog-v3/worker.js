// Tàng Thư Catalog V3 bridge — bind R2 bucket as CATALOG_V3.
// Public routes are read-only. Admin upload is intentionally not included;
// initial publication is performed with an R2-scoped S3 credential.
const BRANCH_ID = "yen3";
const BRANCH_NAME = "Sách Yến 3";
// Verified live download endpoint. Do not use the obsolete tangthu-download-worker hostname.
const DOWNLOAD_BASE = "https://tangthu-download-test.mienluonngon.workers.dev";
const CACHE_SECONDS = 300;
const PAGE_SIZE = 20;
const xml = (v) => String(v ?? "").replace(/[&<>\"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));
const jsonHeaders = {"Content-Type":"application/json; charset=utf-8","Access-Control-Allow-Origin":"*","Cache-Control":`public, max-age=${CACHE_SECONDS}`};
const atomHeaders = {"Content-Type":"application/atom+xml; charset=utf-8","Access-Control-Allow-Origin":"*","Cache-Control":`public, max-age=${CACHE_SECONDS}`};

async function getJSON(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) throw new Error(`Missing R2 object: ${key}`);
  return obj.json();
}
async function active(env) {
  const pointer = await getJSON(env.CATALOG_V3, "active-generation.json");
  if (!pointer.generation_id || !pointer.manifest) throw new Error("Invalid active generation pointer");
  const manifest = await getJSON(env.CATALOG_V3, pointer.manifest);
  if (manifest.generation_id !== pointer.generation_id) throw new Error("Generation pointer/manifest mismatch");
  return {pointer, manifest, prefix:`generations/${pointer.generation_id}/`};
}
function firstByteHex(s) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then(b => [...new Uint8Array(b).slice(0,1)].map(x=>x.toString(16).padStart(2,"0")).join(""));
}
async function indexEntries(env, state, type, key) {
  const manifestPath = type === "parent" ? state.manifest.indexes.parent : state.manifest.indexes.id;
  const manifest = await getJSON(env.CATALOG_V3, state.prefix + manifestPath);
  const bucket = await firstByteHex(key);
  const shards = manifest.shards.filter(s => s.bucket === bucket);
  const found = [];
  for (const shard of shards) {
    const data = await getJSON(env.CATALOG_V3, state.prefix + `indexes/${type}/${shard.file}`);
    for (const entry of data.entries) {
      if ((type === "parent" ? entry.parent_id : entry.id) === key) found.push(entry);
    }
  }
  return found;
}
async function childrenFor(env, state, parentId) {
  const parentEntries = await indexEntries(env, state, "parent", parentId);
  if (!parentEntries.length) return [];
  const refs = parentEntries.sort((a,b)=>(a.chunk_index||0)-(b.chunk_index||0)).flatMap(e => e.children || []);
  const grouped = new Map();
  for (const ref of refs) {
    if (!grouped.has(ref.catalog_shard)) grouped.set(ref.catalog_shard, []);
    grouped.get(ref.catalog_shard).push(ref);
  }
  const rows = [];
  for (const [file, group] of grouped) {
    const data = await getJSON(env.CATALOG_V3, state.prefix + `catalog/${file}`);
    for (const ref of group) {
      const item = data.items[ref.item_index];
      if (!item || item.id !== ref.id) throw new Error(`Catalog reference mismatch: ${ref.id}`);
      rows.push({id:item.id,parent_id:item.parent_id,name:item.name,mime:item.mime,size:item.size||0,modified:item.modified||"",checksum:item.checksum||"",folder:!!item.folder});
    }
  }
  rows.sort((a,b) => a.folder !== b.folder ? (a.folder ? -1 : 1) : a.name.localeCompare(b.name,"vi",{sensitivity:"base"}));
  return rows;
}
function feedStart(title, id, updated) {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog"><id>${xml(id)}</id><title>${xml(title)}</title><updated>${xml(updated || new Date().toISOString())}</updated>`;
}
function mimeFor(item) {
  if (item.mime) return item.mime;
  const ext = String(item.name||"").split(".").pop().toLowerCase();
  return ({epub:"application/epub+zip",pdf:"application/pdf",mobi:"application/x-mobipocket-ebook",azw3:"application/vnd.amazon.ebook",txt:"text/plain",zip:"application/zip",rar:"application/vnd.rar",cbz:"application/vnd.comicbook+zip"})[ext] || "application/octet-stream";
}
function renderFeed(title, id, updated, parentId, rows, url, page) {
  const folders = rows.filter(x=>x.folder);
  const files = rows.filter(x=>!x.folder);
  // Match the storage Worker: folders and books share one 20-item page window.
  const all = [...folders, ...files];
  const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), totalPages);
  const start = (current - 1) * PAGE_SIZE;
  const slice = all.slice(start, start + PAGE_SIZE);
  let out=feedStart(title,id,updated);
  out += `<link rel="self" href="${xml(url)}?page=${current}" type="application/atom+xml;profile=opds-catalog"/>`;
  if (parentId !== "") out += `<link rel="start" href="/opds/branch/${BRANCH_ID}/index.xml" type="application/atom+xml;profile=opds-catalog"/>`;
  if (current > 1) out += `<link rel="previous" href="${xml(url)}?page=${current-1}" type="application/atom+xml;profile=opds-catalog"/>`;
  if (current < totalPages) out += `<link rel="next" href="${xml(url)}?page=${current+1}" type="application/atom+xml;profile=opds-catalog"/>`;
  for (const item of slice) {
    const href = item.folder ? `/opds/branch/${BRANCH_ID}/${encodeURIComponent(item.id)}.xml` : `${DOWNLOAD_BASE}/download/${encodeURIComponent(item.id)}`;
    if (item.folder) out += `<entry><title>${xml(item.name)}</title><id>urn:tangthu:folder:${xml(item.id)}</id><updated>${xml(item.modified||updated)}</updated><content type="text">Folder</content><link rel="subsection" href="${xml(href)}" type="application/atom+xml;profile=opds-catalog"/></entry>`;
    else out += `<entry><title>${xml(item.name)}</title><id>urn:tangthu:file:${xml(item.id)}</id><updated>${xml(item.modified||updated)}</updated><content type="text">${Number(item.size||0)} bytes</content><link rel="http://opds-spec.org/acquisition" href="${xml(href)}" length="${Number(item.size||0)}" type="${xml(mimeFor(item))}"/></entry>`;
  }
  return out+"</feed>";
}
async function handle(request, env) {
  const url = new URL(request.url), path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET,HEAD,OPTIONS","Access-Control-Allow-Headers":"*"}});
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed",{status:405});
  const state = await active(env);
  if (path === "/healthz") return Response.json({ok:true,branch_id:BRANCH_ID,generation_id:state.pointer.generation_id,records:state.manifest.record_count});
  if (path === `/catalog/${BRANCH_ID}/branch.json`) {
    const branch = await getJSON(env.CATALOG_V3, "web/branch.json");
    if (branch.id !== BRANCH_ID || branch.status !== "active") {
      return new Response("Yến 3 branch is not active", {status:404, headers:jsonHeaders});
    }
    return Response.json(branch, {headers:jsonHeaders});
  }
  if (path === `/catalog/${BRANCH_ID}/root.json`) {
    const root = await getJSON(env.CATALOG_V3, "web/root.json");
    const base = url.origin;
    root.root_shards = [`${base}/catalog/${BRANCH_ID}/dir/${encodeURIComponent(root.root_folder_id)}.json`];
    root.directories = (root.directories || []).map(d => ({...d,shards:[`${base}/catalog/${BRANCH_ID}/dir/${encodeURIComponent(d.id)}.json`]}));
    return Response.json(root,{headers:jsonHeaders});
  }
  const dirMatch = path.match(new RegExp(`^/catalog/${BRANCH_ID}/dir/([^/]+)\\.json$`));
  if (dirMatch) {
    const parentId = decodeURIComponent(dirMatch[1]);
    const rows = await childrenFor(env,state,parentId);
    return Response.json({version:2,branch_id:BRANCH_ID,folder_id:parentId,page:1,items:rows},{headers:jsonHeaders});
  }
  const searchMatch = path.match(new RegExp(`^/catalog/${BRANCH_ID}/search/([0-9]{4})\\.json$`));
  if (searchMatch) {
    const obj = await env.CATALOG_V3.get(`web/search/${searchMatch[1]}.json`);
    if (!obj) return new Response("Search shard not found",{status:404});
    const h = new Headers(jsonHeaders); obj.writeHttpMetadata(h); h.set("Cache-Control",`public, max-age=${CACHE_SECONDS}`);
    return new Response(request.method === "HEAD" ? null : obj.body,{headers:h});
  }
  const opds = path.match(/^\/opds\/branch\/yen3\/([^/]+)$/);
  if (opds) {
    const leaf = decodeURIComponent(opds[1]);
    const parentId = leaf === "index.xml" ? state.manifest.root_id : leaf.endsWith(".xml") ? leaf.slice(0,-4) : "";
    if (!parentId) return new Response("Invalid feed path",{status:400,headers:atomHeaders});
    const rows = await childrenFor(env,state,parentId);
    const pageRaw=Number(url.searchParams.get("page")||1), page=Number.isInteger(pageRaw)&&pageRaw>0?pageRaw:1;
    const title = leaf === "index.xml" ? BRANCH_NAME : `${BRANCH_NAME} / ${parentId}`;
    const feedPath=`/opds/branch/yen3/${encodeURIComponent(leaf)}`;
    return new Response(renderFeed(title,`urn:tangthu:shelf:yen3:folder:${parentId}`,new Date().toISOString(),parentId,rows,feedPath,page),{headers:atomHeaders});
  }
  return new Response("Not found",{status:404});
}
export default { async fetch(request,env) { try { return await handle(request,env); } catch(e) { return Response.json({error:String(e?.message||e)},{status:500,headers:{"Access-Control-Allow-Origin":"*"}}); } } };
