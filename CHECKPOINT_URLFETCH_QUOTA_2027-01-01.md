# CHECKPOINT — Apps Script UrlFetch quota protection

Date: 2027-01-01
Source: `tangthu-opds-main` ZIP uploaded in this conversation, archive timestamp 2026-12-31 15:56, archive root commit `ec6730f093a5709e22653a113c6ddcf81991860a`.

## Scope

Only two Apps Script source files are replaced:
- `apps-script/Code.gs`
- `apps-script/DrivePriorityV4.gs`

## Changes

1. `readConfig_()` now uses ScriptCache for `branches.json` with a 300-second TTL. A successful `writeConfig_()` invalidates the cache. Cache failures do not block the workflow.
2. `driveCheckContinuation()` recognizes daily UrlFetch quota exhaustion (English or Vietnamese error text), marks the current continuation job `paused_error`, saves its existing state/checkpoint, and does not schedule another 60-second retry.
3. Added `pauseDrivePriorityForQuota()` to delete only the `driveCheckPriority`, `driveCheckPriorityL3`, and `driveCheckContinuation` triggers. It does not delete or reset ScriptProperties/checkpoints.
4. Added `resumeDrivePriorityAfterQuota()` to restore the 30-minute priority trigger and the existing L3 monthly schedule (days 2, 10, 18, 26 at 03:00 Asia/Ho_Chi_Minh), without resetting scan state.

## Important limitation

The pause helper only takes effect after this code is deployed and the helper is run. Until then, pause the three trigger handlers manually in Apps Script Triggers. This code cannot restore UrlFetch quota already consumed for the day.

## Validation

- `node --check` passed for both `.gs` files after temporary `.js` extension copies.
- No live Apps Script deployment or trigger operation was performed.
- No checkpoint, generation, shelf metadata, or R2 object was deleted or modified by this patch.

## Deployment via GitHub Web

Replace the two files at the same paths in the repository. Do not replace the whole repository.
After the new source is synchronized into Apps Script, run `pauseDrivePriorityForQuota()` once if scanning is still active. When the daily quota has reset, run `resumeDrivePriorityAfterQuota()` once.

## Known remaining issue

The main `driveCheckPriority()` path still retries at its normal 30-minute schedule if Drive `UrlFetchApp.fetch()` throws a daily quota exception. The trigger pause helper prevents repeated attempts while paused. The next improvement should add a global quota circuit-breaker to the priority runner, but that requires careful treatment of all shelves because the runner is shared.
