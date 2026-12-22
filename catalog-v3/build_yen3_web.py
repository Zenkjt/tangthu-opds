#!/usr/bin/env python3
"""Build Tàng Thư website-compatible Yến 3 metadata from an indexed Catalog V3 ZIP.

No Google Drive access. No network access. Reads an immutable indexed generation ZIP
and emits compact web metadata/search shards for upload to the dedicated R2 bucket.
"""
from __future__ import annotations
import argparse, hashlib, json, os, re, shutil, zipfile
from collections import defaultdict
from pathlib import Path

BRANCH_ID = "yen3"
BRANCH_NAME = "Sách Yến 3"
PAGE_SIZE = 1000


def read_json(zf: zipfile.ZipFile, name: str):
    return json.loads(zf.read(name))


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", required=True, type=Path)
    ap.add_argument("--output", required=True, type=Path)
    ap.add_argument("--worker-base", default="https://tangthu-catalog-v3.<account>.workers.dev")
    ap.add_argument("--download-base", default="https://tangthu-download-worker.mienluonngon.workers.dev")
    args = ap.parse_args()
    if args.output.exists(): shutil.rmtree(args.output)
    args.output.mkdir(parents=True)

    with zipfile.ZipFile(args.zip) as zf:
        names = zf.namelist()
        gen_path = next(n for n in names if n.endswith("/generation-manifest.json"))
        gen = read_json(zf, gen_path)
        run_id = gen["generation_id"]
        base = gen_path.rsplit("/", 1)[0]
        cat_manifest = read_json(zf, f"{base}/{gen['catalog']['manifest']}")
        records = []
        seen = set()
        # Preserve the indexed generation byte-for-byte for R2 upload.
        generation_out = args.output / "generations" / run_id
        for member in names:
            if member.startswith(base + "/") and not member.endswith("/"):
                relative = member[len(base) + 1:]
                target = generation_out / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(zf.read(member))
        for shard in cat_manifest["shards"]:
            data = read_json(zf, f"{base}/catalog/{shard['file']}")
            for row in data["items"]:
                rid = row["id"]
                if not rid or rid in seen: raise SystemExit(f"missing/duplicate ID: {rid!r}")
                seen.add(rid)
                records.append(row)

    if len(records) != gen["record_count"]:
        raise SystemExit(f"record count mismatch: {len(records)} != {gen['record_count']}")
    by_id = {r["id"]: r for r in records}
    root_id = gen["root_id"]
    by_parent = defaultdict(list)
    folders = {}
    for r in records:
        if r.get("folder"):
            folders[r["id"]] = r
        by_parent[r.get("parent_id", "")].append(r)
    for r in records:
        p = r.get("parent_id")
        if p != root_id and p not in by_id:
            raise SystemExit(f"orphan parent: {r['id']} -> {p}")

    def sort_rows(rows):
        return sorted(rows, key=lambda x: (not bool(x.get("folder")), x.get("name", "").casefold(), x["id"]))

    worker = args.worker_base.rstrip("/")
    root_url = f"{worker}/catalog/{BRANCH_ID}/root.json"
    dir_base = f"{worker}/catalog/{BRANCH_ID}/dir/"
    search_base = f"{worker}/catalog/{BRANCH_ID}/search/"

    # The root shard contains directory metadata only. Per-folder contents are
    # resolved dynamically by the V3 Worker from the parent index and catalog shards.
    directory_rows = []
    for folder in folders.values():
        directory_rows.append({
            "id": folder["id"], "name": folder["name"], "parent_id": folder.get("parent_id", ""),
            "shards": [dir_base + folder["id"] + ".json"],
        })
    directory_rows.sort(key=lambda x: x["id"])
    root = {
        "version": 2, "branch_id": BRANCH_ID, "root_folder_id": root_id,
        "root_shards": [dir_base + root_id + ".json"], "directories": directory_rows,
    }
    write_json(args.output / "web" / "root.json", root)

    def path_for(row):
        parts, parent, guard = [], row.get("parent_id", ""), set()
        while parent and parent != root_id and parent not in guard:
            guard.add(parent)
            f = folders.get(parent)
            if not f: break
            parts.append(f["name"])
            parent = f.get("parent_id", "")
        return "/" + ("/".join(reversed(parts)) + "/" if parts else "")

    searchable = []
    for row in records:
        if row.get("folder"): continue
        searchable.append({
            "id": row["id"], "parent_id": row.get("parent_id", ""), "name": row.get("name", ""),
            "mime": row.get("mime", ""), "size": int(row.get("size", 0) or 0),
            "modified": row.get("modified", ""), "checksum": row.get("checksum", ""),
            "path": path_for(row),
        })
    searchable.sort(key=lambda x: (x["name"].casefold(), x["id"]))
    search_paths = []
    for offset in range(0, len(searchable), PAGE_SIZE):
        page = offset // PAGE_SIZE + 1
        filename = f"{page:04d}.json"
        write_json(args.output / "web" / "search" / filename, {
            "version": 2, "branch_id": BRANCH_ID, "page": page,
            "items": searchable[offset:offset + PAGE_SIZE],
        })
        search_paths.append(search_base + filename)

    book_exts = {"EPUB", "MOBI", "AZW3", "CBZ", "LIT", "CHM", "PRC", "PDF", "ZIP", "RAR", "DOC", "DOCX", "TXT", "MD"}
    format_counts = defaultdict(int)
    font_count = 0
    for row in records:
        if row.get("folder"): continue
        ext = Path(row.get("name", "")).suffix.lstrip(".").upper()
        if ext in book_exts: format_counts[ext] += 1
        if ext in {"CPFONT", "TTF", "OTF"}: font_count += 1
    revision = hashlib.sha256(json.dumps(records, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    branch = {
        "id": BRANCH_ID, "name": BRANCH_NAME, "root_folder_id": root_id,
        "drive_name": BRANCH_NAME, "status": "active", "root_shard": root_url,
        "search_shards": search_paths, "file_count": len(records),
        "directory_count": len(folders), "book_count": sum(format_counts.values()),
        "font_count": font_count, "format_counts": dict(sorted(format_counts.items())),
        "revision": revision,
    }
    write_json(args.output / "web" / "branch.json", branch)
    write_json(args.output / "web" / "generation.json", {
        "generation_id": run_id, "record_count": len(records),
        "folder_count": len(folders), "file_count": len(records) - len(folders),
        "search_pages": len(search_paths), "root_id": root_id,
    })

    write_json(args.output / "active-generation.json", {
        "generation_id": run_id,
        "manifest": f"generations/{run_id}/generation-manifest.json",
        "branch_id": BRANCH_ID,
        "branch_name": BRANCH_NAME,
    })
    print(json.dumps({
        "status": "PASS", "generation_id": run_id, "records": len(records),
        "folders": len(folders), "files": len(records)-len(folders),
        "search_pages": len(search_paths), "root_directories": len(directory_rows),
        "output": str(args.output),
    }, ensure_ascii=False, indent=2))

if __name__ == "__main__": main()
