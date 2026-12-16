# SpaceBooth

SpaceBooth là ứng dụng photobooth chạy trên trình duyệt: khách tạo dáng trước webcam, điều khiển giao diện bằng cử chỉ tay, thêm sticker AR lên khuôn mặt, chụp và ghép ảnh thành dải ảnh để tải qua mã QR. Người dùng cũng có thể thao tác bằng chuột.
Ứng dụng gồm giao diện React/Vite và một workspace computer vision độc lập với React. Nhận diện và xử lý ảnh trực tiếp trong trình duyệt bằng MediaPipe; ảnh chỉ được tải lên dịch vụ lưu trữ khi người dùng lưu album.
## Mục lục
- [Tính năng](#tính-năng)
- [Kiến trúc](#kiến-trúc)
- [Cấu trúc dự án](#cấu-trúc-dự-án)
- [Yêu cầu](#yêu-cầu)
- [Cài đặt và chạy](#cài-đặt-và-chạy)
- [Cách sử dụng](#cách-sử-dụng)
- [Lưu trữ ảnh và cấu hình dịch vụ](#lưu-trữ-ảnh-và-cấu-hình-dịch-vụ)
- [Cấu hình và chế độ debug](#cấu-hình-và-chế-độ-debug)
- [Kiểm thử và build](#kiểm-thử-và-build)
- [Triển khai](#triển-khai)
- [Xử lý sự cố](#xử-lý-sự-cố)
- [Quyền riêng tư và giới hạn](#quyền-riêng-tư-và-giới-hạn)
## Tính năng
- Điều khiển photobooth bằng con trỏ tay, giữ cử chỉ để chọn nút, hoặc thao tác bằng chuột.
- Nhận diện tay, khuôn mặt và tư thế để theo dõi người điều khiển; hỗ trợ cảnh có nhiều người.
- Gắn sticker và hiệu ứng khuôn mặt theo landmark; hỗ trợ chọn mặt bằng chuột khi cần.
- Chụp tối đa 5 ảnh trong một lượt, xem lại, chọn ảnh, chỉnh sticker trên ảnh và ghép thành dải ảnh với nhiều mẫu khung.
- Lưu dải ảnh lên Cloudinary, lưu metadata lên Firestore, hiển thị QR để mở ảnh trên điện thoại.
- Xem tối đa 20 album gần nhất; session hết hạn sau 7 ngày và được dọn dẹp khi ứng dụng được mở.
- Có trang playground riêng cho CV module, chế độ giả lập chuột/bàn phím và công cụ đo/debug.
## Kiến trúc
```mermaid
flowchart LR
    Visitor[Khách sử dụng] --> Browser
    subgraph Browser[Trình duyệt]
        Webcam[Webcam / MediaDevices] --> Stage[CameraStage]
        Stage --> CV[CvEngine]
        CV --> MP[MediaPipe Tasks Vision<br/>Gesture · Face · Pose]
        MP --> Tracking[Tracking & ownership<br/>lọc con trỏ · cử chỉ]
        Tracking --> Events[Sự kiện CV]
        Events --> Booth[BoothPage / React UI]
        Booth --> Stickers[Sticker AR & hiệu ứng]
        Stage --> Capture[Chụp ảnh & xem lại]
        Capture --> Compose[Chỉnh ảnh & ghép dải ảnh]
        Compose --> Upload[Upload khi lưu]
    end
    Upload --> Cloudinary[Cloudinary<br/>tệp ảnh]
    Upload --> Firestore[Firebase Firestore<br/>metadata session & URL]
    Firestore --> Gallery[Album gần đây]
    Cloudinary --> QR[Mã QR / URL ảnh]
    QR --> Visitor
```
### Luồng xử lý
1. `useWebcam` xin quyền webcam và phát video trong `CameraStage`.
2. `CvEngine` đọc frame mới, chạy Gesture Recognizer và Face Landmarker; Pose Landmarker hỗ trợ liên kết tay với cơ thể/khuôn mặt. Các tracker duy trì ID qua nhiều frame.
3. Bộ điều khiển xác nhận quyền bằng cử chỉ bàn tay mở; bộ lọc con trỏ, nhận diện trỏ/gắp và ownership phát sự kiện cho giao diện.
4. React hiển thị camera, sticker và overlay; thao tác chụp có thể bắt đầu bằng nút hoặc cử chỉ chữ V.
5. Ảnh đã chọn được chỉnh sửa/ghép trong trình duyệt. Khi lưu, ứng dụng tải dải ảnh lên Cloudinary, ghi URL và metadata vào Firestore, sau đó hiển thị QR.
CV module có API sự kiện, không phụ thuộc React. Giao diện tích hợp module qua package workspace `spacebooth-cv`; playground CV chạy độc lập và không phải server phụ trợ của ứng dụng.
## Cấu trúc dự án
```text
SpaceBooth/
├── frontend/                   # Ứng dụng photobooth React + Vite
│   ├── public/
│   │   ├── frames/             # Tài nguyên khung ảnh
│   │   ├── stickers/           # Tài nguyên sticker
│   │   └── mediapipe/          # WASM/model được tạo bởi setup-assets
│   └── src/
│       ├── components/         # Camera, giao diện, sticker, xem/chỉnh ảnh
│       ├── config/             # Cấu hình camera và debug
│       ├── hooks/              # Webcam, sticker, tương tác
│       ├── pages/BoothPage.jsx # Trang photobooth chính
│       ├── utils/              # Render sticker, khung và dải ảnh
│       └── firebase.js         # Tích hợp Cloudinary và Firestore
├── cv-module/                  # Workspace CV TypeScript, độc lập React
│   ├── scripts/setup-assets.mjs
│   └── src/
│       ├── cv/                 # Engine, ownership, tracking, cử chỉ, cursor
│       ├── core/vision/        # Xử lý ROI và chất lượng đầu vào
│       └── debug/              # Overlay chẩn đoán
├── docs/                       # Ghi chú thiết kế và tuning
├── package.json                # Scripts/workspaces ở root
└── package-lock.json
```
**Các thành phần chính**
| Thành phần | Trách nhiệm |
| --- | --- |
| `frontend/src/pages/BoothPage.jsx` | Điều phối giao diện photobooth, panel, con trỏ, chọn sticker và trạng thái tương tác. |
| `frontend/src/components/camera/CameraStage.jsx` | Mở luồng CV, render camera/sticker, countdown, chụp ảnh và luồng lưu. |
| `frontend/src/components/camera/CaptureScreen.jsx` | Xem ảnh, chọn ảnh, chỉnh sticker, chọn khung và xem trước dải ảnh. |
| `frontend/src/hooks/useWebcam.js` / `useStickers.js` | Quản lý webcam và trạng thái/render sticker. |
| `cv-module/src/cv/engine.ts` | Pipeline MediaPipe, tracking, controller, con trỏ và phát sự kiện CV. |
| `cv-module/src/cv/ownership.ts` | Ghép tay với người/khuôn mặt, giữ quyền điều khiển và xử lý mất tracking. |
| `cv-module/src/utils` và `frontend/src/utils` | Hình học sticker, hiệu ứng, khung ảnh và ghép dải ảnh. |
| `frontend/src/firebase.js` | Upload ảnh Cloudinary; đọc/ghi/xóa metadata session Firestore. |
## Yêu cầu
- Node.js `20.19+` hoặc `22.12+`; npm đi kèm Node.js.
- Trình duyệt hiện đại hỗ trợ `getUserMedia`, WebAssembly và quyền truy cập webcam.
- Webcam và quyền camera của trình duyệt.
- Kết nối Internet trong lần cài đặt đầu để tải các model MediaPipe nếu model chưa có sẵn.
- Firebase Firestore và Cloudinary đã được cấu hình nếu muốn lưu album.
## Cài đặt và chạy
Chạy tại thư mục gốc repository:
```bash
npm ci
npm run dev
```
Mở URL Vite hiển thị trong terminal (thường là `http://localhost:5173`) và cho phép truy cập webcam. `npm ci` cài cả hai workspace; script `postinstall` của CV module sao chép MediaPipe WASM và tải model vào `cv-module/public/mediapipe`, sau đó đồng bộ sang `frontend/public/mediapipe`.

Nếu lần cài đặt diễn ra khi offline hoặc model chưa được tải, kết nối Internet rồi chạy:
```bash
npm run setup
```
Khởi động lại dev server sau khi setup. Với ứng dụng tích hợp, chỉ cần `npm run dev` ở root. Playground CV độc lập có thể chạy bằng:
```bash
npm run dev:cv
```
Playground này dùng để thử engine/mock riêng, không cần chạy cùng ứng dụng photobooth.

## Cách sử dụng
1. Mở ứng dụng và cấp quyền camera; giữ mặt, vai và tay trong khung hình.
2. Giữ bàn tay mở khoảng **750 ms** để nhận quyền điều khiển lần đầu. Trong cùng phiên, thời gian nhận lại quyền mặc định là **400 ms**; khi phiên đã idle quá 30 giây, lần nhận tiếp theo cần thời gian ban đầu.
3. Trỏ và giữ trên sticker để gắn sticker lên khuôn mặt đã xác nhận. Nếu có nhiều mặt, có thể bấm chọn mặt bằng chuột trước.
4. Chụp bằng nút trên giao diện hoặc giữ chữ V khoảng **800 ms** để bắt đầu countdown **8 giây**. Có thể chụp tối đa 5 ảnh trong một lượt.
5. Chọn ảnh muốn dùng, xem/chỉnh ảnh, chọn mẫu dải ảnh rồi lưu. Quét QR để mở ảnh đã lưu trên điện thoại.

**Thời gian giữ con trỏ trên nút**
| Thao tác | Thời gian |
| --- | ---: |
| Gắn sticker live | 500 ms sau 60 ms ổn định |
| Nút thông thường | 600 ms |
| Mở preview, tiếp tục, lưu, mở ảnh đã lưu hoặc bắt đầu lượt mới | 900 ms |
| Quay lại, xóa ảnh, xác nhận xóa hoặc gỡ sticker | 1.300 ms |

Cursor và hit-test dùng cùng tọa độ đã làm mượt. Các thời gian trên áp dụng cho điều khiển bằng con trỏ; chuột vẫn có thể dùng trực tiếp.
## Lưu trữ ảnh và cấu hình dịch vụ
- **Cloudinary** lưu tệp ảnh; frontend upload trực tiếp bằng unsigned upload preset.
- **Firestore**, collection `sessions`, lưu `sessionId`, URL ảnh, trạng thái và thời điểm tạo/hết hạn.
- Album hiển thị tối đa 20 session mới nhất còn hạn. Dọn dẹp session quá hạn được gọi khi mở ứng dụng; đây là xóa lazy ở phía client, không phải lịch tác vụ chạy nền.
- Ảnh webcam được xử lý trong trình duyệt. Ảnh/dải ảnh chỉ được upload khi người dùng chọn lưu.
- Thông tin Firebase client và Cloudinary cloud name/upload preset hiện được khai báo trong `frontend/src/firebase.js`; mã frontend không đọc biến môi trường cho các giá trị này. Khi triển khai project/service khác, cập nhật cấu hình tại đó. Đây là cấu hình client có thể quan sát từ trình duyệt, **không** dùng nó làm cơ chế bảo vệ dữ liệu: hãy giới hạn Firestore Security Rules, quyền đọc/ghi collection và Cloudinary unsigned upload preset theo nhu cầu triển khai. Không đặt service-account key hoặc secret quản trị vào frontend.

Thông tin Firebase client và Cloudinary cloud name/upload preset hiện được khai báo trong `frontend/src/firebase.js`; mã frontend không đọc biến môi trường cho các giá trị này. Khi triển khai project/service khác, cập nhật cấu hình tại đó. Đây là cấu hình client có thể quan sát từ trình duyệt, **không** dùng nó làm cơ chế bảo vệ dữ liệu: hãy giới hạn Firestore Security Rules, quyền đọc/ghi collection và Cloudinary unsigned upload preset theo nhu cầu triển khai. Không đặt service-account key hoặc secret quản trị vào frontend.
## Cấu hình và chế độ debug
### Tham số CV
`DEFAULT_ENGINE` được định nghĩa tại `cv-module/src/cv/engine.ts`. Các cấu hình thường cần tuning gồm:
| Tham số | Mặc định | Ý nghĩa |
| --- | ---: | --- |
| `controller.dwellMs` | 750 ms | Thời gian bàn tay mở để nhận quyền lần đầu. |
| `controller.reacquireDwellMs` | 400 ms | Thời gian nhận lại quyền trong phiên. |
| `controller.captureHoldMs` | 800 ms | Thời gian giữ chữ V để bắt đầu chụp. |
| `controller.countdownMs` | 8.000 ms | Thời gian countdown. |
| `controller.lostTimeoutMs` | 2.000 ms | Ngưỡng mất dấu trước khi nhả quyền. |
| `numHands` / `numFaces` / `numPoses` | 4 / 6 / 4 | Giới hạn đối tượng cho các task nhận diện. |
| `poseIntervalMs` | 100 ms | Chu kỳ chạy pose (tối đa khoảng 10 lần/giây). |
| `interactionBox` | 0.15–0.85 × 0.1–0.8 | Vùng camera ánh xạ sang toàn màn hình. |
Khi có sticker, Face Landmarker chạy theo frame được xử lý; Pose Landmarker được giới hạn tần suất và có thể bỏ qua khi không cần liên kết ownership. Nếu Pose model không khả dụng, chụp ảnh và chọn mặt bằng chuột vẫn có thể dùng; sticker điều khiển bằng cử chỉ có thể không hoạt động.
### Query flags
Frontend đọc các tham số sau từ URL (ví dụ `http://localhost:5173/?debug=true`):
| Tham số | Tác dụng |
| --- | --- |
| `quality=true` | Bật cấu hình ưu tiên chất lượng đầu vào/camera. |
| `ownership=true` | Bật chế độ ổn định ownership legacy khi `commitTracking=false`. |
| `commitTracking=true` | Dùng kiến trúc commit-once-then-track; đang bật mặc định. |
| `metrics=true` | Ghi metrics ownership vào browser console. |
| `debug=true` | Bật debug camera/CV theo cấu hình `frontend/src/config/visionDebug.js`. |
Ví dụ so sánh ba chế độ ownership:
| Chế độ | Query |
| --- | --- |
| Commit tracking (mặc định) | `?commitTracking=true&ownership=true&debug=true&metrics=true` |
| Legacy, bật ổn định ownership | `?commitTracking=false&ownership=true&debug=true&metrics=true` |
| Legacy, tắt ổn định ownership | `?commitTracking=false&ownership=false&debug=true&metrics=true` |
Khi `commitTracking=true`, các buffer legacy không được dùng dù `ownership=true`. Metrics ownership có prefix `[SpaceBooth ownership]`; xem thêm [camera tuning và acceptance checks](docs/active-zone-ownership.md). Trong giao diện camera, phím **D** bật/tắt ghi/chẩn đoán CV; **Shift+D** bật/tắt sticker HUD.
Các ngưỡng ownership và dữ liệu debug có trong `EngineConfig.ownership`, `cv-module/src/cv/ownership.ts` và `frontend/src/config/visionDebug.js`. Quan hệ tay–mặt dựa trên hình học/landmark, không phải nhận diện danh tính sinh trắc học; cảnh mơ hồ có thể bị từ chối để tránh gắn nhầm sticker.
## Kiểm thử và build
```bash
# Build ứng dụng: type-check CV module, sau đó build frontend
npm run build
# Test frontend
npm --workspace frontend test
# Lint frontend
npm --workspace frontend run lint
# Test CV module
npm --workspace cv-module test
# Chạy test ở chế độ watch
npm --workspace frontend run test:watch
npm --workspace cv-module run test:watch
```
Test kiểm tra logic và hành vi tổng hợp; chúng không chứng minh độ chính xác hoặc FPS với webcam thực. Trước khi dùng tại sự kiện, hãy thử trên đúng laptop/camera/ánh sáng dự kiến. Với nhiều người, kiểm thử 2–4 người bắt chéo tay, che cổ tay, đổi vị trí và rời/quay lại khung hình; mục tiêu vận hành được ghi nhận trong tài liệu camera là tối thiểu 20 FPS.
## Triển khai
1. Cấu hình Firestore Security Rules và Cloudinary upload preset phù hợp.
2. Cài dependencies và đảm bảo model MediaPipe đã có:
   ```bash
   npm ci
   npm run setup
   ```
3. Build frontend:
   ```bash
   npm run build
   ```
4. Deploy nội dung `frontend/dist` lên static hosting có HTTPS; cấp quyền camera cho origin triển khai.
`npm run build` chạy type-check TypeScript của `cv-module` và Vite build của frontend. Nếu deployment đặt app dưới sub-path, kiểm tra base path và các asset URL của Vite trước khi phát hành.
## Xử lý sự cố
| Vấn đề | Cách kiểm tra |
| --- | --- |
| Không mở được camera | Cho phép camera trong trình duyệt, kiểm tra camera không bị ứng dụng khác chiếm; trên production phải dùng HTTPS. |
| Camera chạy nhưng CV không khởi động | Kiểm tra console/network để xác nhận `/mediapipe/wasm/` và các file trong `/mediapipe/models/` tải được; chạy lại `npm run setup`. |
| Cài đặt offline, thiếu model | Kết nối mạng, chạy `npm run setup`, rồi khởi động lại dev server. |
| Điều khiển cử chỉ không ổn định | Đưa mặt, vai và cổ tay vào khung hình, cải thiện ánh sáng, giảm người/vật che khuất; xem HUD và thử trên thiết bị sự kiện. |
| Không gắn được sticker khi có nhiều người | Giữ rõ mặt/vai/cổ tay để ownership xác nhận; hoặc bấm chọn đúng khuôn mặt bằng chuột. |
| Không lưu được album | Kiểm tra kết nối, Firebase project/Firestore Rules, Cloudinary cloud name và unsigned upload preset trong `frontend/src/firebase.js`. |
| QR không hiển thị | Kiểm tra URL Cloudinary được lưu là HTTPS và thao tác lưu album hoàn tất. |
## Quyền riêng tư và giới hạn
- MediaPipe nhận diện frame trong trình duyệt; engine CV không gửi video webcam lên server.
- Khi lưu, ảnh được chọn/ghép sẽ upload lên Cloudinary; Firestore lưu URL và metadata session. QR mở trực tiếp URL ảnh.
- Session được thiết lập hạn 7 ngày; việc xóa document hết hạn chỉ chạy khi ứng dụng được mở và có thể bị giới hạn bởi Firestore Rules. Chính sách retention của tệp Cloudinary cần được cấu hình riêng.
- Không có xác thực người dùng trong luồng lưu hiện tại. Hãy xem xét quyền truy cập, hạn mức upload, retention và thông báo đồng ý phù hợp với môi trường triển khai.
- Ownership không nhận diện danh tính và không đảm bảo đúng người trong mọi cảnh. Đánh giá thật cần kiểm thử có giám sát; kết quả unit test không thay thế kiểm thử camera thực.
