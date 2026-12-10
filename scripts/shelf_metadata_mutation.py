#!/usr/bin/env python3
"""Apply a metadata-only shelf rename/delete to the Pages catalog and R2 OPDS."""
from __future__ import annotations
import json
import os
import re
import shutil
import urllib.error
import urllib.request
from pathlib import Path


def main() -> None:
    action = os.environ.get("REQUEST_MUTATION", "").strip().lower()
    branch_id = os.environ.get("REQUEST_BRANCH_ID", "").strip()
    root_id = os.environ.get("REQUEST_ROOT_FOLDER_ID", "").strip()
    display_name = os.environ.get("REQUEST_DISPLAY_NAME", "").strip()
    base = os.environ.get("TANGTHU_R2_API_URL", "").strip().rstrip("/")
    token = os.environ.get("TANGTHU_R2_API_TOKEN", "").strip()
    if action not in {"rename", "delete"} or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", branch_id):
        raise SystemExit("Invalid mutation action or branch_id")
    if not root_id or len(root_id) > 256 or "/" in root_id:
        raise SystemExit("Invalid root_folder_id")
    if action == "rename" and (not display_name or len(display_name) > 120):
        raise SystemExit("Invalid display_name")
    if not base or not token:
        raise SystemExit("Missing TANGTHU_R2_API_URL or TANGTHU_R2_API_TOKEN")

    config_path = Path("config/branches.json")
    if not config_path.is_file():
        raise SystemExit("Current config/branches.json is missing")
    config = json.loads(config_path.read_text(encoding="utf-8"))
    config_rows = config.get("branches", [])
    configured = [row for row in config_rows if str(row.get("id", "")) == branch_id]
    if action == "rename":
        if len(configured) != 1 or str(configured[0].get("root_folder_id", "")) != root_id or str(configured[0].get("display_name", "")) != display_name:
            raise SystemExit("Mutation event is stale or does not match current config; refusing to publish")
    elif configured:
        raise SystemExit("Deleted shelf still exists in current config; refusing stale DELETE event")

    catalog_path = Path("docs/catalog.json")
    if not catalog_path.is_file():
        raise SystemExit("Restored docs/catalog.json is missing; refusing metadata mutation")
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    rows = catalog.get("branches")
    if not isinstance(rows, list):
        raise SystemExit("Catalog branches is invalid")
    matches = [row for row in rows if str(row.get("id", "")) == branch_id]
    if len(matches) != 1 or str(matches[0].get("root_folder_id", "")) != root_id:
        raise SystemExit("Catalog shelf identity guard failed; refusing mutation")

    payload = {
        "action": action,
        "expected_root_folder_id": root_id,
    }
    if action == "rename":
        payload["display_name"] = display_name
    url = f"{base}/v1/shelves/{branch_id}/mutation"
    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "TangThu-Shelf-Mutation/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            result = json.loads(response.read().decode("utf-8"))
            status = response.status
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise SystemExit(f"Worker shelf mutation failed: HTTP {error.code}: {detail}") from error
    if status not in (200, 202) or not result.get("success"):
        raise SystemExit(f"Worker shelf mutation incomplete: {result}")
    if result.get("continuation_required"):
        # The Worker intentionally limits each request. Repeat until the exact
        # shelf prefix is fully removed; each call revalidates the shelf identity.
        while result.get("continuation_required"):
            with urllib.request.urlopen(request, timeout=180) as response:
                result = json.loads(response.read().decode("utf-8"))
            if not result.get("success"):
                raise SystemExit(f"Worker shelf GC continuation failed: {result}")

    if action == "rename":
        matches[0]["name"] = display_name
        catalog["branches"].sort(key=lambda row: (not str(row.get("name", "")).startswith("VN"), str(row.get("name", "")).lower()))
    else:
        catalog["branches"] = [row for row in rows if str(row.get("id", "")) != branch_id]
        # Static directory/search shards are generated under this exact shelf ID.
        # Remove only that shelf namespace; never glob by display name.
        shutil.rmtree(Path("docs/catalog") / branch_id, ignore_errors=True)
    catalog["generated_at"] = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat().replace("+00:00", "Z")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Shelf {action} applied: {branch_id}; R2 result={result}")


if __name__ == "__main__":
    main()
