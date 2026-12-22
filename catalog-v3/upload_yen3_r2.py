#!/usr/bin/env python3
"""Publish the prepared Yến 3 Catalog V3 archive to its dedicated R2 bucket.

Immutable generation/web objects are uploaded and read-back SHA-256 verified first.
active-generation.json is written last. Existing mismatched immutable keys are never
silently overwritten. This script only targets tangthu-catalog-v3-staging.
"""
from __future__ import annotations
import argparse, concurrent.futures, hashlib, json, mimetypes, os, zipfile
from pathlib import PurePosixPath
import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

BUCKET = "tangthu-catalog-v3-staging"
MAX_ARCHIVE_BYTES = 256 * 1024 * 1024


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def allowed_key(key: str) -> bool:
    p = PurePosixPath(key)
    if p.is_absolute() or ".." in p.parts or "\\" in key:
        return False
    if key == "active-generation.json":
        return True
    if key in ("web/root.json", "web/branch.json", "web/generation.json"):
        return True
    if key.startswith("web/search/") and key.endswith(".json"):
        return True
    return key.startswith("generations/") and key.endswith(".json") and len(p.parts) >= 3


def is_not_found(exc: ClientError) -> bool:
    code = str(exc.response.get("Error", {}).get("Code", ""))
    status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code in {"404", "NoSuchKey", "NotFound"} or status == 404


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--archive", required=True)
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()
    account_id = os.environ.get("YEN3_R2_ACCOUNT_ID", "").strip()
    access_key_id = os.environ.get("YEN3_R2_ACCESS_KEY_ID", "").strip()
    secret_access_key = os.environ.get("YEN3_R2_SECRET_ACCESS_KEY", "").strip()
    if not all((account_id, access_key_id, secret_access_key)):
        raise SystemExit("Missing required YEN3_R2_* environment variables")

    archive = args.archive
    with zipfile.ZipFile(archive) as zf:
        entries = {}
        total = 0
        for info in zf.infolist():
            if info.is_dir():
                continue
            key = info.filename
            if not allowed_key(key):
                raise SystemExit(f"Safety stop: archive contains unsupported key: {key}")
            data = zf.read(info)
            total += len(data)
            if total > MAX_ARCHIVE_BYTES:
                raise SystemExit("Safety stop: uncompressed archive exceeds 100 MiB")
            if key in entries:
                raise SystemExit(f"Duplicate archive key: {key}")
            entries[key] = data

    pointer_bytes = entries.pop("active-generation.json", None)
    if not pointer_bytes:
        raise SystemExit("Archive is missing active-generation.json")
    pointer = json.loads(pointer_bytes)
    generation_id = pointer.get("generation_id")
    manifest_key = pointer.get("manifest")
    if not generation_id or manifest_key != f"generations/{generation_id}/generation-manifest.json":
        raise SystemExit("Invalid active pointer: generation/manifest path mismatch")
    if manifest_key not in entries:
        raise SystemExit("Archive does not contain the generation manifest")
    manifest = json.loads(entries[manifest_key])
    if manifest.get("generation_id") != generation_id:
        raise SystemExit("Generation manifest ID does not match active pointer")
    if manifest.get("record_count") != 117395 or manifest.get("folder_count") != 19877 or manifest.get("file_count") != 97518:
        raise SystemExit("Unexpected Yến 3 generation counts; refusing publication")
    for required in ("web/root.json", "web/branch.json", "web/generation.json"):
        if required not in entries:
            raise SystemExit(f"Missing required website object: {required}")
    branch = json.loads(entries["web/branch.json"])
    if branch.get("id") != "yen3" or branch.get("name") != "Sách Yến 3":
        raise SystemExit("Website branch descriptor is not Sách Yến 3")
    search_count = len([k for k in entries if k.startswith("web/search/")])
    if search_count != 98:
        raise SystemExit(f"Expected 98 search shards, found {search_count}")

    s3 = boto3.client(
        "s3", endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=access_key_id, aws_secret_access_key=secret_access_key,
        region_name="auto", config=Config(s3={"addressing_style": "path"}, retries={"max_attempts": 8, "mode": "standard"}),
    )

    def upload_verify(item):
        key, body = item
        sha = digest(body)
        try:
            head = s3.head_object(Bucket=BUCKET, Key=key)
            if head.get("ContentLength") != len(body) or head.get("Metadata", {}).get("sha256") != sha:
                raise RuntimeError(f"Immutable key already exists with different content: {key}")
        except ClientError as exc:
            if not is_not_found(exc):
                raise
            ctype = mimetypes.guess_type(key)[0] or "application/json"
            s3.put_object(Bucket=BUCKET, Key=key, Body=body, ContentType=ctype, Metadata={"sha256": sha})
        obj = s3.get_object(Bucket=BUCKET, Key=key)
        got = obj["Body"].read()
        obj["Body"].close()
        if len(got) != len(body) or digest(got) != sha:
            raise RuntimeError(f"Read-back SHA-256 mismatch: {key}")
        return len(body)

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(args.workers, 8))) as pool:
        sizes = list(pool.map(upload_verify, entries.items()))

    # Refuse to replace an already active different generation.
    try:
        old = s3.get_object(Bucket=BUCKET, Key="active-generation.json")
        old_pointer = json.loads(old["Body"].read())
        old["Body"].close()
        if old_pointer.get("generation_id") != generation_id:
            raise SystemExit("Bucket already has a different active generation; manual review required")
    except ClientError as exc:
        if not is_not_found(exc):
            raise

    # Final activation step, after every object has passed read-back verification.
    sha = digest(pointer_bytes)
    s3.put_object(Bucket=BUCKET, Key="active-generation.json", Body=pointer_bytes,
                  ContentType="application/json; charset=utf-8", Metadata={"sha256": sha})
    active = s3.get_object(Bucket=BUCKET, Key="active-generation.json")
    check = active["Body"].read()
    active["Body"].close()
    if check != pointer_bytes:
        raise SystemExit("Active pointer read-back verification failed")

    print(json.dumps({
        "status": "PUBLISHED", "bucket": BUCKET, "generation_id": generation_id,
        "objects_verified": len(entries), "bytes_verified": sum(sizes),
        "search_shards": search_count, "active_pointer_written_last": True,
    }, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
