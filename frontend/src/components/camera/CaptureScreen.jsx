import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Pagination, PhotoNavigation, Tabs } from "../layout/Controls";
import PhotoStickerEditor from "./PhotoStickerEditor";
import { photosWithStickers, releasePhotoRendering } from "../../utils/photoStickers";
import { composePhotoStrip, previewLayout, STRIP_TEMPLATES } from "../../utils/photoStrip";
import "../../styles/strip-review.css";

const FRAMES_PER_PAGE = 9;
export const REVIEW_DWELL_MS = 900;
const panels = [{ id: "frame", label: "Chọn khung" }, { id: "sticker", label: "Chọn sticker" }];

function SelectionBar({ checked, disabled, onClick }) {
  return (
    <button className="selection-bar" type="button" aria-pressed={checked}
      disabled={disabled} onClick={onClick} data-cv-selectable>
      {checked ? "✓ Đã chọn" : "Chọn ảnh"}
    </button>
  );
}

function Thumbnail({ photo, number, onOpen, disabled, returning, mouse }) {
  const button = useRef(null);
  const timer = useRef(null);
  const blocked = useRef(false);

  function cancel() {
    clearTimeout(timer.current);
    timer.current = null;
    button.current?.classList.remove("mouse-dwell");
  }

  useLayoutEffect(() => {
    // Browsers may synthesize pointerenter as the review disappears.
    const point = mouse.current;
    blocked.current = returning && point && button.current.contains(document.elementFromPoint(point.x, point.y));
    return cancel;
  }, [returning, disabled, mouse]);

  function start(event) {
    if (event.pointerType !== "mouse" || blocked.current || disabled || timer.current) return;
    button.current.classList.add("mouse-dwell");
    timer.current = setTimeout(() => {
      if (button.current?.matches(":hover") && !document.hidden) onOpen();
    }, REVIEW_DWELL_MS);
  }

  return (
    <button type="button" className="thumbnail" ref={button}
      style={{ "--review-delay": REVIEW_DWELL_MS + "ms" }}
      data-review={photo.id} data-dwell-ms={REVIEW_DWELL_MS}
      onPointerEnter={start} onPointerMove={start}
      onPointerLeave={() => { blocked.current = false; cancel(); }}
      onPointerCancel={cancel} onClick={onOpen} aria-label={`Xem chi tiết ảnh ${number}`}
      disabled={disabled} data-cv-selectable>
      <img src={photo.previewUrl} alt="" draggable="false" />
      <span className="number">{number}</span>
    </button>
  );
}

function StripPreview({ preview, current }) {
  const layout = preview?.file && previewLayout(preview.file);
  return (
    <aside className="strip-preview">
      <h3>Dải ảnh của bạn</h3>
      <div className="strip-canvas">
        {layout ? (
          <div className="strip-art" style={{ "--ratio": layout.width / layout.height }}>
            <img src={preview.url} alt={`Dải xem trước gồm ${layout.regions.length} ảnh`} />
            {current != null && layout.regions.map((region, i) => (
              <div key={i} className="strip-region" aria-hidden="true" data-current={current === i}
                style={{
                  top: 100 * region.y / layout.height + "%",
                  left: 100 * region.x / layout.width + "%",
                  height: 100 * region.height / layout.height + "%",
                  width: 100 * region.width / layout.width + "%",
                }}>
                <span className="number">{i + 1}</span>
              </div>
            ))}
          </div>
        ) : <p role="status">{preview?.error || "Đang ghép dải ảnh…"}</p>}
      </div>
    </aside>
  );
}

