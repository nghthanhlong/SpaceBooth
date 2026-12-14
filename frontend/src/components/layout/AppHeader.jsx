const steps = ["Chụp ảnh", "Chọn ảnh", "Trang trí", "Nhận ảnh"];

function Status({ tone, children }) {
  return <p className="system-status" data-tone={tone}>{children}</p>;
}

export default function AppHeader({ stage, camera, cv, control }) {
  const connected = camera === "ready";
  const tracking = connected && cv === "ready";
  return (
    <header className="app-header">
      <div className="brand">
        <h1>SpaceBooth</h1>
        <span>Chụp ảnh không chạm</span>
      </div>
      <ol className="workflow" aria-label="Các bước chụp ảnh">
        {steps.map((label, i) => (
          <li key={label} aria-current={stage === i + 1 ? "step" : undefined}
            className={stage > i + 1 ? "completed" : ""}>
            <span>{stage > i + 1 ? "✓" : i + 1}</span>{label}
          </li>
        ))}
      </ol>
      <div className="system" role="status">
        <Status tone={connected ? "ready" : camera === "error" ? "error" : "waiting"}>
          {connected ? "Camera sẵn sàng" : camera === "error" ? "Camera chưa kết nối" : "Camera đang khởi tạo"}
        </Status>
        <Status tone={!connected ? "off" : cv === "error" ? "error" : control === "Đang điều khiển" && tracking ? "ready" : "waiting"}>
          {!connected ? "Nhận diện tạm dừng" : tracking ? control :
            cv === "error" ? "Lỗi nhận diện tay" : "Đang tải nhận diện"}
        </Status>
      </div>
    </header>
  );
}
