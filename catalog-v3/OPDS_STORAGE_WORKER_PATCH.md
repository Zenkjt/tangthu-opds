# Patch `tangthu-storage-api` for the Yến 3 OPDS shelf

This patch is applied to the existing `serveOPDS(request, env, url)` function in the current Worker source. Keep all existing routes and behavior. Add one R2 binding and one variable:

- R2 binding: `CATALOG_V3` → `tangthu-catalog-v3-staging` (read-only usage in this code path)
- Variable: `CATALOG_V3_PUBLIC_URL` → `https://<actual-tangthu-catalog-v3-worker-host>`

## 1. Add Yến 3 to the OPDS root list

Immediately after validating `catalog.branches` and `catalog.download_base_url`, insert:

```js
  // Optional isolated Catalog V3 shelf. Existing shelves remain in BUCKET.
  if (env.CATALOG_V3) {
    const v3Branch = await readJSON(env.CATALOG_V3, "web/branch.json");
    if (v3Branch && v3Branch.id === "yen3" && v3Branch.status === "active") {
      const exists = catalog.branches.some(branch => branch.id === "yen3");
      if (!exists) {
        catalog.branches.push({
          id: "yen3",
          name: "Sách Yến 3",
          root_folder_id: v3Branch.root_folder_id
        });
      }
    }
  }
```

## 2. Route Yến 3 feed requests to the V3 Worker

In the existing branch route, immediately after decoding `branchId` and `leaf`, and before reading `opds/branches/${branchId}.json`, insert:

```js
  if (branchId === "yen3") {
    const v3Base = String(env.CATALOG_V3_PUBLIC_URL || "").replace(/\/+$/, "");
    if (!v3Base) {
      return new Response("Catalog V3 Worker URL is not configured", { status: 503, headers });
    }
    const target = new URL(`${v3Base}/opds/branch/yen3/${encodeURIComponent(leaf)}`);
    target.search = url.search;
    return fetch(target.toString(), { method: request.method, headers: request.headers });
  }
```

The Pages proxy already forwards `/opds/...` paths to `tangthu-storage-api`; no Pages route change is needed. The V3 Worker returns Atom XML and uses the existing Download Worker for acquisition links.

## Safety

- Do not change the existing `BUCKET` binding.
- Do not change `/v1/objects`, snapshot, shelf mutation, cleanup, or download routes.
- Do not write Yến 3 OPDS metadata into the production bucket.
- If the V3 bucket binding is absent, all existing shelves continue to work unchanged; Yến 3 simply does not appear.
