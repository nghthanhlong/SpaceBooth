# SpaceBooth

SpaceBooth là ứng dụng photobooth trên nền tảng web, cho phép người dùng tương tác bằng cử chỉ tay, sử dụng sticker AR, chụp ảnh và tạo dải ảnh cá nhân hóa mà không cần chạm vào màn hình.

Dự án hướng đến xây dựng trải nghiệm photobooth tự phục vụ trong môi trường kiosk, kết hợp khả năng nhận diện thời gian thực của Computer Vision với các nguyên tắc thiết kế Human–Computer Interaction (HCI).

## 1. Chức năng chính

### Tương tác không chạm

- Điều khiển con trỏ trên giao diện bằng chuyển động của bàn tay.
- Lựa chọn các thành phần giao diện thông qua cơ chế dwell-based interaction (giữ con trỏ trong một khoảng thời gian).
- Nhận quyền điều khiển bằng cử chỉ bàn tay mở và kích hoạt chụp ảnh bằng cử chỉ chữ V.
- Hỗ trợ chuột như một phương thức tương tác thay thế.

### Thị giác máy tính và tracking

- Nhận diện bàn tay, khuôn mặt và tư thế cơ thể trong thời gian thực bằng MediaPipe.
- Theo dõi đối tượng qua các khung hình và duy trì tính ổn định của con trỏ.
- Xác định và duy trì quyền điều khiển (controller ownership) trong môi trường có nhiều người.
- Liên kết bàn tay với người điều khiển và khuôn mặt tương ứng để hạn chế tương tác nhầm.

### Chụp ảnh và chỉnh dải ảnh

- Gắn sticker AR theo landmark khuôn mặt trong thời gian thực.
- Chụp tối đa 5 ảnh trong một lượt với cơ chế đếm ngược.
- Xem trước, lựa chọn ảnh và chỉnh sửa sticker sau khi chụp.
- Tùy chỉnh và ghép ảnh thành dải ảnh với nhiều mẫu khung.

### Lưu trữ và chia sẻ

- Lưu dải ảnh trực tuyến thông qua Cloudinary và Firebase Firestore.
- Tạo mã QR để người dùng nhận ảnh trên thiết bị cá nhân.
- Hỗ trợ xem lại tối đa 20 album gần nhất.
- Quản lý thời hạn session với thời gian lưu mặc định là 7 ngày.

## 2. User Workflow

```mermaid
flowchart LR
    A[Camera & Interaction] --> B[Photo Capture]
    B --> C[Photo Selection]
    C --> D[Sticker Editor]
    D --> E[Photo Strip Customization]
    E --> F[Save & QR Sharing]
```

Người dùng bắt đầu bằng việc nhận quyền điều khiển trước camera, lựa chọn sticker và thực hiện chụp ảnh. Sau đó, người dùng có thể xem lại, lựa chọn và chỉnh sửa ảnh, tùy chỉnh dải ảnh trước khi lưu và nhận ảnh thông qua mã QR.

Toàn bộ luồng tương tác hỗ trợ điều khiển bằng cử chỉ tay, đồng thời cho phép sử dụng chuột khi cần thiết.

## 3. Kiến trúc hệ thống

SpaceBooth được xây dựng theo kiến trúc module, tách biệt giữa giao diện người dùng và hệ thống Computer Vision.

```mermaid
flowchart TD
    Webcam[Webcam] --> CV

    subgraph CV[Computer Vision Module]
        MP[MediaPipe Tasks Vision]
        MP --> Tracking[Hand, Face & Pose Tracking]
        Tracking --> Ownership[Controller Ownership]
        Ownership --> Interaction[Gesture & Cursor Processing]
    end

    Interaction -->|CV Events| UI

    subgraph UI[React Frontend]
        Booth[Photobooth Interface]
        Booth --> Capture[Photo Capture & AR Stickers]
        Capture --> Editor[Photo Editing & Composition]
    end

    Editor -->|Save Album| Cloudinary[Cloudinary]
    Editor -->|Session Metadata| Firestore[Firebase Firestore]
    Cloudinary --> QR[QR Sharing]
```

