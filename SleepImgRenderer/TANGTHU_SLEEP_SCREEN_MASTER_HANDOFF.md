# MASTER HANDOFF — Tàng Thư Sleep Screen

**Ngày cập nhật:** 2026-12-11  
**Trạng thái:** Kiến trúc sản phẩm, luồng khởi tạo shelf, metadata generation và render hai lớp Daily Base + Reading Overlay đã chốt; generation shelf #1 hoàn tất, audit R2 và tích hợp consumer còn chờ.  
**Hướng triển khai:** Tạo repository độc lập `Zenkjt/tangthu-sleep-screen`; tích hợp giao diện vào Tàng Thư hiện tại; dùng Google Drive của từng tủ sách làm nơi lưu trữ chính thức của `sleep.bmp`.  
**Nguyên tắc:** Inspect trước, thiết kế contract sau, triển khai từng phần; không sửa hoặc deploy khi chưa được người dùng chấp thuận.


# AMENDMENT — Metadata extraction and cover delivery for Sleep Screen
**Ngày chốt:** 2026-12-11  
**Ưu tiên:** Phần này bổ sung kiến trúc Sleep Screen; các quyết định cũ về nơi lưu `sleep.bmp`, shelf, Apps Script bridge và CrossPoint vẫn giữ nguyên.

## A. Trạng thái đã xác nhận

Đã triển khai và chạy hoàn tất bộ trích xuất metadata cho shelf #1.

- Shelf: `g-f5a27f2a7738` (`Zenkjt - đang đọc`).
- Snapshot generation: `db9e58a2b7ce4f77af653d67ec63cb7b` (lần benchmark ban đầu; không phải generation metadata hoàn tất).
- Metadata generation hoàn tất: `cc42a8ee2dd04c7bb84dbb861829be93`.
- Tổng EPUB: **66**.
- Metadata trích xuất thành công: **66**.
- Ảnh bìa có trong EPUB: **64**.
- EPUB không có ảnh bìa: **2**.
- Lỗi trích xuất: **0**.
- `catalog.json` và `progress.json` đã được ghi lên R2, HTTP 200.
- 64 ảnh bìa đã được upload lên R2, các lệnh PUT trong log đều trả HTTP 200.

**Giới hạn xác minh:** Các con số trên được xác nhận từ execution log của Apps Script. Chưa hoàn tất lượt audit đọc ngược toàn bộ 64 object từ R2 để xác minh envelope, Base64, byte length và chữ ký định dạng ảnh. Vì vậy trạng thái là **generation hoàn tất; integrity audit còn chờ**, chưa tuyên bố 64 ảnh đã được kiểm chứng end-to-end.

## B. Kiến trúc bộ máy metadata đã chốt

### B1. Nguồn dữ liệu và phạm vi quét

Không quét Google Drive lại để lấy metadata. Bộ máy sử dụng snapshot đã được tạo bởi DrivePriority:

1. Đọc `snapshots/<branch-id>/manifest.json` trên R2.
2. Đọc các snapshot page thuộc đúng `generation_id`.
3. Lọc các file EPUB trong inventory của snapshot.
4. Tải từng EPUB từ Google Drive bằng file ID trong snapshot.
5. Đọc cấu trúc ZIP/EPUB, tìm package document (OPF), trích:
   - `title`
   - `creator/author`
   - cover item được khai báo trong OPF/manifest và bytes ảnh bìa nhúng.
6. Không sửa, di chuyển hoặc ghi ngược vào EPUB gốc.
7. Không thay đổi DrivePriority scan, snapshot manifest hoặc snapshot page.

Metadata generation được gắn với một `generation_id` cụ thể. Khi snapshot generation thay đổi, metadata của generation mới phải được tạo riêng; không trộn catalogue giữa các generation.

### B2. Lưu trữ trên R2

Metadata nằm dưới prefix:

```text
snapshots/<branch-id>/generations/<generation-id>/metadata/
├── progress.json
├── catalog.json
└── covers/
    ├── <sha256-drive-file-id>.jpg
    └── ...
```

- `progress.json`: checkpoint để tiếp tục sau khi Apps Script hết thời gian chạy. Mỗi EPUB được xử lý và checkpoint được lưu; chạy lại sẽ tiếp tục phần chưa hoàn thành.
- `catalog.json`: catalogue kết quả cuối cùng, được ghi khi generation hoàn tất.
- `covers/`: mỗi ảnh bìa là một object riêng; không gom thành ZIP.
- Tên object ảnh bìa được xác định ổn định từ SHA-256 của Drive file ID, kèm extension phù hợp.
- Không tạo thumbnail trong giai đoạn metadata extraction. Giữ bytes ảnh bìa gốc được nhúng trong EPUB.

### B3. Hợp đồng lưu ảnh hiện tại

R2 Worker hiện chỉ chấp nhận `Content-Type: application/json` cho PUT. Vì vậy ảnh bìa không được PUT dưới dạng raw binary.

Mỗi cover object được lưu dưới dạng JSON envelope:
- `format`: `tangthu-binary-base64-v1`
- `content_type`: MIME thực của ảnh
- `byte_length`: số byte ảnh gốc
- `data_base64`: bytes ảnh được mã hóa Base64

Khi đọc ảnh để render, consumer phải:
1. GET object từ R2.
2. Parse JSON envelope.
3. Kiểm tra `format` và MIME.
4. Giải mã `data_base64` thành bytes.
5. Tạo `Blob` với đúng MIME.
6. Đưa Blob cho Sleep Screen renderer.

Không giả định URL cover trả trực tiếp JPEG/PNG. Không đổi sang binary PUT nếu Worker chưa hỗ trợ hợp đồng đó.

### B4. Apps Script execution và recovery

- Hàm chạy: `runShelf1MetadataGeneration()`.
- Giới hạn thời gian mỗi lượt được đặt thấp hơn giới hạn Apps Script; khi gần hết ngân sách, lưu checkpoint và dừng có kiểm soát.
- Chạy lại cùng generation sẽ tiếp tục từ checkpoint, không quét Drive lại và không xử lý lại những EPUB đã thành công.
- Lỗi ở V1 do Blob MIME không đúng đã được sửa bằng cách đặt Blob Content-Type thành `application/zip` trước `Utilities.unzip()`.
- Lỗi binary PUT HTTP 415 đã được xử lý bằng JSON envelope Base64 và dùng JSON PUT helper.
- Checkpoint cũ có record lỗi được recovery: bỏ record thất bại khỏi tập đã xử lý để retry, giữ lại record thành công.
- Chỉ coi generation thành công khi `complete: true` và `errors: 0`.

### B5. Cách Sleep Screen sử dụng metadata

