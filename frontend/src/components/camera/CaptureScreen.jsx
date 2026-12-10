import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import BoothIcon from "../layout/BoothIcon";
import PhotoStickerEditor from "./PhotoStickerEditor";
import { photosWithStickers, releasePhotoRendering } from "../../utils/photoStickers";
import { composePhotoStrip, STRIP_TEMPLATES } from "../../utils/photoStrip";
import "../../styles/strip-review.css";

const FRAMES_PER_PAGE = 12;

function CheckPhoto({ checked, number, disabled, onClick }) {
  return (
    <button
      type="button"
      className="strip-review__check"
      role="checkbox"
      aria-checked={checked}
      aria-label={`Chọn ảnh ${number}`}
      disabled={disabled}
      onClick={onClick}
      data-cv-selectable
    >
      {checked && (
        <svg aria-hidden="true" focusable="false" viewBox="0 0 32 32">
          <path fill="currentColor" d="M3 17l6-4 5 6L27 4l2 7c-6 4-10 11-14 17z" />
        </svg>
      )}
    </button>
  );
}

export default function CaptureScreen({
  host,
  height = 480,
  photos,
  saving: parentSaving,
  onBack,
  onSave,
  onDiscard,
}) {
  useEffect(() => () => releasePhotoRendering(photos), [photos]);

  const [selectedIds, setSelectedIds] = useState([]);
  const [expandedId, setExpandedId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [panel, setPanel] = useState("frame");
  const [framePage, setFramePage] = useState(0);
  const framePageCount = Math.ceil(STRIP_TEMPLATES.length / FRAMES_PER_PAGE);
  const visibleFrames = STRIP_TEMPLATES.slice(framePage * FRAMES_PER_PAGE, (framePage + 1) * FRAMES_PER_PAGE);
  const [templateId, setTemplateId] = useState("plain");
  const [photoEdits, setPhotoEdits] = useState({});
  const [preview, setPreview] = useState(null);
  const [preparingSave, setPreparingSave] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const saving = parentSaving || preparingSave;

  // Xếp ảnh theo thứ tự chụp.
  const selected = useMemo(
    () => photos.filter((photo) => selectedIds.includes(photo.id)),
    [photos, selectedIds],
  );

  const expandedIndex = photos.findIndex((photo) => photo.id === expandedId);
  const expanded = photos[expandedIndex];
  const currentPreview =
    editing &&
    preview?.selected === selected &&
    preview.templateId === templateId &&
    preview.photoEdits === photoEdits
      ? preview
      : null;

  useEffect(() => {
    if (!editing || selected.length === 0) return;

    let active = true;
    let url;
    const key = { selected, templateId, photoEdits };
    setSaveError(null);

    const timer = setTimeout(() => photosWithStickers(selected, photoEdits)
      .then(photos => active ? composePhotoStrip(photos, templateId, { preview: true }) : null)
      .then((file) => {
        if (!active) return;
        url = URL.createObjectURL(file);
        setPreview({ ...key, file, url });
      })
      .catch((error) => {
        if (active) {
          setPreview({
            ...key,
            error: error?.message || "Không thể tạo dải ảnh.",
          });
        }
      }), 160);

    return () => {
      active = false;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [editing, selected, templateId, photoEdits]);

  async function saveStrip() {
    if (saving || !currentPreview?.file) return;
    setPreparingSave(true);
    setSaveError(null);
    try {
      const decorated = await photosWithStickers(selected, photoEdits);
      const file = await composePhotoStrip(decorated, templateId);
      await onSave(selected.map((photo) => photo.id), file);
    } catch (error) {
      setSaveError(error?.message || "Không thể lưu dải ảnh.");
    } finally {
      setPreparingSave(false);
    }
  }

  function togglePhoto(id) {
    setSelectedIds((ids) =>
      ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
    );
  }

  function goBack() {
    if (saving) return;

    if (editing) {
      setPreview(null);
      setEditing(false);
    } else if (expanded) {
      setExpandedId(null);
    } else {
      onBack();
    }
  }

  function discardExpanded() {
    if (!expanded || saving) return;

    setSelectedIds((ids) => ids.filter((id) => id !== expanded.id));
    setExpandedId(null);
    onDiscard(expanded.id);
  }

  if (!host || photos.length === 0) return null;

  const backLabel = editing || expanded ? "Về chọn ảnh" : "Về camera";
  const heading = editing
    ? "Chỉnh dải ảnh"
    : expanded ? `Ảnh số ${expandedIndex + 1}` : "Chọn ảnh của bạn";

  return createPortal(
    <section className="strip-review" style={{ height }} aria-label={heading}>
      <header className="strip-review__bar">
        <div>
          <h2>{heading}</h2>
          <p aria-live="polite">
            Đã chọn {selected.length}/{photos.length} ảnh
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          aria-label={backLabel}
          title={backLabel}
          onClick={goBack}
          disabled={saving}
          data-cv-selectable
        >
          <BoothIcon direction="left" />
        </button>
      </header>

      <div className="strip-review__body">
        {editing ? (
          <div className="strip-review__editor">
            <div
              className="strip-review__templates"
              role="group"
              aria-label="Công cụ chỉnh dải ảnh"
            >
              {[
                ["frame", "Chọn khung"],
                ["sticker", "Chọn sticker"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="secondary-button"
                  aria-pressed={panel === id}
                  onClick={() => setPanel(id)}
                  disabled={saving}
                  data-cv-selectable
                >
                  {label}
                </button>
              ))}
            </div>

            {panel === "frame" ? (
              <div className="strip-review__frame-picker">
              <div className="strip-review__frame-grid" role="group" aria-label="Mẫu khung">
                {visibleFrames.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className="secondary-button"
                    aria-pressed={templateId === template.id}
                    onClick={() => setTemplateId(template.id)}
                    disabled={saving}
                    data-cv-selectable
                  >
                    {template.name}
                  </button>
                ))}
                {Array.from({ length: FRAMES_PER_PAGE - visibleFrames.length }, (_, index) => (
                  <div key={index} aria-hidden="true" />
                ))}
              </div>
              <nav className="strip-review__frame-pages" aria-label="Trang khung" data-cv-selectable>
                <button type="button" className="secondary-button" disabled={saving || framePage === 0}
                  onClick={() => setFramePage(page => page - 1)}>Trang trước</button>
                <span role="status" aria-live="polite">Trang {framePage + 1}/{framePageCount}</span>
                <button type="button" className="secondary-button" disabled={saving || framePage + 1 >= framePageCount}
                  onClick={() => setFramePage(page => page + 1)}>Trang sau</button>
              </nav>
              </div>
            ) : (
              <PhotoStickerEditor photos={selected} edits={photoEdits} onChange={setPhotoEdits} disabled={saving} />
            )}

            {currentPreview?.url ? (
              <img
                className="strip-review__preview"
                src={currentPreview.url}
                alt={`Dải xem trước gồm ${selected.length} ảnh`}
              />
            ) : (
              <p role="status">{currentPreview?.error || "Đang ghép dải ảnh…"}</p>
            )}
          </div>
        ) : expanded ? (
          <div className="strip-review__expanded">
            <div className="strip-review__photo">
              <img
                src={expanded.previewUrl}
                alt={`Ảnh ${expandedIndex + 1} phóng lớn`}
              />
              <span className="strip-review__number" aria-hidden="true">
                {expandedIndex + 1}
              </span>
            </div>
            <div className="strip-review__actions strip-review__viewer-actions">
              <button
                type="button"
                className="secondary-button strip-review__viewer-arrow"
                aria-label="Ảnh trước"
                title="Ảnh trước"
                disabled={saving || photos.length < 2}
                onClick={() =>
                  setExpandedId(photos[(expandedIndex - 1 + photos.length) % photos.length].id)
                }
                data-cv-selectable
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                  <path d="m15 5-7 7 7 7" stroke="currentColor" strokeWidth="3"
                    strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>

              <div className="strip-review__viewer-middle">
                <CheckPhoto
                checked={selectedIds.includes(expanded.id)}
                number={expandedIndex + 1}
                disabled={saving}
                onClick={() => togglePhoto(expanded.id)}
              />
                <button
                  type="button"
                  className="secondary-button strip-review__trash"
                  aria-label="Bỏ ảnh này"
                  title="Bỏ ảnh này"
                  onClick={discardExpanded}
                  disabled={saving}
                  data-cv-selectable
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2"
                    strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6" />
                  </svg>
                </button>
              </div>

              <button
                type="button"
                className="secondary-button strip-review__viewer-arrow"
                aria-label="Ảnh tiếp theo"
                title="Ảnh tiếp theo"
                disabled={saving || photos.length < 2}
                onClick={() =>
                  setExpandedId(photos[(expandedIndex + 1) % photos.length].id)
                }
                data-cv-selectable
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                  <path d="m9 5 7 7-7 7" stroke="currentColor" strokeWidth="3"
                    strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>
        ) : (
          <div className="strip-review__grid">
            {photos.map((photo, index) => (
              <article key={photo.id} className="strip-review__card">
                <button
                  type="button"
                  className="strip-review__thumb strip-review__photo"
                  onClick={() => setExpandedId(photo.id)}
                  aria-label={`Xem lớn ảnh ${index + 1}`}
                  disabled={saving}
                  data-cv-selectable
                >
                  <img src={photo.previewUrl} alt="" draggable={false} />
                  <span className="strip-review__number" aria-hidden="true">
                    {index + 1}
                  </span>
                </button>
                <CheckPhoto
                  checked={selectedIds.includes(photo.id)}
                  number={index + 1}
                  disabled={saving}
                  onClick={() => togglePhoto(photo.id)}
                />
              </article>
            ))}
          </div>
        )}
      </div>

      <footer className="strip-review__bar">
        <p role="status">{saveError || ""}</p>
        {editing ? (
          <button
            type="button"
            className="primary-button strip-review__save" aria-label={saving ? "Đang lưu dải ảnh" : "Lưu dải ảnh"}
            disabled={saving || !currentPreview?.file}
            onClick={saveStrip}
            data-cv-selectable
          >
            <span className="strip-review__save-icon" aria-hidden="true">
              <svg focusable="false" viewBox="0 0 24 24">
                <path fill="currentColor" d="M6 3h12a2 2 0 0 1 2 2v15a1 1 0 0 1-1.6.8L12 16l-6.4 4.8A1 1 0 0 1 4 20V5a2 2 0 0 1 2-2z" />
              </svg>
            </span>
            <span>{saving ? "Đang lưu…" : "SAVE"}</span>
          </button>
        ) : (
          <button
            type="button"
            className="primary-button strip-review__next" aria-label="Tiếp: Chỉnh dải ảnh" title="Chỉnh dải ảnh"
            disabled={saving || selected.length === 0}
            onClick={() => {
              setExpandedId(null);
              setPanel("frame");
              setEditing(true);
            }}
            data-cv-selectable
          >
            <svg aria-hidden="true" focusable="false" viewBox="0 0 48 48">
              <path fill="currentColor" d="M29 6l16 13-16 13v-9C17 23 9 30 4 42c0-17 9-27 25-28V6z" />
            </svg>
          </button>
        )}
      </footer>
    </section>,
    host,
  );
}