### Frontend

Chịu trách nhiệm quản lý giao diện, trạng thái tương tác, hiển thị camera, sticker AR, chụp ảnh, chỉnh sửa và tạo dải ảnh.

### Computer Vision Module

Một workspace TypeScript độc lập với React, chịu trách nhiệm:

- Xử lý dữ liệu camera bằng MediaPipe Tasks Vision.
- Nhận diện cử chỉ và theo dõi landmark.
- Quản lý controller ownership trong môi trường nhiều người.
- Làm mượt con trỏ và xử lý các sự kiện tương tác.
- Cung cấp API sự kiện để tích hợp với frontend.

Module có thể chạy độc lập thông qua CV Playground nhằm hỗ trợ phát triển, kiểm thử và hiệu chỉnh hệ thống nhận diện.

### Cloud lưu trữ

Cloudinary được sử dụng để lưu trữ tệp ảnh, trong khi Firebase Firestore quản lý metadata, URL ảnh và thông tin session.

Quá trình nhận diện và xử lý video được thực hiện trực tiếp trên trình duyệt, không yêu cầu máy chủ xử lý Computer Vision riêng.

## 4. Technology Stack

| Layer | Công nghệ | Mục đích |
|---|---|---|
| Frontend | React, Vite, JavaScript | Giao diện và quản lý tương tác |
| Computer Vision | MediaPipe Tasks Vision | Nhận diện tay, khuôn mặt và tư thế |
| CV Engine | TypeScript | Tracking, ownership và xử lý cử chỉ |
| Image Processing | HTML Canvas | Render sticker và ghép dải ảnh |
| Database | Firebase Firestore | Quản lý session và metadata |
| Cloud Storage | Cloudinary | Lưu trữ và chia sẻ ảnh |
| Project Management | npm Workspaces | Quản lý các module trong repository |

## 5. Cấu trúc project

```text
SpaceBooth/
├── frontend/
│   ├── public/
│   │   ├── frames/              # Photo strip frames
│   │   ├── stickers/            # AR sticker assets
│   │   └── mediapipe/           # MediaPipe WASM and models
│   └── src/
│       ├── components/          # UI and camera components
│       ├── config/              # Camera and debug configuration
│       ├── hooks/               # Webcam and interaction hooks
│       ├── pages/               # Main application pages
│       ├── utils/               # Image processing and composition
│       └── firebase.js          # Cloud service integration
│
├── cv-module/
│   ├── scripts/                 # MediaPipe asset setup
│   └── src/
│       ├── cv/                  # CV engine, tracking and ownership
│       ├── core/vision/         # Vision processing
│       └── debug/               # Diagnostic tools
│
├── docs/                        # Technical documentation
├── package.json                 # Workspace configuration
└── package-lock.json
```

## 6. Hướng dẫn cài đặt

### Yêu cầu

- Node.js 20.19+ hoặc 22.12+
- npm
- Webcam
- Trình duyệt hiện đại hỗ trợ WebAssembly và MediaDevices API
- Kết nối Internet để tải mô hình MediaPipe trong lần cài đặt đầu tiên

### Cài đặt

Tại thư mục gốc của repository, cài đặt dependencies:

```bash
npm ci
```

Khởi động ứng dụng:

```bash
npm run dev
```

Truy cập địa chỉ được hiển thị trong terminal, mặc định là:

```text
http://localhost:5173
```

Cho phép trình duyệt truy cập camera để bắt đầu sử dụng.

Các tài nguyên MediaPipe được thiết lập tự động trong quá trình cài đặt. Trong trường hợp thiếu model hoặc WASM, chạy:

```bash
npm run setup
```

### Cài đặt dịch vụ lưu trữ