Metadata catalogue chỉ cung cấp dữ liệu sách được trích từ EPUB:
- Tên sách (`title`)
- Tác giả (`author`)
- Tham chiếu ảnh bìa (`cover.key`, MIME, byte length và encoding/storage format)

Metadata catalogue **không tự cung cấp**:
- Sách nào đang được người dùng đọc.
- Tiến trình đọc (%).
- Trang hiện tại / tổng số trang.

Các trường tiến trình đọc phải đến từ nguồn trạng thái đọc đáng tin cậy khác. Không suy diễn sách đang đọc chỉ từ thứ tự file, tên file hoặc lần sửa đổi gần nhất.

Khi đã xác định được sách đang đọc bằng một định danh ổn định (ưu tiên Drive file ID), service tra record tương ứng trong catalogue generation hiện hành để lấy title, author và cover. Nếu không có record hoặc không có cover, dùng empty/default-cover state hiện có; không làm hỏng toàn bộ Sleep Screen.

### B6. Hiển thị ảnh bìa — quyết định mới

Không resize ảnh gốc trước khi lưu R2. Không tạo thumbnail riêng trong kho metadata.

- R2 giữ ảnh bìa gốc nhúng trong EPUB.
- Sleep Screen renderer nhận `Blob` và tự co ảnh lúc render.
- Giữ nguyên tỷ lệ ảnh, dùng chế độ **contain** (fit toàn bộ bìa trong vùng hiển thị); không dùng `cover` vì sẽ cắt nội dung bìa.
- Với layout X4 đang inspect: màn hình 480 × 800 px; vùng bìa xấp xỉ 212 × 375 px. Đây là vùng render trên màn hình, không phải kích thước bắt buộc của object lưu R2.
- Sau khi vẽ bìa, renderer tiếp tục encode toàn màn hình theo profile BMP của thiết bị (X4 hiện tại: 4-bit grayscale theo source đã inspect).

Nếu EPUB không có cover, hoặc cover không đọc/giải mã được, dùng default cover/empty state. Lỗi một cover không được làm hỏng toàn bộ lịch và thông tin còn lại.

## C. Trạng thái triển khai và việc còn lại

| Hạng mục | Trạng thái |
|---|---|
| Đọc snapshot và lấy danh sách EPUB shelf #1 | Đã chạy |
| Trích xuất title/author từ EPUB | 66/66 thành công theo log |
| Trích xuất cover nhúng | 64 cover; 2 sách không có cover |
| Lưu catalogue và checkpoint lên R2 | HTTP 200 |
| Lưu 64 cover object lên R2 | PUT HTTP 200 theo log |
| Đọc ngược và kiểm tra toàn bộ 64 cover object | Chưa hoàn tất; cần chạy `auditShelf1MetadataCatalog()` |
| Tích hợp consumer đọc metadata vào `tangthu-sleep-screen` | Chưa triển khai |
| Xác định nguồn sách đang đọc và tiến trình đọc | Chưa chốt; cần inspect nguồn dữ liệu thực tế |
| Kiểm thử render cover thật trên BMP X4 | Chưa thực hiện end-to-end |

Audit hiện có được đóng gói trong `Shelf1-Metadata-Catalog-Audit.zip`. File Apps Script `Shelf1MetadataCatalogAudit.gs` chạy read-only, kiểm tra catalogue, tải từng cover object, giải mã Base64 và xác thực byte length/chữ ký ảnh. Audit dùng generation metadata `cc42a8ee2dd04c7bb84dbb861829be93`.

## D. Ranh giới trách nhiệm giữa các hệ thống

- `tangthu-opds` / Apps Script: tạo metadata generation từ snapshot và ghi catalogue/cover objects vào R2.
- R2: lưu catalogue, checkpoint và cover objects theo snapshot generation; không phải nơi lưu `sleep.bmp`.
- `tangthu-sleep-screen`: về sau làm consumer đọc catalogue/cover từ R2, chọn record của sách đang đọc, chuyển cover thành Blob và gọi renderer.
- Google Drive shelf: vẫn là nơi lưu chính thức duy nhất của `sleep.bmp`.
- CrossPoint: chỉ nhận `sleep.bmp` đã render; không tải EPUB, không giải nén EPUB, không đọc metadata catalogue và không xử lý ảnh bìa.

**Quyết định:** Bộ máy tạo metadata cho shelf #1 đã hoàn tất lượt generation đầu tiên và có thể được coi là đã chốt về kiến trúc. Chưa coi là hoàn tất kiểm chứng dữ liệu hoặc tích hợp sản phẩm cho đến khi audit R2 đạt và consumer Sleep Screen được triển khai/test.

---

---

## AMENDMENT — Quyết định khởi tạo shelf (2026-12-09, ƯU TIÊN CAO NHẤT)

Phần này thay thế mọi mô tả cũ yêu cầu người dùng dán link Google Drive folder, tự tạo file hoặc tự upload `sleep.bmp` mẫu.

### Quyết định đã chốt

**Chỉ sử dụng phương án nhập số tủ (shelf number). Không triển khai phương án nhập link Google Drive folder.**

Luồng khởi tạo:

1. Người dùng nhập/chọn số tủ trên Tàng Thư.
2. Backend tra `branches.json`, tìm shelf tương ứng và lấy `id`, `shelf_no`, `enabled`, `root_folder_id` từ cấu hình đáng tin cậy. Không nhận `folder_id` tùy ý từ trình duyệt.
3. Backend kiểm tra shelf tồn tại và đang hoạt động.
4. Apps Script thực hiện thao tác Drive thực tế trên đúng `root_folder_id` để xác nhận tài khoản thực thi có quyền truy cập/ghi.
5. Nếu `sleep.bmp` chưa tồn tại, Apps Script tạo file từ **BMP mẫu được đóng gói trong asset của repository `Zenkjt/Crosspoint-sleep-screen`** (hoặc asset repo được xác định khi triển khai).
6. Nếu `sleep.bmp` đã tồn tại, không tạo bản trùng và không thay thế nội dung hiện tại trong bước khởi tạo.
7. Ghi nhận quan hệ shelf với `sleep_file_id` và các metadata cần thiết. Các lần cập nhật sau dùng chính File ID này để ghi đè, giữ nguyên liên kết Drive.
8. UI hiển thị kết quả rõ ràng: khởi tạo thành công; shelf không tồn tại/không hoạt động; hoặc lỗi quyền truy cập Google Drive.

### Ý nghĩa kiểm tra

Bước khởi tạo không chỉ kiểm tra Folder ID tồn tại. Nó phải chứng minh Apps Script có thể thực sự tạo hoặc cập nhật file trong folder. Vì vậy đây cũng là bước kiểm tra cấu hình Google Drive của shelf.

