# Tàng Thư — Large Shelf Catalog V3

## Mục đích
Một Apps Script dùng chung để quét mới các tủ lớn từ Google Drive sang raw Catalog V3 trên R2, có checkpoint/resume và audit. Mỗi tủ được cô lập theo `branch_id`; không sửa `branches.json`, catalog production, hoặc checkpoint cũ.

## Phụ thuộc
Đưa `LargeShelfCatalogV3.gs` vào cùng Apps Script project Tàng Thư hiện tại. Script dùng các hàm/cấu hình đã có:
- `readConfig_()` từ `Code.gs`
- `tangThuSystemFolder_()` từ `DrivePriorityV4.gs`
- Script Properties `TANGTHU_R2_API_URL`, `TANGTHU_R2_API_TOKEN`
- Quyền Drive API v3 / OAuth của Apps Script

Không xóa `Yen3TestScan.gs` ngay. Giữ nguyên để bảo toàn khả năng đọc checkpoint Yến 3 hiện hữu.

## Cách dùng cho tủ 75
1. Lấy `branch_id` của tủ 75 từ `branches.json` (không dùng số thứ tự tủ).
2. Chạy `configureLargeShelfV3("branch_id")`.
   - Hàm tự tìm `root_folder_id` và tên tủ trong `branches.json`.
   - Không bắt đầu quét.
3. Chạy `startLargeShelfV3Scan()` để tạo generation raw mới từ đầu.
4. Theo dõi bằng `statusLargeShelfV3Scan()`.
5. Khi lỗi tạm thời: `resumeLargeShelfV3Scan()`. Khi hết quota ngày, script chuyển `paused_error`, không tự retry.
6. Khi `status=scan_complete`, chạy `startLargeShelfV3Audit()`.
7. Theo dõi `statusLargeShelfV3Audit()`; lấy report bằng `getLargeShelfV3AuditReport()`.

## Dùng cho tủ khác
Chỉ đổi `branch_id` bằng `configureLargeShelfV3("another-branch-id")` sau khi scanner/audit hiện tại đã dừng hoặc hoàn tất. Script từ chối đổi target khi job hiện tại đang `running` hoặc `retry_wait`.

## Cô lập dữ liệu
- Raw keys: `checkpoints/large-shelf-v3/{branch_id}/{run_id}/raw/page-XXXXXX.json`
- Manifest: `checkpoints/large-shelf-v3/{branch_id}/{run_id}/raw-manifest.json`
- Checkpoint Apps Script: file JSON riêng trong `TangThu_System`.
- Audit report: file JSON riêng trong `TangThu_System`.
- Mỗi branch có Script Property riêng cho checkpoint/audit file ID.

## An toàn / giới hạn
- Chỉ scan + audit raw Drive metadata. Chưa build `catalog.json`, search shards, OPDS feed hoặc publish vào website.
- Chưa tự động upload generation vào Catalog V3 production. Cần bước builder/validator/deploy riêng sau audit.
- Không gọi `RemoveYen3.gs`; script đó là công cụ xóa dữ liệu riêng cho Yến 3.
- Chỉ chạy một large-shelf scanner/audit tại một thời điểm trong Apps Script project vì dùng chung ScriptLock và một active target.
- `PARALLEL=4`, page size 1000, slice 38 giây để giới hạn tải. Không tăng song song trước khi quan sát quota.
- R2 PUT dùng một request mỗi lần, không retry transport exception; lỗi sẽ lưu checkpoint và dừng hoặc chờ resume theo phân loại.
- Việc quét Drive dùng `UrlFetchApp.fetchAll`; quota Apps Script vẫn áp dụng. Đây không phải cách né quota, mà là cách giảm retry và tránh làm hỏng checkpoint.

## Rollback
Không xóa checkpoint, raw R2 prefix, hay script cũ. Dừng bằng `stopLargeShelfV3Scan()`. Có thể quay lại scanner cũ vì script này không sửa state của DrivePriorityV4.
