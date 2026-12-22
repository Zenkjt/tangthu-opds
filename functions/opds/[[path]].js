import { fetchOpdsRoot, proxyYen3Opds } from "../lib/opds-yen3.js";
const STORAGE_WORKER_ORIGIN = "https://tangthu-storage-api.mienluonngon.workers.dev";

export async function onRequest({ request }) {
  const incoming = new URL(request.url);
  const path = incoming.pathname.replace(/\/+$/, "") || "/";
  // Pages may resolve /opds through this catch-all rather than opds.js; cover both forms.
  if (path === "/opds" || path === "/opds/index.xml") return fetchOpdsRoot(request, "/opds/index.xml");
  if (path.startsWith("/opds/branch/yen3/")) return proxyYen3Opds(request);
  const target = new URL(STORAGE_WORKER_ORIGIN);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("authorization");
  return fetch(new Request(target.toString(), { method: request.method, headers, redirect: "manual" }));
}