Không yêu cầu người dùng bật “Anyone with the link – Editor”. Quyền cần thiết là quyền ghi của tài khoản thực thi Apps Script vào folder đích. Nếu thiếu quyền, UI phải báo rõ cần cấp quyền cho đúng tài khoản thực thi; không được báo thành công giả.

### Quy tắc file mẫu và vòng đời

- `sleep.bmp` nằm ở root folder của shelf.
- BMP mẫu là asset tĩnh trong repository, không yêu cầu người dùng tự tạo/copy.
- Khởi tạo chỉ tạo file nếu chưa có; không ghi đè file người dùng đã có.
- Cập nhật nội dung về sau dùng Drive API update để giữ nguyên File ID.
- Không tạo nhiều file `sleep.bmp`, không tạo bản sao timestamp.

### Luồng thống nhất

```text
Người dùng nhập số tủ
  → Backend resolve shelf từ branches.json
  → Kiểm tra shelf active
  → Apps Script kiểm tra quyền Drive bằng thao tác thực tế
  → Nếu thiếu sleep.bmp: tạo từ BMP asset mẫu
  → Lưu/đọc lại sleep_file_id
  → Trả trạng thái khởi tạo cho UI
```

### Những phần cũ bị thay thế

- Bỏ lựa chọn nhập link Google Drive folder.
- Bỏ yêu cầu người dùng tự tạo/copy `sleep.bmp`.
- Bỏ yêu cầu người dùng chia sẻ folder bằng “Anyone with the link – Editor”.
- Bước “Chọn shelf” trong UX được hiểu là nhập/chọn số tủ; backend tự resolve folder ID từ `branches.json`.

---

## 0. Tóm tắt quyết định đã chốt

Xây dựng tính năng **Hình nền ngủ (Sleep Screen)** cho CrossPoint, được quản lý từ Tàng Thư Web.

### Các quyết định đã chốt

1. **Tạo repo mới:** `Zenkjt/tangthu-sleep-screen` để chứa backend/API, xử lý ảnh, render BMP và logic riêng của Sleep Screen.
2. **Không biến `tangthu-opds` thành nơi chứa toàn bộ logic Sleep Screen.** Repo Tàng Thư hiện tại chỉ tích hợp giao diện và các điểm kết nối cần thiết.
3. **Kho lưu trữ chính thức của ảnh là Google Drive trong chính thư mục gốc của tủ sách người dùng đã đăng ký.**
4. File đầu ra có tên cố định: **`sleep.bmp`**.
5. Mỗi lần người dùng xử lý và xác nhận ảnh mới, hệ thống **ghi đè file `sleep.bmp` hiện tại**. Không tạo file theo timestamp, không giữ lịch sử phiên bản BMP trong Drive.
6. Ảnh người dùng upload chỉ là input tạm thời để xử lý. **Không lưu file ảnh gốc sau khi xử lý thành công.**
7. BMP đầu ra được tạo bởi dịch vụ Sleep Screen rồi ghi vào Google Drive qua Apps Script bridge.
8. Apps Script phải có action riêng, ví dụ `sleep_screen`; không dùng sai mục đích `upload_epub` hoặc `story_cache`.
9. CrossPoint Native Plugin là thành phần đồng bộ ảnh từ tủ sách xuống SD. Người dùng muốn thao tác **Update thủ công** từ plugin.
10. Không thay đổi Sleep lifecycle, không dùng `sleep.enter` làm cơ chế cập nhật mặc định.
11. Không sửa RoundedRaff Home.
12. Chưa triển khai hoặc deploy. Trước tiên phải inspect repository thực tế và xác minh giới hạn Native Plugin đối với nút Update và đường dẫn `/sleep.bmp`.

### Phân biệt hai bản file

- **Google Drive:** bản chính thức, thuộc tủ sách đã đăng ký.
- **Thẻ SD CrossPoint:** bản sao cục bộ tại `/sleep.bmp`, được tải từ Google Drive thông qua dịch vụ/API.

Nếu thiết bị mất file hoặc thay thẻ nhớ, người dùng có thể đồng bộ lại từ bản chính thức trong tủ sách.

---

## 1. Repository và trách nhiệm

### 1.1 Repo mới — `Zenkjt/tangthu-sleep-screen`

Repo này chịu trách nhiệm nghiệp vụ Sleep Screen:

- API cho Web UI và thiết bị.
- Xử lý upload ảnh tạm thời.
- Crop/fit, resize, grayscale, dithering và encode BMP.
- Render lịch/thông tin thành BMP.
- Preview BMP trước khi áp dụng.
- Xác thực yêu cầu và kiểm tra quyền đối với shelf/device.
- Gọi Apps Script bridge để ghi đè `sleep.bmp` vào đúng Google Drive shelf.
- Cung cấp API cho thiết bị lấy ảnh hiện hành.
- Quản lý trạng thái xử lý, lỗi và tính nhất quán giữa bản Drive và bản thiết bị.

Không mặc định dùng R2 làm kho lưu ảnh Sleep Screen. Không lưu ảnh nguồn lâu dài. Không tạo kho lịch sử BMP.

### 1.2 Repo hiện tại — `Zenkjt/tangthu-opds`

Chỉ thực hiện các thay đổi tích hợp tối thiểu:

- Thêm mục **Hình nền ngủ** vào Tàng Thư Web.
- Cho phép chọn một tủ sách mà người dùng có quyền quản lý.
- Gọi API của repo Sleep Screen.
- Hiển thị bước cấu hình, upload/generate, preview, xác nhận áp dụng và trạng thái cập nhật.
- Cấp/trao đổi thông tin tích hợp cần thiết theo auth architecture sau khi inspect.

Không chuyển logic xử lý BMP vào repo này. Không làm thay đổi OPDS, quét Drive, snapshot, catalog hoặc các luồng đang chạy.

### 1.3 Apps Script trong `tangthu-opds`

Bổ sung action chuyên biệt, dự kiến tên `sleep_screen`, để:

- Xác thực `TANGTHU_UPLOAD_TOKEN` hoặc cơ chế service-to-service được chốt sau inspect.
- Đối chiếu `folder_id` với `root_folder_id` của một shelf đang hoạt động trong `branches.json`.
- Chỉ cho phép ghi đúng file `sleep.bmp` vào thư mục gốc của shelf hợp lệ.
- Kiểm tra MIME `image/bmp`, base64/payload và giới hạn dung lượng.
- Nếu file đã tồn tại: cập nhật nội dung file hiện tại, ưu tiên giữ nguyên Google Drive file ID.
- Nếu chưa tồn tại: tạo file `sleep.bmp` trong thư mục gốc của shelf.
- Không cho phép client truyền path tùy ý hoặc ghi file tùy ý.