Để sử dụng chức năng lưu album và chia sẻ ảnh qua mã QR, cần cấu hình:

- Firebase project và Cloud Firestore.
- Cloudinary cloud name và unsigned upload preset.

Thông tin cấu hình được quản lý tại:

```text
frontend/src/firebase.js
```

Cần thiết lập Firestore Security Rules và giới hạn quyền upload trên Cloudinary phù hợp trước khi triển khai công khai. Không lưu trữ secret hoặc khóa quản trị trong frontend.

## 7. Điều khiển cử chỉ

| Cử chỉ | Hành động |
|---|---|
| Open Palm (Mở bàn tay) | Nhận quyền điều khiển |
| Pointing (Chỉ tay 1 ngón) | Di chuyển con trỏ |
| Point & Hold (Chỉ tay và giữ) | Lựa chọn thành phần giao diện |
| Victory Gesture (Giơ tay chữ V) | Kích hoạt đếm ngược chụp ảnh |

Người dùng cần giữ khuôn mặt, vai và bàn tay trong vùng quan sát của camera để hệ thống có thể duy trì tracking ổn định.

Cơ chế dwell-based selection sử dụng thời gian giữ khác nhau tùy theo loại thao tác, nhằm hạn chế việc kích hoạt nhầm, đặc biệt với các hành động như quay lại hoặc xóa ảnh.

## 8. Phát triển và kiểm thử

### CV Playground

Khởi động môi trường phát triển Computer Vision độc lập:

```bash
npm run dev:cv
```

Playground hỗ trợ kiểm thử engine, tracking, cử chỉ và các chức năng debug mà không cần khởi động toàn bộ ứng dụng photobooth.

### Debug Mode

Bật chế độ chẩn đoán Computer Vision:

```text
http://localhost:5173/?debug=true&metrics=true
```

Chế độ debug hỗ trợ quan sát quá trình nhận diện, tracking và controller ownership trong thời gian thực.

### Kiểm thử

```bash
# Frontend tests
npm --workspace frontend test

# Computer Vision tests
npm --workspace cv-module test

# Frontend lint
npm --workspace frontend run lint
```

### Build sản phẩm

```bash
npm run build
```

Lệnh build thực hiện kiểm tra TypeScript của CV module và build ứng dụng frontend. Kết quả được lưu tại `frontend/dist/` và có thể triển khai trên các nền tảng static hosting hỗ trợ HTTPS.

## 9. Giới hạn và quyền riêng tư

- Dữ liệu video từ webcam được xử lý trực tiếp trên thiết bị người dùng, không được truyền đến máy chủ để nhận diện.
- Ảnh chỉ được tải lên Cloudinary khi người dùng chủ động lưu album.
- Hệ thống sử dụng landmark và quan hệ hình học để xác định quyền điều khiển, không thực hiện nhận diện danh tính cá nhân.
- Hiệu quả nhận diện phụ thuộc vào điều kiện ánh sáng, góc camera, khoảng cách và mức độ che khuất giữa các đối tượng.
- Session hết hạn sau 7 ngày và được dọn dẹp khi ứng dụng được mở. Chính sách lưu trữ tệp ảnh trên Cloudinary cần được quản lý riêng.
- Luồng lưu album hiện chưa tích hợp xác thực người dùng.


## 10. Project Context

SpaceBooth được phát triển trong khuôn khổ học phần Human–Computer Interaction (HCI), tập trung nghiên cứu và triển khai các nội dung:

- Natural User Interface (NUI).
- Gesture-based Interaction.
- Touchless Interaction.
- Real-time Computer Vision.
- Multi-user Interaction.
- User-centered Design.

Dự án hướng đến việc ứng dụng Computer Vision như một phương thức tương tác giữa người và máy tính, đồng thời chú trọng tính trực quan, khả năng sử dụng và trải nghiệm người dùng trong môi trường thực tế.
