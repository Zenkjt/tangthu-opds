const STORAGE_WORKER_ORIGIN = "https://tangthu-storage-api.mienluonngon.workers.dev";
const CATALOG_V3_WORKER_ORIGIN = "https://tangthu-catalog-v3.mienluonngon.workers.dev";
const YEN3_ID = "urn:tangthu:shelf:yen3:folder:1k8L2FsxhRmnRBMVv_v_qbF-Px35dPwOD";

function yen3Entry() {
  return `<entry><title>Sách Yến 3</title><id>${YEN3_ID}</id><content type="text">Catalog V3 · 57.860 sách</content><link rel="subsection" href="/opds/branch/yen3/index.xml" type="application/atom+xml;profile=opds-catalog"/></entry>`;
}

function mergeRoot(xml) {
  if (xml.includes(YEN3_ID)) return xml;
  const entry = yen3Entry();
  // Place immediately after the Yến 2 entry, regardless of its position in the legacy feed.
  const entries = [...xml.matchAll(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/g)];
  const y2 = entries.find(m => /<title>Sách Yến 2<\/title>/.test(m[0]));
  if (y2) {
    const at = y2.index + y2[0].length;
    return xml.slice(0, at) + entry + xml.slice(at);
  }
  const close = xml.lastIndexOf("</feed>");
  if (close < 0) throw new Error("Upstream OPDS root is not a valid Atom feed");
  return xml.slice(0, close) + entry + xml.slice(close);
}

function upstreamRequest(request, origin, path) {
  const incoming = new URL(request.url);
  const target = new URL(origin);
  target.pathname = path;
  target.search = incoming.search;
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("authorization");
  return fetch(new Request(target.toString(), { method: request.method, headers, redirect: "manual" }));
}

export async function fetchOpdsRoot(request, upstreamPath = "/opds/index.xml") {
  const upstream = await upstreamRequest(request, STORAGE_WORKER_ORIGIN, upstreamPath);
  if (!upstream.ok || request.method === "HEAD") return upstream;
  const contentType = upstream.headers.get("content-type") || "";
  if (!/xml|atom/i.test(contentType)) return upstream;
  const original = await upstream.text();
  // The storage Worker now includes Yến 3 in its globally paginated root feed.
  // Keep the legacy fallback only on page 1; never inject Yến 3 on every page.
  const incoming = new URL(request.url);
  const pageRaw = Number(incoming.searchParams.get("page") || "1");
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const merged = page === 1 ? mergeRoot(original) : original;
  const headers = new Headers(upstream.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("content-type", "application/atom+xml; charset=utf-8");
  headers.set("cache-control", "public, max-age=60, s-maxage=60");
  return new Response(merged, { status: upstream.status, statusText: upstream.statusText, headers });
}

export async function proxyYen3Opds(request) {
  const incoming = new URL(request.url);
  return upstreamRequest(request, CATALOG_V3_WORKER_ORIGIN, incoming.pathname);
}