Action này là API riêng, không mở rộng allowlist của các action EPUB/cache hiện tại.

### 1.4 CrossPoint Native Plugin

Plugin chỉ chịu trách nhiệm:

- Được cài vào CrossPoint theo cơ chế native plugin.
- Nhận diện registration/device và shelf tương ứng.
- Người dùng chủ động chọn **Update**.
- Gọi API lấy BMP hiện hành.
- Ghi BMP vào `/sleep.bmp` trên SD.
- Báo trạng thái thành công/thất bại rõ ràng.

Không xử lý ảnh trên thiết bị. Không lưu ảnh gốc. Không thay đổi sleep lifecycle.

**Điểm chặn kỹ thuật:** source CrossPoint đã khảo sát cho thấy native plugin declarative stock không có custom action/button tùy ý trong menu. Native Catalog download có giới hạn thư mục đích trong plugin directory; Event Download có thể ghi đường dẫn tuyệt đối như `/sleep.bmp`, nhưng chỉ được kích hoạt bởi firmware event, không phải nút Update thủ công. Vì vậy khả năng đáp ứng đồng thời “nút Update thủ công” và “ghi `/sleep.bmp`” chưa được chứng minh. Phải xác minh trước khi thiết kế plugin cuối cùng. Không được âm thầm thay yêu cầu bằng `sleep.enter` hoặc một event tự động.

---

## 2. Học tập từ các repo hiện có

Không sao chép nguyên xi toàn bộ code. Tái sử dụng các pattern đã được chứng minh, sau khi đọc lại source hiện tại.

| Repo/thành phần | Pattern cần học | Cách áp dụng |
|---|---|---|
| `Zenkjt/tangthu-opds` | `branches.json`, shelf ID, `root_folder_id`, trạng thái enabled | Xác định shelf hợp lệ và thư mục Drive đích |
| `apps-script/Code.gs` — `upload_epub` | Token validation, shelf validation, Drive create/update | Học cách cập nhật file Drive và giữ file ID |
| `apps-script/StoryCache.gs` — `story_cache` | Action riêng, xác thực, giới hạn path, read/write | Dùng làm mẫu thiết kế action `sleep_screen` |
| `tangthu-news-crawler` | Gọi Apps Script bằng URL/token, truyền payload | Học service-to-service upload pattern |
| `tangthu-story-scraper/scripts/story_shelf_cache.py` | Client wrapper gọi Apps Script, xử lý lỗi | Học cách đóng gói bridge client |
| `tangthu-news-worker` | Worker API và điều phối | Học routing, validation và orchestration |
| `tangthu-story-scraper/worker` | API điều phối workflow Story | Học phân tách API và tác vụ xử lý |

### Giới hạn phải giữ

- `upload_epub` chỉ chấp nhận các tên EPUB được allowlist (`0neNews.epub`, `0neStory.epub`, `0neStoryTOC.epub`) và MIME EPUB. Không dùng action này để ghi BMP.
- `story_cache` chỉ chấp nhận các đường dẫn cache/state đã định nghĩa (`StoryState`, `ZtangthuCache/...`). Không ghi `sleep.bmp` qua action này.
- News Worker và Story Worker chủ yếu điều phối; các tác vụ Crawler/Scraper mới gọi Apps Script để ghi Drive.
- Tạo action `sleep_screen` độc lập, với allowlist hẹp và kiểm tra shelf tương tự các action hiện hữu.

---

## 3. UX Tàng Thư Web

Quy trình thiết lập tuần tự:

### Bước 1 — Chọn tủ sách

- Chỉ hiển thị shelf người dùng có quyền quản lý.
- Dùng shelf/branch ID ổn định, không dùng tên hiển thị làm định danh.
- Backend tự tra `root_folder_id` từ cấu hình đã xác thực; không tin `folder_id` do browser tự gửi mà không kiểm tra.
- Các bước sau chỉ mở khi shelf hợp lệ.

### Bước 2 — Chọn thiết bị / kích thước

Mục tiêu hỗ trợ:

- X3
- X4
- Picco
- Custom dimensions (nếu có yêu cầu và được xác minh khả năng hỗ trợ)

Phải xác minh resolution, orientation, BMP variant, bit depth, palette, dithering và giới hạn dung lượng từ source/spec hoặc thiết bị thật. Không tự đoán độ phân giải. Không mặc định X3/X4/Picco dùng cùng thông số.

Quan hệ shelf/device cần được xác minh: thiết kế mục tiêu cho phép một shelf có thể ghép nhiều thiết bị, mỗi thiết bị có registration riêng, nhưng không migration schema trước khi đối chiếu dữ liệu thực tế.

### Bước 3 — Chọn nội dung

Có hai nhánh:

#### 3A. Ảnh riêng

1. Upload ảnh nguồn tạm thời.
2. Crop/fit theo tỷ lệ target.
3. Resize và chuyển grayscale/monochrome.
4. Dithering theo target.
5. Encode BMP tương thích.
6. Preview đúng kích thước và cách hiển thị.
7. Người dùng xác nhận áp dụng.

**Chính sách file nguồn:** ảnh upload được xử lý tạm thời trong bộ nhớ hoặc vùng tạm có TTL ngắn nếu kỹ thuật bắt buộc; sau khi hoàn tất phải xóa. Không lưu ảnh gốc như tài sản lâu dài, không tạo thư viện ảnh nguồn.

Nếu người dùng muốn chỉnh crop hoặc thay đổi thông số trước khi áp dụng, có thể giữ dữ liệu tạm trong phiên xử lý; không được biến nó thành kho lưu ảnh gốc lâu dài.

#### 3B. Lịch và thông tin

Các trường cấu hình dự kiến:

- Ngày dương lịch.
- Ngày âm lịch.
- Thời tiết bật/tắt.
- Thành phố lấy thời tiết.
- Đếm ngược bật/tắt.
- Ngày đích và nhãn sự kiện.
- Thông tin sách đang đọc/tiến trình đọc nếu có nguồn dữ liệu hợp lệ.
- Thông tin chủ sở hữu/liên hệ tùy chọn.

Có preview trước khi áp dụng. Trường tắt không chiếm chỗ. Không hiển thị dữ liệu giả khi không có nguồn dữ liệu.

### Bước 4 — Preview và áp dụng

- Preview phải là BMP đã render thật, không chỉ là mockup HTML.
- Chỉ sau khi người dùng xác nhận mới ghi đè `sleep.bmp` trong Drive.
- Nếu render hoặc upload thất bại, không được làm hỏng bản `sleep.bmp` đang có.
- Khi ghi thành công, trả trạng thái và thời điểm cập nhật.
- Ảnh gốc upload không được giữ lại.

