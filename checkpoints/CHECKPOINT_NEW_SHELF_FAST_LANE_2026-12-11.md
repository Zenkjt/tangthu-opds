# Tàng Thư — Checkpoint New Shelf Fast Lane (partial-first)

**Ngày:** 2026-12-11  
**Source chuẩn:** `tangthu-opds-main (8).zip`  
**Trạng thái:** Đã sửa code trong patch; chưa deploy production.

## 1. Mục tiêu đã chốt

Tủ mới không phải đợi Full Scan hoàn tất mới được xuất hiện. Fast Lane có khoảng 5 phút đầu để tìm sách, công bố partial snapshot và build sớm. Không được xuất bản một tủ rỗng.

## 2. Luồng xử lý

1. Đăng ký tủ → tạo job trong `new_shelf_queue` (FIFO).
2. New Shelf Fast Lane được chọn trước L3 và Refresh.
3. Mỗi lượt ưu tiên dành tối đa khoảng 4 phút 30 giây cho Drive scan; chừa thời gian cho checkpoint, R2 manifest và dispatch, tổng thời gian xấp xỉ 5 phút và an toàn hơn giới hạn Apps Script.
4. Mọi page R2 đã ghi thành công có thể được công bố qua manifest `complete=false`.
5. Ở ranh giới budget, flush phần batch buffer còn lại thành một R2 page để không phải chờ đủ 1.000 items.
6. Chỉ dispatch partial build khi snapshot đã có ít nhất một file sách/font/tài liệu có phần mở rộng được generator hỗ trợ (`epub`, `mobi`, `azw3`, `cbz`, `lit`, `chm`, `prc`, `pdf`, `zip`, `rar`, `doc`, `docx`, `txt`, `md`, `cpfont`, `ttf`, `otf`). Folder và file không hỗ trợ không được tính là nội dung xuất bản.
7. Build đọc manifest partial `complete=false`, tạo catalog/shard cho đúng tủ, deploy Pages và ACK hàng đợi sau deploy thành công.
8. Quét tiếp từ checkpoint; khi có thêm page mới, cập nhật manifest và queue build bổ sung. Khi quét hết, công bố manifest `complete=true` và build chốt cuối.
9. Nếu hết scan mà không có file nội dung hợp lệ, không build tủ rỗng. Tủ không xuất hiện trong catalog; L1/DriveCheck sau này có thể phát hiện khi Drive có nội dung.

## 3. Build queue / concurrency

- Apps Script giữ durable partial-build queue.
- Workflow snapshot queue trước khi build, ACK đúng snapshot sau khi deploy Pages và lưu `site-state` thành công.
- Nếu GitHub concurrency thay thế một workflow đang pending, các mục chưa ACK vẫn còn trong Apps Script queue để workflow tiếp theo xử lý.
- Không hủy deployment đang chạy; không dispatch riêng lẻ một workflow `single` cho mỗi partial update.

## 4. L3 — thông số giữ nguyên

- Mỗi continuation L3 tối đa khoảng 50 giây.
- Ngân sách tích lũy một tủ L3 là 15 phút trước khi checkpoint/yield.
- 15 phút là ngưỡng nhường lượt theo chặng, không phải tổng giới hạn hoàn tất một tủ.

## 5. Các thay đổi chính trong patch

- `apps-script/Code.gs`: đăng ký/retry tủ mới đưa vào Fast Lane thay vì dispatch bootstrap build rỗng.
- `apps-script/DrivePriorityV4.gs`: queue ưu tiên, partial manifest, flush batch buffer ở budget boundary, đếm nội dung có thể xuất bản, không build khi chưa có sách hợp lệ.
- `apps-script/PartialBuildDispatch.gs`: dispatch durable shared queue.
- `.github/workflows/partial-build.yml`: dùng queue resolver/ACK; cho phép thêm tủ mới trong incremental build; ACK sau deploy.
- `scripts/partial_build_queue.py`: xác thực an toàn cho queue gồm tủ mới.
- `scripts/postprocess_registration.py`: chờ catalog/shard có nội dung được xuất bản; không gọi Refresh lần hai.

## 6. Kiểm thử cần chạy sau khi deploy

1. Tủ nhỏ có sách: phải có partial/complete manifest và hiển thị.
2. Tủ lớn: sau khoảng 5 phút, nếu đã tìm được sách hợp lệ thì build partial; scan tiếp từ checkpoint.
3. Tủ chỉ có folder hoặc file không hỗ trợ: không build catalog rỗng.
4. Hai tủ mới cùng lúc: FIFO, không mất queue item khi GitHub pending workflow bị thay thế.
5. Build thất bại: queue không ACK, lần dispatch sau phải xử lý lại.