export default function CaptureScreen({
  host,
  visible, onEditing, recovery,
  photos,
  saving: parentSaving,
  onBack,
  onSave,
  onDiscard,
}) {
  useEffect(() => () => releasePhotoRendering(photos), [photos]);

  const mouse = useRef(null);
  useEffect(() => {
    function remember(event) {
      if (event.pointerType === "mouse") mouse.current = { x: event.clientX, y: event.clientY };
    }
    window.addEventListener("pointermove", remember);
    return () => window.removeEventListener("pointermove", remember);
  }, []);

  const [selectedIds, setSelectedIds] = useState([]);
  const [expandedId, setExpandedId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [faceIds, setFaceIds] = useState({});
  const [photoId, setPhotoId] = useState(null);
  const [stickerPage, setStickerPage] = useState(0);
  const [returning, setReturning] = useState(null);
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

  const photoIndex = Math.max(0, selected.findIndex(photo => photo.id === photoId));
  useLayoutEffect(() => { onEditing(editing); }, [editing, onEditing]);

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

    photosWithStickers(selected, photoEdits)
      .then(photos => active ? composePhotoStrip(photos, templateId, { preview: true }) : null)
      .then((file) => {
        if (!active) return;
        url = URL.createObjectURL(file);
        setPreview({ ...key, file, url });
      })
      .catch(() => {
        if (active) {
          setPreview({
            ...key,
            error: "Không thể tạo dải ảnh. Hãy đổi khung hoặc gỡ sticker rồi thử lại.",
          });
        }
      });

    return () => {
      active = false;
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
      console.error(error);
      setSaveError({ preview: currentPreview, text: "Chưa lưu được ảnh. Kiểm tra kết nối và thử lại." });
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

    setConfirmDelete(false);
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
    setPhotoEdits(previous => {
      const next = { ...previous };
      delete next[expanded.id];
      return next;
    });
    onDiscard(expanded.id);
  }

  if (!visible || !host || !photos.length) return null;

  const heading = editing ? "Chỉnh dải ảnh" : expanded ? "Xem chi tiết ảnh" : "Chọn ảnh của bạn";
  const continueButton = (
    <button type="button" className="primary-button" data-cv-selectable data-dwell-ms={900}
      disabled={saving || !selected.length}
      onClick={() => {
        setExpandedId(null);
        setEditing(true);
      }}>Tiếp tục →</button>
  );

  return createPortal(
    <section className="strip-review" aria-label={heading}>
      <header className="review-heading">
        <div>
          <h2>{heading}</h2>
          <p aria-live="polite">
            {expanded && `Ảnh ${expandedIndex + 1}/${photos.length} · `}
            Đã chọn {selected.length}/{photos.length} ảnh
          </p>
        </div>
        {recovery && <p className="recovery" role="status">Giữ bàn tay mở để nhận lại quyền điều khiển.</p>}
        <button type="button" onClick={goBack} disabled={saving} data-cv-selectable data-dwell-ms={1300}>← Quay lại</button>
      </header>

      {editing ? (
        <div className="strip-editor">
          <StripPreview preview={currentPreview} current={panel === "sticker" ? photoIndex : null} />
          <div className="editor-tools">
            <Tabs label="Chỉnh dải ảnh" options={panels} value={panel} onChange={setPanel} disabled={saving} />
            {panel === "frame" ? (
              <div className="frame-grid" role="group" aria-label="Mẫu khung" data-cv-selectable>
                {visibleFrames.map(template => (
                  <button key={template.id} type="button" aria-pressed={templateId === template.id}
                    onClick={() => setTemplateId(template.id)} disabled={saving}>
                    <img src={template.src} alt="" draggable="false" />
                    <span>{template.label}</span>
                    {templateId === template.id && <span className="dwell-snap-badge" aria-hidden="true">✓</span>}
                  </button>
                ))}
              </div>
            ) : (
              <PhotoStickerEditor key={selected[photoIndex].id} photos={selected} index={photoIndex}
                faceId={faceIds[selected[photoIndex].id]}
                onFaceChange={id => setFaceIds(prev => ({ ...prev, [selected[photoIndex].id]: id }))}
                onNavigate={i => setPhotoId(selected[i].id)} edits={photoEdits} onChange={setPhotoEdits}
                page={stickerPage} onPageChange={setStickerPage} disabled={saving} />
            )}
            <footer className="editor-footer">
              {saveError?.preview === currentPreview ? <p role="alert">{saveError.text}</p> : panel === "frame" && (
                <Pagination label="Trang khung" page={framePage} count={framePageCount}
                  onChange={setFramePage} disabled={saving} />
              )}
              <button type="button" className="primary-button" disabled={saving || !currentPreview?.file}
                onClick={saveStrip} data-cv-selectable data-dwell-ms={900}>{saving ? "Đang lưu…" : "Lưu ảnh"}</button>
            </footer>
          </div>
        </div>
      ) : expanded ? (
        <div className="photo-detail">
          <PhotoNavigation wrap count={photos.length} index={expandedIndex}
            disabled={saving || confirmDelete} onChange={i => setExpandedId(photos[i].id)}>
            <img src={expanded.previewUrl} alt={`Ảnh ${expandedIndex + 1}`} />
          </PhotoNavigation>
          <div className="review-actions" data-cv-selectable>
            {confirmDelete ? (
              <>
                <strong role="alert">Xóa vĩnh viễn ảnh {expandedIndex + 1}?</strong>
                <button onClick={() => setConfirmDelete(false)}>Hủy</button>
                <button className="danger" data-dwell-ms={1300} onClick={() => { setConfirmDelete(false); discardExpanded(); }}>Xác nhận xóa</button>
              </>
            ) : (
              <>
                <button className="danger" data-dwell-ms={1300} onClick={() => setConfirmDelete(true)}>Xóa ảnh</button>
                <SelectionBar checked={selectedIds.includes(expanded.id)} disabled={saving}
                  onClick={() => togglePhoto(expanded.id)} />
                {continueButton}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="gallery">
          <p>Giữ con trỏ trên ảnh để xem chi tiết.</p>
          <div className="gallery-row">
            {photos.map((photo, i) => (
              <article key={photo.id} aria-label={`Ảnh ${i + 1}`}>
                <Thumbnail mouse={mouse} photo={photo} number={i + 1} disabled={saving} returning={returning === photo.id}
                  onOpen={() => { setReturning(photo.id); setExpandedId(photo.id); }} />
                <SelectionBar checked={selectedIds.includes(photo.id)} disabled={saving}
                  onClick={() => togglePhoto(photo.id)} />
              </article>
            ))}
          </div>
          <footer>
            {!selected.length && <p>Chọn ít nhất một ảnh để tiếp tục.</p>}
            {continueButton}
          </footer>
        </div>
      )}
    </section>,
    host,
  );
}