### Bước 5 — Cài plugin và cập nhật thiết bị

- Cung cấp gói plugin/registration phù hợp với thiết bị.
- Pairing/auth phải dùng credential riêng cho từng thiết bị, có thể thu hồi.
- Người dùng mở plugin và chủ động Update.
- Plugin tải ảnh hiện hành từ dịch vụ Sleep Screen và lưu `/sleep.bmp`.

Việc phát hành gói plugin và khả năng có nút Update phải theo kết quả xác minh firmware. Không tạo manifest giả định rằng native catalog có thể ghi root SD.

---

## 4. Quy tắc lưu trữ Google Drive — quyết định cốt lõi

### 4.1 Vị trí và tên file

Trong thư mục gốc của từng shelf đã đăng ký:

```text
Google Drive
└── <root_folder_id của shelf>
    └── sleep.bmp
```

Không tạo thư mục riêng nếu không có lý do kỹ thuật được phê duyệt. Không đổi tên file theo device ID hoặc timestamp.

### 4.2 Ghi đè

Quy trình cập nhật:

1. Worker nhận yêu cầu áp dụng từ Web UI.
2. Worker xác thực người dùng và shelf.
3. Worker render BMP hoàn chỉnh trong vùng tạm.
4. Worker gửi BMP đến Apps Script action `sleep_screen`.
5. Apps Script xác thực service token.
6. Apps Script xác nhận shelf đang hoạt động và lấy đúng `root_folder_id`.
7. Apps Script tìm `sleep.bmp` trong thư mục gốc:
   - Có file: update content của file đó, ưu tiên giữ file ID.
   - Chưa có: tạo file mới.
8. Chỉ báo thành công khi Drive update/create xác nhận thành công.
9. Xóa dữ liệu upload tạm sau khi xử lý xong.

### 4.3 An toàn khi ghi đè

Không xóa file cũ trước rồi mới tạo file mới. Ưu tiên update nội dung tại file ID hiện tại để giảm rủi ro mất bản đang dùng.

Nếu Drive API không thể update an toàn trong một thao tác, phải dùng chiến lược ghi tạm rồi thay thế có kiểm soát; không để trạng thái thành công khi file cũ đã mất nhưng file mới chưa tồn tại.

### 4.4 Một file chính thức

- Mỗi shelf có tối đa một `sleep.bmp` hiện hành ở thư mục gốc.
- Không lưu lịch sử version do ứng dụng tự tạo.
- Không lưu ảnh gốc upload.
- Không dùng R2 làm kho chính thức hoặc bản mirror lâu dài.
- Có thể dùng RAM hoặc temporary storage ngắn hạn trong quá trình render; phải xác định rõ TTL/cleanup nếu cần dùng storage ngoài bộ nhớ.

---

## 5. Kiến trúc tổng thể sau điều chỉnh

```text
TÀNG THƯ WEB — tangthu-opds
  ├── Sleep Screen UI
  ├── Chọn shelf / device
  ├── Upload ảnh hoặc cấu hình lịch
  ├── Preview
  └── Xác nhận áp dụng
           │ authenticated API
           ▼
REPO MỚI — tangthu-sleep-screen
  ├── API / validation / authorization
  ├── Image processing pipeline
  ├── Calendar & information renderer
  ├── BMP encoder
  ├── Device registration / pairing
  ├── Current-image service
  └── Apps Script bridge client
           │ service-to-service
           ▼
APPS SCRIPT — tangthu-opds
  └── action: sleep_screen
       ├── Validate service token
       ├── Validate active registered shelf
       ├── Resolve root_folder_id
       └── Create/update root-level sleep.bmp
           │
           ▼
GOOGLE DRIVE — SHELF ROOT
  └── sleep.bmp  (single current artifact)
           │ HTTPS authenticated fetch
           ▼
CROSSPOINT NATIVE PLUGIN
  ├── Device identity / pairing
  ├── Manual Update (must be proven feasible)
  └── Write /sleep.bmp to SD
```

### Không thuộc kiến trúc lưu trữ

- R2 không phải nơi lưu `sleep.bmp`.
- Không giữ ảnh nguồn upload.
- Không tạo các file `sleep-<timestamp>.bmp`.
- Không dùng `0neNews.epub` hoặc `0neStory.epub` làm container cho ảnh.
- Không ghi Sleep Screen vào `ZtangthuCache`.
- Không buộc CrossPoint truy cập Google Drive trực tiếp; thiết bị gọi service API, service đọc/stream nội dung từ Drive theo quyền đã xác thực.

---

## 6. Thiết kế API — nhóm chức năng, chưa phải contract

Repo mới dự kiến cần các nhóm endpoint:

### Web/API

- List shelves/devices mà user có quyền quản lý.
- Read/update Sleep Screen profile.
- Upload ảnh tạm thời.
- Render preview BMP.
- Apply BMP vào shelf.
- Read trạng thái file hiện hành và thời điểm cập nhật.
- Pair/revoke device registration.

### Apps Script bridge

Action dự kiến:

```json
{
  "action": "sleep_screen",
  "operation": "write",
  "token": "<service-token>",
  "shelf_id": "<registered-shelf-id>",
  "filename": "sleep.bmp",
  "mime_type": "image/bmp",
  "payload_base64": "<bmp-bytes>"
}
```

Đây chỉ là payload minh họa để thảo luận, chưa phải contract. Ưu tiên backend tự resolve `folder_id` từ `shelf_id` và `branches.json`; nếu Apps Script hiện tại chỉ nhận `folder_id`, cần xác thực chặt chẽ với cấu hình active shelf trước khi ghi.

### Device API

- Lấy metadata/status của ảnh hiện hành.
- Tải BMP hiện hành bằng credential riêng của device.
- Trả đúng MIME, content length và cache/version headers phù hợp.
- Không cho device truy cập shelf khác hoặc tải file tùy ý.

API contract cuối cùng chỉ chốt sau Pass 1 và sau khi xác minh khả năng request của Native Plugin.

---

## 7. Sleep Screen visual

### 7.1 Tổng thể

- Đơn sắc đen/trắng, phù hợp e-ink.
- Khung tổng bo góc theo mockup đã duyệt.
- Lịch là khu vực nổi bật.
- Bên dưới là hai cột: **ĐANG ĐỌC** (bìa sách) và **THÔNG TIN SÁCH** (tên sách, tác giả, tiến trình, số trang, thông tin chủ sở hữu nếu bật).
- Menu dưới cùng trong mockup là tham chiếu hình ảnh, không phải chức năng tương tác của ảnh sleep.

### 7.2 Weather và countdown header

Hai vùng cùng hàng phía trên lịch, không có đường phân cách dọc/ngang hoặc card phụ.

