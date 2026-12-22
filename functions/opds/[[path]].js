import { fetchOpdsRoot, proxyYen3Opds } from "../lib/opds-yen3.js";

const STORAGE_WORKER_ORIGIN = "https://tangthu-storage-api.mienluonngon.workers.dev";

export async function onRequest({ request }) {
  const incoming = new URL(request.url);

  // Yến 3 is served by the isolated Catalog V3 Worker.
  if (incoming.pathname.startsWith("/opds/branch/yen3/")) {
    return proxyYen3Opds(request);
  }

  // Also expose the merged root when a client explicitly requests index.xml.
  if (incoming.pathname === "/opds/index.xml") {
    return fetchOpdsRoot(request, "/opds/index.xml");
  }

  // All existing OPDS routes continue to use the current storage Worker.
  const target = new URL(STORAGE_WORKER_ORIGIN);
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
