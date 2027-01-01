# Checkpoint — Registration Metadata First
Date: 2027-01-01

## Decision
Shelf registration metadata must be published independently of Drive scanning. A newly registered shelf is visible as an empty shelf before its first scan completes.

## Changes
1. `apps-script/Code.gs`
   - After writing a newly registered shelf to `config/branches.json`, dispatches the existing Cloudflare workflow event `shelf_metadata_changed`.
   - The dispatch is separate from `enqueueNewShelfFastLane_`; scan queue remains unchanged.
   - Returns `metadata_build_dispatched` and `metadata_build_error` for diagnostics.
2. `scripts/postprocess_registration.py`
   - Stops requiring `book_count + font_count > 0`.
   - Accepts a shelf once it appears in `catalog.json` and its root metadata validates.
   - Updates user-facing status to say metadata is published before Drive scan completes.

## Existing build support verified
`cmd/generate/main.go` already treats a missing `snapshots/{branch_id}/manifest.json` (HTTP 404 only) as an empty shelf and proceeds to generate catalog/root metadata. Other R2 errors still fail the build.

`cloudflare.yml` already listens for `repository_dispatch` type `shelf_metadata_changed`.

## Not changed
- `DrivePriorityV4.gs` scan engine, checkpointing, R2 snapshots and Partial Build.
- `register-shelf.yml`: its workflow_dispatch of `cloudflare.yml` already causes a build after Issue registration.
- No production trigger, data, Apps Script deployment, GitHub commit or Cloudflare deployment was changed by this patch.

## Deployment
Replace `apps-script/Code.gs` in Apps Script and `scripts/postprocess_registration.py` in GitHub `main`. Then deploy Apps Script and run/verify a new test registration. The Apps Script metadata dispatch requires the existing `TANGTHU_GITHUB_TOKEN` with repository dispatch permission.