Mỗi bên tối đa hai dòng:

**Trái — thời tiết, căn trái**
- Dòng 1: icon thời tiết + thành phố.
- Dòng 2: nhiệt độ thấp–cao + độ ẩm.
- Ví dụ: `⛅ Hà Nội` / `26–33°C · 60%`.

**Phải — countdown, căn phải**
- Dòng 1: số ngày còn lại, nổi bật hơn.
- Dòng 2: nhãn sự kiện/ngày đích.
- Ví dụ: `52 ngày` / `đến Tết Âm lịch`.

Không để countdown lấn sang weather. Đo text theo pixel bằng font thực tế. Tối đa hai dòng; nếu không vừa thì rút gọn/cắt có kiểm soát, không sinh dòng thứ ba. Weather refresh theo ngày; lưu timestamp và không trình bày dữ liệu quá cũ như dữ liệu hiện thời.

### 7.3 Lịch chính

- Tháng phía trên.
- Số ngày dương lịch rất lớn.
- Thứ trong tuần bên dưới.
- Ngày âm lịch ở dòng cuối.

### 7.4 Reading/book panel

- Trái: bìa sách đang đọc nếu có.
- Phải: tiêu đề, tác giả, phần trăm, progress bar, trang hiện tại/tổng trang.
- Empty state khi không có dữ liệu.
- Không tự suy ra số trang nếu nguồn chỉ cung cấp progress basis points.

### 7.5 Owner

- Bật/tắt.
- Người dùng tự nhập và xác nhận.
- Không hardcode dữ liệu cá nhân mẫu.

Mockup tham chiếu đã có trong phiên trước; mockup chỉ là visual reference, không phải BMP production.

---

## 8. CrossPoint Native Plugin — ràng buộc và điểm phải xác minh

Nguồn đã khảo sát trước đó:

- Repository: `crosspoint-reader/crosspoint-reader`
- Branch: `develop`
- Commit tham chiếu: `66873570c11085af464adf5c60656d884a543e88`
- `docs/sd-plugins.md`
- `docs/plugin-events.md`
- `src/util/PluginEvents.cpp`
- `src/util/PluginEvents.h`
- `src/network/ProtectedPaths.h`
- `src/activities/plugins/PluginCatalogActivity.cpp`
- `src/activities/boot_sleep/SleepActivity.cpp`

### Những điểm đã ghi nhận

1. `/sleep.bmp` trên SD root được SleepActivity ưu tiên đọc nếu tồn tại và hợp lệ.
2. Event Download có thể dùng destination tuyệt đối như `/sleep.bmp`, qua protected path validation.
3. Event Download được kích hoạt bởi firmware event, không phải một custom button tùy ý.
4. Native Catalog download bị giới hạn trong thư mục plugin; không được giả định `dest_dir: "/"` sẽ ghi được root SD.
5. `sleep.enter` là một event có thể trigger download nhưng không phù hợp với yêu cầu cập nhật thủ công và có thể tác động Wi-Fi/pin.
6. Event Download có giới hạn payload theo source đã xem; cần kiểm tra lại giới hạn ở commit hiện hành.
7. Native plugin declarative stock chưa chứng minh có custom action/button “Update”.

### Điều kiện bắt buộc trước khi implement plugin

Phải tạo một proof-of-concept tối thiểu để chứng minh:

- Plugin có thể hiển thị thao tác Update chủ động.
- Thao tác đó gọi API theo auth riêng của device.
- Response BMP được ghi đúng vào `/sleep.bmp` ở root SD.
- File được thay thế an toàn, không để file hỏng nếu download thất bại.
- Không cần sửa sleep lifecycle.

Nếu stock native plugin không đáp ứng đủ, báo cáo rõ hai khả năng:
- Một thay đổi firmware generic, nhỏ, có API/action extension rõ ràng; hoặc
- Điều chỉnh UX/luồng kỹ thuật chỉ khi người dùng chấp thuận.

Không tự chọn giải pháp tự động bằng `sleep.enter`. Không sửa firmware trước khi có phê duyệt riêng.

---

## 9. Bảo mật và quyền truy cập

- Web UI xác thực người dùng bằng cơ chế Tàng Thư hiện có.
- Backend xác định user được phép quản lý shelf nào.
- Không tin `folder_id` do browser cung cấp.
- Apps Script xác minh service token và active shelf.
- Action chỉ ghi file `sleep.bmp` đúng thư mục gốc.
- Không nhận path tùy ý.
- Device có credential riêng, không dùng `TANGTHU_UPLOAD_TOKEN`.
- `device_id` không phải secret.
- Pairing dùng mã một lần hoặc quy trình tương đương; credential có thể revoke/rotate.
- Worker xác minh device-shelf association trước khi trả BMP.
- Không nhúng secret quản trị chung vào `device.json`.
- Không log token, ảnh gốc hoặc dữ liệu cá nhân không cần thiết.

---

## 10. Kế hoạch triển khai

### Pass 1 — Inspect only

**Không chỉnh sửa, commit hoặc deploy.**

1. Kiểm tra trạng thái hiện tại của `Zenkjt/tangthu-opds`.
2. Kiểm tra chính xác source Worker `tangthu-storage-api`, router, config và deployment.
3. Kiểm tra Apps Script `Code.gs`, `StoryCache.gs`, `branches.json`, token handling và Drive API update pattern.
4. Kiểm tra Tàng Thư Web UI: auth, shelf selection, routing, build/deploy.
5. Kiểm tra repo News Crawler, Story Scraper, News Worker và Story Worker để tái sử dụng đúng pattern.
6. Xác minh API/Worker mới có thể gọi Apps Script an toàn; quyết định runtime và hosting cho repo mới.
7. Re-inspect CrossPoint source ở commit/branch hiện hành, không chỉ dựa vào commit tham chiếu cũ.
8. Làm proof-of-concept Native Plugin cho manual Update + root `/sleep.bmp`.
9. Kiểm tra kích thước X3/X4/Picco và BMP requirements.
10. Báo cáo file sẽ thêm/sửa ở từng repo, data model, API contract và rủi ro.

**Output Pass 1:** báo cáo inspect, sơ đồ luồng cuối, danh sách file chính xác, các điểm cần quyết định. Không sửa code.

### Pass 2 — Design

- Chốt schema shelf/profile/device.
- Chốt pairing/auth.
- Chốt Apps Script `sleep_screen` contract.
- Chốt upload tạm và cleanup.
- Chốt quy trình atomic/safe overwrite.
- Chốt BMP format theo target.
- Chốt device fetch API.
- Chốt manual Update sau proof-of-concept.
- Chốt test matrix và rollback.

### Pass 3 — Implement incrementally

