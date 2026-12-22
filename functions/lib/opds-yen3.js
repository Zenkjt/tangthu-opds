const STORAGE_WORKER_ORIGIN = "https://tangthu-storage-api.mienluonngon.workers.dev";
const CATALOG_V3_WORKER_ORIGIN = "https://tangthu-catalog-v3.mienluonngon.workers.dev";

function addYen3Entry(xmlText) {
  if (xmlText.includes("urn:tangthu:shelf:yen3:folder:")) return xmlText;

  const closeTag = "</feed>";
  const index = xmlText.lastIndexOf(closeTag);
  if (index < 0) return xmlText;

  const updated = new Date().toISOString();
  const entry =
    `<entry>` +
      `<title>Sách Yến 3</title>` +
      `<id>urn:tangthu:shelf:yen3:folder:1k8L2FsxhRmnRBMVv_v_qbF-Px35dPwOD</id>` +
      `<updated>${updated}</updated>` +
      `<content type="text">Catalog V3 · 97.518 tệp</content>` +
      `<link rel="subsection" href="/opds/branch/yen3/index.xml" type="application/atom+xml;profile=opds-catalog"/>` +
    `</entry>`;

  return xmlText.slice(0, index) + entry + xmlText.slice(index);
}

export async function fetchOpdsRoot(request, upstreamPath = "/opds/index.xml") {
  const incoming = new URL(request.url);
  const target = new URL(STORAGE_WORKER_ORIGIN);
  target.pathname = upstreamPath;
  target.search = incoming.search;

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("authorization");

  const upstream = await fetch(new Request(target.toString(), {
    method: request.method,
    headers,
    redirect: "manual"
  }));

  if (!upstream.ok || request.method === "HEAD") return upstream;

  const contentType = upstream.headers.get("content-type") || "";
  if (!contentType.includes("xml") && !contentType.includes("atom")) return upstream;

  const original = await upstream.text();
  const merged = addYen3Entry(original);
  const responseHeaders = new Headers(upstream.headers);
  if (merged !== original) {
    responseHeaders.delete("content-length");
    responseHeaders.delete("content-encoding");
  }
  responseHeaders.set("content-type", contentType || "application/atom+xml; charset=utf-8");
  return new Response(merged, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders
  });
}

export async function proxyYen3Opds(request) {
  const incoming = new URL(request.url);
  const target = new URL(CATALOG_V3_WORKER_ORIGIN);
  target.pathname = incoming.pathname;
  target.search = incoming.search;

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("authorization");

  return fetch(new Request(target.toString(), {
    method: request.method,
    headers,
    redirect: "manual"
  }));
}
