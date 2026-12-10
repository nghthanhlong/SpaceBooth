import { FACE_STICKERS as STICKERS } from "../../data/stickers";

const PAGE_SIZE = 6;

export default function StickerPicker({
  ready,
  error,
  activeKind,
  selectedKind,
  onPick,
  page = 0,
  onPageChange,
  placements = [],
}) {
  const pages = Math.ceil(STICKERS.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  return (
    <>
      {error && <p role="alert">{error}</p>}

      <div className="sticker-grid" data-cv-selectable>
        {STICKERS.slice(start, start + PAGE_SIZE).map((sticker) => {
          const isTargeted = activeKind === sticker.id;
          const placed = placements.some(item => item.kind === sticker.id);
          const isSelected = selectedKind === sticker.id;

          return (
            <button
              key={sticker.id}
              type="button"
              className={`sticker-option ${isTargeted ? "is-dwelling" : ""} ${
                isSelected ? "is-selected" : ""
              }`}
              aria-label={placed ? `${sticker.name}, đã dán` : sticker.name}
              aria-pressed={placed || isSelected}
              data-sticker-kind={sticker.id}
              disabled={!ready}
              onClick={() => onPick(sticker.id)}
            >
              <div className="sticker-preview-wrapper">
                <img src={sticker.src} alt="" />
                <svg
                  className="dwell-progress-ring"
                  viewBox="0 0 100 100"
                  aria-hidden="true"
                >
                  <circle className="dwell-ring-bg" cx="50" cy="50" r="44" />
                  <circle
                    className="dwell-ring-fill"
                    cx="50"
                    cy="50"
                    r="44"
                  />
                </svg>
                {(placed || isSelected) && (
                  <div className="dwell-snap-badge" aria-hidden="true">
                    ✓
                  </div>
                )}
              </div>
              <span>{sticker.name}</span>
            </button>
          );
        })}
      </div>

      <nav className="sticker-pages" aria-label="Phân trang sticker" data-cv-selectable>
        <button type="button" className="secondary-button" disabled={page === 0}
          onClick={() => onPageChange(page - 1)}>Trang trước</button>
        <span role="status">Trang {page + 1}/{pages}</span>
        <button type="button" className="secondary-button" disabled={page + 1 >= pages}
          onClick={() => onPageChange(page + 1)}>Trang sau</button>
      </nav>
      {!ready && !error && (
        <p className="muted-text">Đang tải sticker…</p>
      )}


    </>
  );
}


export function PlacedStickerList({ placements, onRemove }) {
  return (
      <div className="placed-stickers">
        <h3>Đã dán: {placements.length}</h3>

        {placements.length === 0 && (
          <p className="muted-text">
            Chưa có sticker trên khuôn mặt.
          </p>
        )}

        <div data-cv-selectable>
          {placements.map((item) => {
            const name =
              STICKERS.find((sticker) => sticker.id === item.kind)?.name ??
              item.kind;

            return (
              <div className="placed-sticker-row" key={item.id}>
                <span>
                  {name} · Mặt #{item.faceId}
                </span>

                <button
                  type="button"
                  className="remove-sticker-button"
                  onClick={() => onRemove(item.id)}
                  aria-label={`Xóa ${name} khỏi mặt ${item.faceId}`}
                  title={`Xóa ${name}`}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            );
          })}

        </div>
      </div>
  );
}