Thứ tự đề xuất:

1. Apps Script action `sleep_screen` và test ghi/ghi đè `sleep.bmp` trên test shelf.
2. Repo mới: Apps Script bridge client + API cơ bản.
3. BMP pipeline và preview.
4. Calendar/information renderer.
5. Device registration/pairing và image fetch API.
6. Tích hợp UI vào `tangthu-opds`.
7. Native Plugin sau khi proof-of-concept đạt yêu cầu.

Mỗi phần có test và review trước khi chuyển phần tiếp theo.

### Pass 4 — Test

- Shelf validation: active/inactive, sai shelf, user không có quyền.
- Drive: tạo file mới, ghi đè file cũ, giữ file ID, xác minh nội dung.
- Không tạo file trùng tên.
- Không làm mất file cũ nếu render/upload lỗi.
- Upload ảnh: định dạng sai, file quá lớn, ảnh rất rộng/cao, alpha, grayscale, ảnh có EXIF.
- Xác minh ảnh gốc không còn sau xử lý.
- BMP: dimensions, bit depth, palette, orientation, row padding, byte size.
- X3/X4/Picco trên simulator và thiết bị thật.
- Device auth, revoke, sai shelf.
- Download bị ngắt giữa chừng; file `/sleep.bmp` cũ phải còn nguyên.
- Test OPDS, Drive sync, EPUB upload và Story Cache không regression.
- Chỉ deploy production sau xác nhận.

---

## 11. Acceptance criteria

Chức năng chỉ được coi là hoàn thành khi:

1. Người dùng chọn được shelf hợp lệ trong Tàng Thư.
2. Người dùng upload ảnh hoặc cấu hình màn lịch/thông tin.
3. Ảnh được xử lý và preview đúng target.
4. Ảnh gốc upload không được lưu lâu dài.
5. Khi xác nhận, đúng một file `sleep.bmp` được tạo hoặc ghi đè trong thư mục gốc Google Drive của shelf.
6. File cũ không bị mất nếu xử lý hoặc ghi file mới thất bại.
7. Không có file BMP theo timestamp hoặc bản sao không cần thiết.
8. Device chỉ tải được ảnh của shelf đã pair.
9. Người dùng có thao tác Update chủ động trong plugin — hoặc có một phương án thay thế đã được người dùng chấp thuận rõ ràng.
10. Ảnh được ghi đúng `/sleep.bmp` trên SD.
11. Sleep lifecycle và RoundedRaff Home không bị thay đổi.
12. Các chức năng Tàng Thư hiện hữu không bị regression.

---

## 12. Quy tắc bàn giao cho Codex / người triển khai

- Đọc handoff này và inspect source hiện tại trước khi sửa.
- Không coi tên file, endpoint hoặc schema minh họa là contract đã tồn tại.
- Không tự suy diễn thông số màn hình hoặc BMP.
- Không mở rộng quyền Apps Script ngoài allowlist đã nêu.
- Không dùng R2 làm kho lưu `sleep.bmp`.
- Không lưu ảnh gốc upload.
- Không thay đổi firmware hoặc sleep lifecycle nếu chưa được duyệt.
- Không sửa các file ngoài phạm vi đã thống nhất.
- Khi bàn giao code, **chỉ gửi các file mới/thay đổi**, không gửi lại cả repository.
- Nêu rõ từng file, lý do thay đổi, test đã chạy và kết quả.
- Không commit/deploy nếu chưa có yêu cầu hoặc xác nhận rõ ràng.

**Trạng thái cuối (cập nhật 2026-12-09):** Mỗi shelf có một `sleep.bmp` duy nhất trong Google Drive. Người dùng chỉ nhập số tủ; backend resolve `root_folder_id` từ `branches.json`, kiểm tra quyền ghi thực tế, tạo file mẫu từ asset repo nếu chưa có và ghi nhận File ID. Các lần cập nhật ghi đè file hiện tại, giữ nguyên File ID. Native Catalog đã được xác minh có thể tải `sleep.bmp` về SD root. Bước tiếp theo là hoàn tất các kiểm tra kỹ thuật còn thiếu và lập API contract/file plan trước khi code.


---

# AMENDMENT — Two-layer Sleep Screen rendering: Daily Base + Reading Overlay

**Ngày chốt:** 2026-12-11  
**Ưu tiên:** Đây là quyết định kiến trúc mới nhất cho pipeline render. Nếu mô tả render một lượt toàn màn hình ở các phần cũ mâu thuẫn với amendment này, áp dụng kiến trúc hai lớp dưới đây. Các quyết định về nơi lưu `sleep.bmp`, metadata R2, shelf và CrossPoint vẫn giữ nguyên.

## 1. Quyết định

Sleep Screen sử dụng kiến trúc **render hai lớp** để tránh render lại các thành phần ít thay đổi mỗi khi thiết bị yêu cầu ảnh mới:

1. **Daily Base** — lớp nền được tạo trước, tối đa một lần mỗi ngày cho từng cấu hình/profile phù hợp.
2. **Reading Overlay** — lớp nội dung sách đang đọc, được dựng khi plugin/device yêu cầu cập nhật.
3. **Final BMP** — dịch vụ ghép hai lớp thành ảnh hoàn chỉnh, sau đó trả về cho luồng phân phối hiện tại.

Đây là tách biệt theo vùng nội dung và chu kỳ cập nhật, không phải tạo hai file BMP chính thức trên Google Drive.

## 2. Daily Base — render trước

Daily Base chứa các thành phần có chu kỳ cập nhật theo ngày hoặc ít thay đổi trong ngày:

- Lịch dương và lịch âm.
- Thời tiết.
- Đếm ngược sự kiện.
- Note.
- Khung, đường viền, tiêu đề panel và các thành phần bố cục cố định.
- Nền/placeholder đúng vị trí của vùng Reading Overlay.

Daily Base được render trước theo lịch ngày, sau khi dữ liệu ngày (lịch, thời tiết, countdown, note) sẵn sàng. Cache phải phân biệt ít nhất theo:
- Ngày địa phương của shelf/device (không mặc định UTC).
- Device profile: width, height, bit depth, palette/orientation và các tham số render liên quan.
- Phiên bản layout/template và cấu hình nội dung ảnh hưởng đến kết quả.

Nếu cache còn hợp lệ thì tái sử dụng, không render lại. Nếu dữ liệu nền thay đổi đáng kể trong ngày hoặc template/profile thay đổi, phải invalidation/rebuild theo cache key; không dùng ảnh nền cũ như dữ liệu mới.

Daily Base là artefact cache nội bộ của dịch vụ Sleep Screen, không phải bản chính thức và không lưu trong Google Drive shelf. Không tạo file `daily-base.bmp` trên SD hoặc trong root shelf.

