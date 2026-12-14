import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import StickerPicker, { PlacedStickerList } from "./StickerPicker";
import { FACE_STICKERS } from "../../data/stickers";

function renderPage(page, placements = []) {
  return renderToStaticMarkup(createElement(StickerPicker, {
    page, placements, ready: true, onPick: vi.fn(), onPageChange: vi.fn(),
  }));
}

describe("sticker pagination", () => {
  it("renders six choices per page and disables navigation at the boundaries", () => {
    const pageCount = Math.ceil(FACE_STICKERS.length / 6);
    for (let page = 0; page < pageCount; page++) {
      const html = renderPage(page);
      expect((html.match(/data-sticker-kind=/g) ?? []).length)
        .toBe(Math.min(6, FACE_STICKERS.length - page * 6));
      expect(html).toContain(`Trang ${page + 1}/${pageCount}`);
      expect(html).toContain(page === 0
        ? 'disabled="">Trang trước' : '>Trang trước');
      expect(html).toContain(page === pageCount - 1
        ? 'disabled="">Trang sau' : '>Trang sau');
    }
  });

  it("requires a longer dwell to remove each placed sticker", () => {
    const placements = FACE_STICKERS.slice(0, 2).map(({ id }) => ({ id, kind: id, faceId: 7 }));
    const html = renderToStaticMarkup(createElement(PlacedStickerList, { placements }));
    expect(html.match(/<button[^>]*data-dwell-ms="1300"/g)).toHaveLength(2);
  });

  it("shows placed stickers when returning to their page", () => {
    const sticker = FACE_STICKERS[0];
    const placements = [{ id: "placed", kind: sticker.id, faceId: 7 }];
    renderPage(1, placements);
    const html = renderPage(0, placements);
    expect(html).toContain(`aria-label="${sticker.name}, đã dán"`);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('dwell-snap-badge');
    expect(placements).toHaveLength(1);
  });
});
