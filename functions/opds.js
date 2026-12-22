import { fetchOpdsRoot } from "./lib/opds-yen3.js";

export async function onRequest({ request }) {
  return fetchOpdsRoot(request, "/opds/index.xml");
}
