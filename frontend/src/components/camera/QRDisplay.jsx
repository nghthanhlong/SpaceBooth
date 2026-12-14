import { useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import "../../styles/qr-display.css";

export default function QRDisplay({
  host,
  session,
  remainingCount,
  onBack,
}) {
  const [index, setIndex] = useState(0);

  const urls = (session?.urls ?? []).filter((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  });

  if (!host || urls.length === 0) return null;

  const current = index % urls.length;
  const url = urls[current];

  return createPortal(
    <section className="qr-screen" aria-label="Nhận ảnh đã lưu">
      <h2 role="status">✓ Ảnh đã lưu thành công</h2>
      <div className="qr-content">
        <div className="qr-preview">
          <img src={url} alt={`Dải ảnh đã lưu ${current + 1}`} />
        </div>
        <div className="qr-instructions">
          <QRCodeSVG value={url} size={320} level="M" marginSize={4}
            bgColor="#ffffff" fgColor="#000000" title="Quét để mở ảnh đã lưu" />
          <p>Quét mã QR bằng điện thoại để nhận ảnh của bạn.</p>
          {urls.length > 1 && (
            <button type="button" data-cv-selectable onClick={() => setIndex(current + 1)}>
              Mã tiếp theo ({current + 1}/{urls.length})
            </button>
          )}
          <a className="secondary-button" href={url} target="_blank" rel="noreferrer" data-cv-selectable data-dwell-ms={900}>
            Mở ảnh trên máy này
          </a>
          <button type="button" className="primary-button" onClick={onBack} data-cv-selectable data-dwell-ms={900}>
            {remainingCount ? `Chọn tiếp ${remainingCount} ảnh còn lại` : "Bắt đầu lượt chụp mới"}
          </button>
        </div>
      </div>
    </section>,
    host,
  );
}
