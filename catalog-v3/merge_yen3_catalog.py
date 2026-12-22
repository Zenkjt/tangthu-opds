#!/usr/bin/env python3
"""Merge the isolated Yến 3 Catalog V3 descriptor into the generated website catalog."""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

EXPECTED_ID = "yen3"
EXPECTED_NAME = "Sách Yến 3"


def fetch_branch(worker_url: str) -> dict:
    base = worker_url.rstrip("/")
    url = base + "/catalog/yen3/branch.json"
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Cache-Control": "no-cache",
            # Cloudflare security layers may reject urllib's default Python UA.
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/131.0.0.0 Safari/537.36"
            ),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            value = json.load(response)
    except urllib.error.HTTPError as exc:
        # Preserve Cloudflare's diagnostic body (Ray ID / block reason).
        detail = exc.read(2000).decode("utf-8", errors="replace").strip()
        ray_id = exc.headers.get("cf-ray", "unknown")
        server = exc.headers.get("server", "unknown")
        raise RuntimeError(
            f"Cannot fetch branch descriptor from {url}: HTTP {exc.code}; "
            f"server={server}; cf-ray={ray_id}; response={detail[:1000]!r}"
        ) from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Cannot fetch branch descriptor from {url}: {exc}") from exc
    if not isinstance(value, dict):
        raise RuntimeError("Branch descriptor must be a JSON object")
    return value


def validate_branch(branch: dict) -> None:
    required = (
        "id", "name", "root_folder_id", "root_shard",
        "search_shards", "file_count", "directory_count",
        "book_count", "font_count", "format_counts", "revision",
    )
    missing = [key for key in required if key not in branch]
    if missing:
        raise RuntimeError("Branch descriptor missing fields: " + ", ".join(missing))
    if branch["id"] != EXPECTED_ID or branch["name"] != EXPECTED_NAME:
        raise RuntimeError("Unexpected branch identity; refusing to modify catalog")
    if branch.get("status") != "active":
        raise RuntimeError("Yến 3 branch is not active")
    if not isinstance(branch["search_shards"], list) or not branch["search_shards"]:
        raise RuntimeError("search_shards must be a non-empty array")
    urls = [branch["root_shard"], *branch["search_shards"]]
    for value in urls:
        parsed = urlparse(str(value))
        if parsed.scheme != "https" or not parsed.netloc:
            raise RuntimeError(f"Expected absolute HTTPS shard URL, got: {value!r}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument(
        "--worker-url",
        default=os.environ.get("TANGTHU_CATALOG_V3_WORKER_URL", ""),
    )
    args = parser.parse_args()

    if not args.worker_url.strip():
        raise SystemExit("Repository variable TANGTHU_CATALOG_V3_WORKER_URL is not set")

    branch = fetch_branch(args.worker_url.strip())
    validate_branch(branch)

    if not args.catalog.is_file():
        raise SystemExit(f"Generated catalog not found: {args.catalog}")
    try:
        catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(f"Cannot read generated catalog {args.catalog}: {exc}") from exc

    rows = catalog.get("branches")
    if not isinstance(rows, list):
        raise SystemExit("Generated catalog has no branches array")

    yen3_rows = [row for row in rows if row.get("id") == EXPECTED_ID]
    if len(yen3_rows) > 1:
        raise SystemExit("Generated catalog already contains duplicate yen3 entries")

    # Preserve every generated shelf; only replace this one stable ID.
    if yen3_rows and yen3_rows[0] == branch:
        print("Yến 3 Catalog V3 already current; no changes needed.")
        return 0

    catalog["branches"] = [
        row for row in rows if row.get("id") != EXPECTED_ID
    ] + [branch]

    tmp = args.catalog.with_suffix(args.catalog.suffix + ".tmp")
    tmp.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    tmp.replace(args.catalog)
    print(
        "Merged Sách Yến 3: "
        f"{branch['file_count']} records, "
        f"{branch['directory_count']} directories, "
        f"{len(branch['search_shards'])} search shards."
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
