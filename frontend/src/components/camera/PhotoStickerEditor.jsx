import { useEffect, useState } from 'react';
import StickerPicker from "../stickers/StickerPicker";
import { stickerName } from "../../data/stickers";
import { useToast } from "../../hooks/useToast";
import { adjustmentFromPercent, adjustmentToPercent } from "../../utils/stickerAdjustment";
import { Pagination, PhotoNavigation } from "../layout/Controls";
import { insertPhotoSticker, renderPhotoStickers } from '../../utils/photoStickers';
import './photo-sticker-editor.css';

const defaults = { scale: 1, angle: 0, dx: 0, dy: 0 };
const adjustments = [["scale", "Kích thước"], ["angle", "Xoay"], ["dx", "Ngang"], ["dy", "Dọc"]];

function Adjustments({ item, update, disabled, onBack }) {
  return (
    <div className="adjustments" data-cv-selectable>
      <button disabled={disabled} onClick={onBack}>← {stickerName(item.kind)}</button>
      {adjustments.map(([kind, label]) => {
        const value = adjustmentToPercent(kind, item[kind]);
        const change = step => update({ [kind]: adjustmentFromPercent(kind, value + step) });
        return (
          <div className="adjustment" key={kind}>
            <button aria-label={`Giảm ${label}`} disabled={disabled || !value} onClick={() => change(-1)}>−</button>
            <span>{label} · {value}</span>
            <button aria-label={`Tăng ${label}`} disabled={disabled || value === 100} onClick={() => change(1)}>+</button>
          </div>
        );
      })}
      <button disabled={disabled} onClick={() => update(defaults)}>Căn lại</button>
    </div>
  );
}

function AppliedStickers({ items, faces, disabled, onEdit, remove }) {
  const [page, setPage] = useState(0);
  const count = Math.max(1, Math.ceil(items.length / 3));
  const current = Math.min(page, count - 1);
  return (
    <section className="applied" aria-label="Sticker đã dán" data-cv-selectable>
      <div className="applied-list">
        {!items.length && <p>Chưa có sticker trên ảnh này.</p>}
        {items.slice(current * 3, current * 3 + 3).map(item => (
          <div key={item.id} className="applied-row">
            <button disabled={disabled} onClick={() => onEdit(item.id)}>
              {stickerName(item.kind)}
              <small>Chỉnh{faces.length > 1 && ` · Mặt ${faces.findIndex(f => f.id === item.faceId) + 1}`}</small>
            </button>
            <button className="danger" disabled={disabled} aria-label={`Xóa ${stickerName(item.kind)}`}
              data-dwell-ms={1300} onClick={() => remove(item.id)}>Xóa</button>
          </div>
        ))}
      </div>
      {count > 1 && <Pagination label="Sticker đã dán" page={current} count={count}
        disabled={disabled} onChange={setPage} />}
      <button className="danger" disabled={disabled || !items.length}
        data-dwell-ms={1300} onClick={() => remove()}>Xóa tất cả sticker trên ảnh</button>
    </section>
  );
}

export default function PhotoStickerEditor({
  photos, index, onNavigate, faceId, onFaceChange, edits, onChange, disabled, page, onPageChange,
}) {
  const photo = photos[index];
  const items = edits[photo.id] ?? [];
  const faces = photo.faces ?? [];
  const face = faces.find(f => f.id === faceId) ?? faces[0];
  const [managing, setManaging] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const active = items.find(item => item.id === activeId);
  const [preview, setPreview] = useState(null);
  const [toast, notify] = useToast();
  const changes = edits[photo.id];

  useEffect(() => {
    if (!changes?.length) return;
    let valid = true;
    renderPhotoStickers(photo, changes).then(url => {
      if (valid) setPreview({ photo, changes, url });
    }).catch(() => {
      if (valid) setPreview({ photo, changes, error: true });
    });
    return () => { valid = false; };
  }, [photo, changes]);

  function replace(next) {
    onChange({ ...edits, [photo.id]: next });
  }

  function update(patch) {
    replace(items.map(item => item.id === activeId ? { ...item, ...patch } : item));
  }

  function add(kind) {
    const item = { id: crypto.randomUUID(), kind, faceId: face?.id ?? null, ...defaults };
    replace(insertPhotoSticker(items, item));
    notify(`Đã dán sticker ${stickerName(kind)}.`);
  }

  function reposition(event) {
    if (!active || disabled || !event.detail) return;
    const rect = event.currentTarget.querySelector("img").getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const target = faces.find(f => f.id === active.faceId);
    const cx = target ? (target.landmarks[33].x + target.landmarks[263].x) / 2 : .5;
    const cy = target ? (target.landmarks[33].y + target.landmarks[263].y) / 2 : .4;
    update({ dx: x - cx, dy: y - cy });
  }

  const current = preview?.photo === photo && preview.changes === changes ? preview : null;
  const image = <img src={current?.url || photo.previewUrl} alt={`Ảnh đang chỉnh ${index + 1}`} />;
  return (
    <section className="photo-sticker-editor" aria-label="Chỉnh sticker">
      <div className="editor-photo">
        <div className="editor-picture">
          {active ? (
            <button className="manual-position" data-cv-selectable data-placement disabled={disabled} onClick={reposition}
              aria-label="Đặt sticker tại vị trí trên ảnh">{image}</button>
          ) : image}
          {current?.error ? <p className="notice" role="alert">Không thể cập nhật ảnh. Hãy gỡ sticker và thử lại.</p>
            : changes?.length && !current ? <p className="notice" role="status">Đang cập nhật ảnh…</p> : toast}
        </div>
        <PhotoNavigation index={index} count={photos.length} disabled={disabled} onChange={onNavigate} />
        {!faces.length && <p className="face-warning">Chưa thấy khuôn mặt. Chỉ dùng được sticker đặt tự do.</p>}
        {faces.length > 1 && (
          <div className="face-choice" role="group" aria-label="Khuôn mặt" data-cv-selectable>
            {faces.map((f, i) => (
              <button key={f.id} disabled={disabled} aria-pressed={f === face}
                onClick={() => onFaceChange(f.id)}>{face === f && "✓ "}Mặt {i + 1}</button>
            ))}
          </div>
        )}
        <button className="manage" data-cv-selectable disabled={disabled} aria-expanded={managing}
          onClick={() => { setManaging(!managing); setActiveId(null); }}>
          Đã dán sticker ({items.length}) {managing ? "▴" : "▾"}
        </button>
      </div>
      {active ? <Adjustments item={active} update={update} disabled={disabled} onBack={() => setActiveId(null)} />
        : managing ? (
          <AppliedStickers items={items} faces={faces} disabled={disabled} onEdit={setActiveId}
            remove={id => {
              replace(id ? items.filter(item => item.id !== id) : []);
              notify(id ? "Đã xóa sticker." : "Đã xóa tất cả sticker.");
            }} />
        ) : (
          <StickerPicker ready editing hasFace={!!face} disabled={disabled}
            placements={items.filter(item => item.faceId === (face?.id ?? null))}
            page={page} onPageChange={onPageChange} onPick={add} />
        )}
    </section>
  );
}
