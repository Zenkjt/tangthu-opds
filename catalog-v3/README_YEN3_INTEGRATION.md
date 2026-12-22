# Yến 3 — Catalog V3 integration

## Purpose

Expose the already-built Yến 3 generation as the normal **Sách Yến 3** shelf in the existing Tàng Thư website and OPDS catalog. This path does not scan Google Drive and does not rebuild the existing shelves.

## Data layout in the dedicated R2 bucket

- `active-generation.json`
- `generations/<generation_id>/generation-manifest.json`
- `generations/<generation_id>/catalog/**`
- `generations/<generation_id>/indexes/id/**`
- `generations/<generation_id>/indexes/parent/**`
- `web/root.json`
- `web/search/0001.json` … `0098.json`

The generation and its indexes remain immutable. The active pointer is written last.

## V3 Worker

Deploy `worker.js` as a separate Worker, for example `tangthu-catalog-v3`.
Bind the dedicated bucket as `CATALOG_V3`. Do not bind the production bucket and do not add write/admin routes to this public Worker.

The Worker serves:
- `/healthz`
- `/catalog/yen3/root.json`
- `/catalog/yen3/dir/<parent_id>.json` (dynamically resolves the Parent and Catalog indexes)
- `/catalog/yen3/search/0001.json` …
- `/opds/branch/yen3/index.xml` and folder feeds

The catalog directory responses are virtual: no one-object-per-folder explosion is created in R2.

## Website integration

The workflow adds `catalog-v3/merge_yen3_catalog.py` after the normal Go generator. Set GitHub repository variable:

`TANGTHU_CATALOG_V3_WORKER_URL=https://<deployed-worker-host>`

The merge is idempotent and adds one branch record to `docs/catalog.json`. Existing branches are retained. The UI already supports absolute root/search shard URLs, so no UI rewrite is needed.

## OPDS integration still required in the existing storage Worker

The existing `tangthu-storage-api` Worker must expose Yến 3 in its root OPDS feed and route Yến 3 branch requests to the new V3 Worker. Do this only after the new bucket has been populated and the V3 Worker passes `/healthz` and feed tests.

1. Add a Worker environment variable `CATALOG_V3_PUBLIC_URL` containing the new Worker URL.
2. Add a read-only R2 binding `CATALOG_V3` pointing to the dedicated Yến 3 bucket.
3. In `serveOPDS`, after loading `opds/branches.json`, read `web/branch.json` from `env.CATALOG_V3` (or construct the shelf entry from the immutable branch metadata) and append `{id:"yen3", name:"Sách Yến 3", root_folder_id:<root>}` to the root list. Do not write this entry to the production bucket.
4. In the branch-feed route, before looking up `opds/branches/<branchId>.json`, if `branchId === "yen3"`, proxy the request to `${CATALOG_V3_PUBLIC_URL}/opds/branch/yen3/${leaf}${url.search}`. Preserve the query string and return the upstream response.

This is a small, isolated routing extension; existing shelves continue to use the current `BUCKET` and code path. Do not alter `/v1/objects`, snapshots, shelf mutation, or download handling.

## Download

OPDS acquisition links continue to use the existing Download Worker and Google Drive file IDs. No book payload is copied into R2.

## Validation

Before exposing the shelf:

- `GET <V3_WORKER>/healthz` must report generation `fe008d20216b498a8815f92303174497` and 117395 records.
- Root website JSON must return 200 and identify `branch_id=yen3`.
- Root directory feed must show root children.
- At least one nested directory must return correct contents.
- Search shard 0001 and 0098 must return 200 and `branch_id=yen3`.
- OPDS root must contain one `Sách Yến 3` entry; shelf root and a nested feed must return valid Atom XML.
- A sample EPUB/PDF acquisition URL must resolve through the existing Download Worker.

No scheduled scan or incremental pipeline is part of this integration.
