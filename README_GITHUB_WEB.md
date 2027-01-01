# Deploy bằng GitHub Web

1. Mở repo `Zenkjt/tangthu-opds`, branch `main`.
2. Thay nội dung file `apps-script/Code.gs` bằng file cùng tên trong gói này; commit.
3. Thay nội dung file `apps-script/DrivePriorityV4.gs` bằng file cùng tên trong gói này; commit.
4. Đồng bộ hai file mới vào Apps Script đang chạy.
5. Chạy `pauseDrivePriorityForQuota()` một lần để dừng ba trigger quét mà không xóa checkpoint.
6. Sau khi quota UrlFetch đã reset, chạy `resumeDrivePriorityAfterQuota()` một lần.

Không chạy `setupDrivePriorityTrigger()` để tạm dừng: hàm đó xóa `PRIORITY_STATE_KEY`, có thể làm mất trạng thái quét. Không xóa Script Properties hoặc checkpoint.