## 3. Reading Overlay — render theo yêu cầu

Reading Overlay chỉ chứa vùng động của hai panel sách:

- Ảnh bìa sách đang đọc.
- Tên sách.
- Tác giả.
- Tiến trình đọc (%).
- Trang hiện tại / tổng số trang.
- Empty/default-cover state khi thiếu dữ liệu.

Khi plugin/device yêu cầu ảnh hiện hành:

1. Xác thực device và shelf association.
2. Đọc trạng thái sách đang đọc và tiến trình từ nguồn dữ liệu đọc đáng tin cậy.
3. Dùng Drive file ID (hoặc định danh ổn định đã được xác minh) để tra metadata catalogue theo snapshot generation hiện hành.
4. Đọc cover object từ R2 theo JSON envelope `tangthu-binary-base64-v1`, giải mã Base64 và tạo Blob đúng MIME.
5. Render phần Reading Overlay ở đúng tọa độ/kích thước đã định nghĩa trong layout/profile.

Không tải hoặc giải nén EPUB trên thiết bị. Không để CrossPoint xử lý metadata hay ảnh bìa.

## 4. Ghép ảnh và encode BMP

Dịch vụ `tangthu-sleep-screen` thực hiện compositing:

1. Nạp Daily Base đã cache.
2. Render Reading Overlay vào đúng vùng pixel được dành riêng.
3. Ghép overlay lên base để tạo final frame.
4. Xuất BMP theo đúng device profile.
5. Trả BMP hoàn chỉnh cho luồng cập nhật thiết bị hiện có.

**Tối ưu quan trọng:** không lượng tử hóa/dither lại toàn bộ 480 × 800 pixel nếu Daily Base đã được tạo ở dạng pixel cuối cùng phù hợp với profile. Giữ nguyên pixel đã xử lý của vùng tĩnh; chỉ xử lý/quantize vùng động rồi ghép theo cùng palette/profile. Phải bảo đảm ranh giới vùng ghép, palette, orientation, bit depth và row stride nhất quán để BMP cuối cùng hợp lệ.

Có thể cache Daily Base ở dạng pixel buffer đã quantize hoặc dạng trung gian tương đương nếu điều đó giúp compositing chính xác và tránh encode/decode BMP không cần thiết. Định dạng cache nội bộ là chi tiết triển khai, không phải API contract công khai.

## 5. Lưu trữ và phân phối — không thay đổi

- Google Drive shelf vẫn chỉ có một file chính thức `sleep.bmp`.
- Final BMP được tạo khi có yêu cầu cập nhật/áp dụng theo flow đã chốt; chỉ final artifact mới được ghi vào `sleep.bmp` theo quy tắc safe overwrite hiện hành.
- Daily Base và Reading Overlay không trở thành file chính thức, không tạo lịch sử BMP và không ghi vào Google Drive shelf.
- R2 tiếp tục chỉ giữ metadata catalogue và cover objects theo generation; không dùng R2 làm nơi lưu `sleep.bmp`.
- CrossPoint plugin chỉ tải/ghi final `sleep.bmp` vào `/sleep.bmp`; không nhận các lớp trung gian.

## 6. Hành vi lỗi và fallback

- Nếu Daily Base cache hợp lệ: tiếp tục sử dụng.
- Nếu Daily Base chưa tồn tại hoặc hết hạn: tạo mới trước khi ghép.
- Nếu không lấy được trạng thái đọc hoặc metadata/cover: vẫn tạo final BMP từ Daily Base với empty/default reading state; không làm hỏng phần lịch/thời tiết/note.
- Nếu cover không tải/giải mã được: dùng default cover hiện có.
- Nếu quá trình ghép/encode thất bại: không ghi đè `sleep.bmp` hiện hành; giữ nguyên bản Drive và bản SD cũ.
- Chỉ báo thành công sau khi final BMP được tạo và bước lưu/phân phối tương ứng xác nhận thành công.

## 7. Mục tiêu hiệu năng và cách đo

Mục tiêu kiến trúc là giảm công việc lặp lại khi plugin yêu cầu cập nhật, không tuyên bố trước một tỷ lệ tăng tốc cụ thể.

Trước/sau khi triển khai phải đo riêng:
- Thời gian tạo Daily Base (cache miss).
- Thời gian đọc cache Daily Base (cache hit).
- Thời gian đọc metadata và cover từ R2.
- Thời gian giải mã ảnh bìa.
- Thời gian render/quantize Reading Overlay.
- Thời gian compositing.
- Thời gian encode final BMP.
- Tổng latency từ request của plugin đến khi nhận final BMP.

So sánh với baseline render toàn màn hình hiện tại trên cùng runtime, device profile và dữ liệu đầu vào. Chỉ kết luận có tăng tốc sau khi có số đo thực tế.

## 8. Thay đổi vào kế hoạch triển khai

Bổ sung/điều chỉnh thứ tự triển khai:

1. Giữ nguyên renderer hiện tại làm baseline và ghi benchmark theo từng công đoạn.
2. Tách layout thành vùng Daily Base và vùng Reading Overlay bằng tọa độ/layout contract dùng chung.
3. Xây Daily Base renderer và cache key/invalidation.
4. Xây Reading Overlay renderer, dùng metadata consumer và trạng thái đọc.
5. Xây pixel compositing theo cùng palette/profile; tránh full-frame dithering khi cache base đã quantize.
6. Tạo final BMP và kiểm tra byte-level/profile correctness.
7. Benchmark cache hit/cache miss và so sánh với baseline.
8. Chỉ sau khi test đạt mới nối vào API/device flow và safe overwrite `sleep.bmp`.

## 9. Acceptance criteria bổ sung

- Daily Base được tạo trước và tái sử dụng khi cache key còn hợp lệ.
- Thay đổi ngày, dữ liệu nền, layout version hoặc device profile làm cache được invalidated đúng.
- Reading Overlay chỉ vẽ trong vùng động, không làm thay đổi pixel vùng Daily Base.
- Ghép hai lớp không tạo seam, lệch tọa độ, sai palette, sai orientation hoặc sai BMP stride.
- Khi metadata/cover/trạng thái đọc lỗi, phần nền vẫn render được với empty/default reading state.
- Khi compositing/encode thất bại, bản `sleep.bmp` hiện hành không bị ghi đè.
- Có benchmark so sánh với renderer toàn màn hình; báo cáo số đo thực tế, không suy đoán mức tăng tốc.

**Trạng thái:** Kiến trúc hai lớp đã được người dùng chốt. Chưa triển khai code; cần benchmark baseline và thiết kế contract/layout vùng tĩnh–động trước khi sửa renderer.
