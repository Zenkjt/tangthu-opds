# CHECKPOINT — Generic Large Shelf Catalog V3
Date: 2027-01-01

## Decision
Đưa scanner Yến 3 thành một công cụ dùng chung, chọn tủ theo `branch_id` và tự resolve `root_folder_id`/tên từ `branches.json`.

## Scope
- `LargeShelfCatalogV3.gs`: scanner Drive V3 + raw audit.
- Không gộp `RemoveYen3.gs`: đây là công cụ destructive, đặc thù Yến 3.
- Không thay thế hoặc xóa scanner/checkpoint Yến 3 hiện có.
- Không publish catalog/OPDS/website; output hiện tại là raw R2 + manifest + audit report.

## Isolation
R2 prefix: `checkpoints/large-shelf-v3/{branch_id}/{run_id}/`.
Checkpoint/audit file IDs lưu theo branch trong Script Properties.
Chỉ một target active tại một thời điểm; đổi target bị chặn khi scanner/audit còn chạy.

## Tủ 75
Cấu hình sau khi lấy đúng `branch_id` từ `branches.json`:
`configureLargeShelfV3("branch_id")`

Sau đó:
`startLargeShelfV3Scan()`
`statusLargeShelfV3Scan()`
`resumeLargeShelfV3Scan()`
`startLargeShelfV3Audit()`
`statusLargeShelfV3Audit()`
`getLargeShelfV3AuditReport()`

## Safety
- Scanner dùng checkpoint riêng; không reset hay ghi đè checkpoint DrivePriority.
- R2 PUT là single attempt, tránh retry khi UrlFetch daily quota exhausted.
- Sau `scan_complete` cần builder/validator/deploy riêng trước khi đưa tủ vào Catalog V3 production.
- Giữ `Yen3TestScan.gs` để tương thích checkpoint Yến 3 cũ.
