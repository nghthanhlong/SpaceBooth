import { FACE_STICKERS as STICKERS, stickerName } from "../../data/stickers";
import { EFFECT_BY_ID } from "../../data/faceEffects";
import { Pagination } from "../layout/Controls";

const PAGE_SIZE = 6;

export default function StickerPicker({
  ready, error, onPick, page = 0, onPageChange, placements = [],
  editing = false, hasFace = true, disabled = false,
}) {
  const start = page * PAGE_SIZE;
  return (
    <div className="sticker-picker">
      <div className="sticker-grid" data-cv-selectable>
        {STICKERS.slice(start, start + PAGE_SIZE).map(sticker => {
          const placed = placements.some(item => item.kind === sticker.id);
          const needsFace = ["bald", "warp"].includes(EFFECT_BY_ID[sticker.id]?.type);
          return (
            <button key={sticker.id} type="button" className="sticker-option"
              aria-label={placed ? `${sticker.name}, đã dán` : sticker.name}
              aria-pressed={placed}
              data-sticker-kind={editing ? undefined : sticker.id}
              disabled={!ready || disabled || (!hasFace && needsFace)}
              onClick={() => onPick(sticker.id)}>
              <img src={sticker.src} alt="" draggable="false" />
              <span>{sticker.name}</span>
              {placed && <span className="dwell-snap-badge" aria-hidden="true">✓</span>}
            </button>
          );
        })}
      </div>
      <Pagination label="Phân trang sticker" page={page} count={Math.ceil(STICKERS.length / PAGE_SIZE)}
        disabled={disabled} onChange={onPageChange} />
      {(error || !ready) && <p className="notice" role="status">{error || "Đang tải sticker…"}</p>}
    </div>
  );
}

export function PlacedStickerList({ placements, onRemove }) {
  return (
    <div className="placed-stickers" data-cv-selectable>
      {!placements.length && <p>Chưa có sticker trên khuôn mặt.</p>}
      {placements.map(item => (
        <div className="placed-sticker-row" key={item.id}>
          <span>{stickerName(item.kind)} · Mặt {item.faceId}</span>
          <button type="button" className="danger" data-dwell-ms={1300} onClick={() => onRemove(item.id)}
            aria-label={`Xóa ${stickerName(item.kind)} khỏi mặt ${item.faceId}`}>Xóa</button>
        </div>
      ))}
    </div>
  );
}
