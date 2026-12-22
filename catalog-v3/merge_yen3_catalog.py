#!/usr/bin/env python3
"""Merge the isolated Yến 3 V3 descriptor into every generated website catalog."""
from __future__ import annotations
import argparse, json, os, sys, urllib.error, urllib.request
from pathlib import Path
from urllib.parse import urlparse

EXPECTED_ID = "yen3"
EXPECTED_NAME = "Sách Yến 3"
YEN2_ID = "g-7daa3b16549b"
YEN2_NAME = "Sách Yến 2"

def fetch_branch(worker_url: str) -> dict:
    url = worker_url.rstrip("/") + "/catalog/yen3/branch.json"
    req = urllib.request.Request(url, headers={
        "Accept": "application/json", "Cache-Control": "no-cache",
        "User-Agent": "Mozilla/5.0 (compatible; TangThuCatalogMerge/1.0; +https://tangthu.pages.dev)"
    })
    try:
        with urllib.request.urlopen(req, timeout=45) as response:
            raw = response.read().decode("utf-8")
            value = json.loads(raw)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:1200]
        raise RuntimeError(f"Cannot fetch {url}: HTTP {exc.code}; {detail}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Cannot fetch branch descriptor from {url}: {exc}") from exc
    if not isinstance(value, dict): raise RuntimeError("Branch descriptor must be a JSON object")
    return value

def validate_branch(branch: dict) -> None:
    required = ("id", "name", "root_folder_id", "root_shard", "search_shards", "file_count", "directory_count", "book_count", "font_count", "format_counts", "revision")
    missing = [k for k in required if k not in branch]
    if missing: raise RuntimeError("Branch descriptor missing fields: " + ", ".join(missing))
    if branch.get("id") != EXPECTED_ID or branch.get("name") != EXPECTED_NAME: raise RuntimeError("Unexpected Yến 3 identity; refusing merge")
    if branch.get("status") != "active": raise RuntimeError("Yến 3 is not active; refusing deployment")
    if not isinstance(branch["search_shards"], list) or not branch["search_shards"]: raise RuntimeError("search_shards must be non-empty")
    for value in [branch["root_shard"], *branch["search_shards"]]:
        u=urlparse(str(value))
        if u.scheme != "https" or not u.netloc: raise RuntimeError(f"Invalid shard URL: {value!r}")

def main() -> int:
    ap=argparse.ArgumentParser(); ap.add_argument("--catalog",type=Path,required=True); ap.add_argument("--worker-url",default=os.environ.get("TANGTHU_CATALOG_V3_WORKER_URL","")); a=ap.parse_args()
    if not a.worker_url.strip(): raise RuntimeError("Repository variable TANGTHU_CATALOG_V3_WORKER_URL is not set")
    branch=fetch_branch(a.worker_url.strip()); validate_branch(branch)
    if not a.catalog.is_file(): raise RuntimeError(f"Catalog not found: {a.catalog}")
    catalog=json.loads(a.catalog.read_text(encoding="utf-8")); rows=catalog.get("branches")
    if not isinstance(rows,list): raise RuntimeError("Catalog has no branches array")
    if any(not isinstance(x,dict) for x in rows): raise RuntimeError("Catalog contains a malformed branch entry")
    matches=[x for x in rows if x.get("id")==EXPECTED_ID]
    if len(matches)>1: raise RuntimeError("Duplicate yen3 entries found; refusing to guess")
    # Replace the one stable ID; preserve every legacy shelf and its relative order.
    result=[x for x in rows if x.get("id")!=EXPECTED_ID]
    yen2_positions=[i for i,x in enumerate(result) if x.get("id")==YEN2_ID or x.get("name")==YEN2_NAME or x.get("display_name")==YEN2_NAME]
    if len(yen2_positions)!=1: raise RuntimeError(f"Expected exactly one {YEN2_NAME} anchor; found {len(yen2_positions)}")
    result.insert(yen2_positions[0]+1,branch)
    catalog["branches"]=result
    tmp=a.catalog.with_suffix(a.catalog.suffix+".tmp")
    tmp.write_text(json.dumps(catalog,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    tmp.replace(a.catalog)
    print(f"Yến 3 protected and merged after Yến 2: {branch['book_count']} books; {branch['file_count']} records; revision {branch['revision']}")
    return 0
if __name__=="__main__":
    try: raise SystemExit(main())
    except (RuntimeError,OSError,json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}",file=sys.stderr); raise SystemExit(1)
