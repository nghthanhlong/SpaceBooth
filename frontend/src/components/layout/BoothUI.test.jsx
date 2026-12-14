import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AppHeader from "./AppHeader";
import PhotoStickerEditor from "../camera/PhotoStickerEditor";
import { PhotoNavigation } from "./Controls";

function render(component, props) {
  return renderToStaticMarkup(createElement(component, props));
}

describe("workflow and status", () => {
  it.each([1, 2, 3, 4])("marks only stage %i current, without gesture targets", stage => {
    const html = render(AppHeader, { stage, camera: "ready", cv: "ready", control: "Đang điều khiển" });
    expect(html.match(/class="completed"/g) ?? []).toHaveLength(stage - 1);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html.match(/class="system-status"/g)).toHaveLength(2);
    expect(html).toContain("Đang điều khiển");
    expect(html).not.toMatch(/button|data-cv-selectable/);
  });

  it("suppresses stale controller status after a camera disconnect", () => {
    const html = render(AppHeader, { stage: 3, camera: "error", cv: "ready", control: "Đang điều khiển" });
    expect(html).toContain("Camera chưa kết nối");
    expect(html).toContain("Nhận diện tạm dừng");
    expect(html).not.toContain("Đang điều khiển");
  });
});

describe("photo editing", () => {
  const photo = { id: "a", previewUrl: "/photo.png", faces: [{ id: 4 }] };
  const props = { photos: [photo], edits: {}, page: 1, index: 0 };

  it("keeps the live AR snap handler off the six editor choices", () => {
    const html = render(PhotoStickerEditor, props);
    expect(html.match(/class="sticker-option"/g)).toHaveLength(6);
    expect(html).not.toMatch(/data-sticker-kind|face-choice|adjustments|<select/);
    expect(html).toContain("Trang 2/");
    expect(html).toContain("Ảnh 1/1");
  });

  it("disables only face-dependent effects without landmarks", () => {
    const html = render(PhotoStickerEditor, { ...props, photos: [{ ...photo, faces: [] }] });
    expect(html).toContain("Chưa thấy khuôn mặt");
    expect(html).toMatch(/aria-label="Hói đầu"[^>]*disabled/);
    expect(html).not.toMatch(/aria-label="Râu ria xoăn"[^>]*disabled/);
  });

  it("marks applied stickers on the selected face and counts the entire photo", () => {
    const edits = { a: [{ id: "x", kind: "cat-ears", faceId: 7 }] };
    const options = { ...props, photos: [{ ...photo, faces: [{ id: 4 }, { id: 7 }] }], edits };
    expect(render(PhotoStickerEditor, options)).not.toContain("râu mèo, đã dán");
    const html = render(PhotoStickerEditor, { ...options, faceId: 7 });
    expect(html).toContain("✓ Mặt 2");
    expect(html).toContain("râu mèo, đã dán");
    expect(html).toContain("Đã dán sticker (1)");
  });

  it("wraps in review only and locks both controls for a single photo", () => {
    const nav = (count, index, wrap) => render(PhotoNavigation, { count, index, wrap });
    expect(nav(5, 0, true)).not.toContain("disabled");
    expect(nav(5, 0, false)).toContain('disabled="">← Ảnh trước');
    expect(nav(5, 4, false)).toContain('disabled="">Ảnh sau →');
    expect(nav(1, 0, true).match(/disabled/g)).toHaveLength(2);
  });
});
