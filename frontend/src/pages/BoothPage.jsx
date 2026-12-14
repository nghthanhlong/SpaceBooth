import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CameraStage from "../components/camera/CameraStage";
import StickerPicker, { PlacedStickerList } from "../components/stickers/StickerPicker";
import { CvUiContext } from "../components/camera/CvUiContext";
import { MetricsLogger } from "../core/debug/MetricsLogger";
import useStickers from "../hooks/useStickers";
import { INTERACTION, samplePointer, waitingForPointing } from "../hooks/boothInteraction";
import { DEFAULT_ENGINE, OWNERSHIP_STABILITY } from "spacebooth-cv";
import { legacyOwnershipStability as stableOwnership, commitTracking, ownershipMetrics } from "../config/camera";
import { resumeStickerDwell, stickerHold, legacyStickerHold, syncStickerDwell, cursorHold, confirmedStickerFace, faceAtPoint, faceBounds } from "../hooks/stickerTarget";
import { drawStickerNametag } from "../utils/stickerNametag";
import AppHeader from "../components/layout/AppHeader";
import { useToast } from "../hooks/useToast";
import { Tabs } from "../components/layout/Controls";
import { stickerName } from "../data/stickers";
import "../styles/stickers.css";
import { viewportPointer } from "../utils/viewportPointer";
import BoothIcon from "../components/layout/BoothIcon";

const PANELS = [
  { id: "guide", label: "Hướng dẫn" },
  { id: "stickers", label: "Sticker" },
  { id: "placed", label: "Đã dán" },
];

const UI_DWELL_MS = 600;
const UI_COOLDOWN_MS = 900;
const MAX_STABLE_SPEED = 1.4; // px/ms threshold to prevent dwelling during fast hand swipes

function stickerResultMessage(result, kind) {
  const name = stickerName(kind);
  if (result.action === "unchanged") return `Đã có sticker ${name}.`;
  const verb = result.action === "replaced" ? "Đã đổi sang" : "Đã dán";
  return `${verb} sticker ${name}.`;
}

export default function BoothPage() {
  const [metricsLogger] = useState(() => new MetricsLogger());
  const [page, setPage] = useState(0);
  const [phase, setPhase] = useState("live");
  const captureWide = phase === "countdown" || phase === "capturing";
  const [activePanel, setActivePanel] = useState("stickers");
  const [recentPhotos, setRecentPhotos] = useState([]);
  const [galleryBusy, setGalleryBusy] = useState(false);
  const galleryActionRef = useRef(null);

  const reportPhotos = useCallback((items, openGallery, busy) => {
    setRecentPhotos(items);
    setGalleryBusy(busy);
    galleryActionRef.current = openGallery;
  }, []);

  const [cameraStatus, setCameraStatus] = useState("loading");
  const [cvStatus, setCvStatus] = useState("waiting");
  const [editing, setEditing] = useState(false);
  const [toast, notify] = useToast();
  const [control, setControl] = useState("Chưa nhận diện tay");
  const [ownershipNotice, setOwnershipNotice] = useState("");
  const wasLocked = useRef(false);
  const lossSince = useRef(null);
  const [scrollState, setScrollState] = useState({
    canUp: false,
    canDown: false,
  });

  const interactionRef = useRef(null);
  const cameraColumnRef = useRef(null);
  const panelScrollRef = useRef(null);
  const panelBodyRef = useRef(null);
  const cursorRef = useRef(null);
  const latestFrameRef = useRef(null);
  const lastFrameAtRef = useRef(0);
  const hoveredButtonRef = useRef(null);
  const mouseFaceRef = useRef(null);

  // Real-time tracking refs for Dwell
  const debugDwell = useRef({ state: "reset", ms: 0, duration: INTERACTION.dwellMs });
  const stickerPointerRef = useRef(null);
  const dwellTargetRef = useRef(null);
  const getStickerDwellFace = useCallback(() => dwellTargetRef.current?.kind ? dwellTargetRef.current.faceId : null, []);
  const dwellCooldownUntilRef = useRef(0);
  const uiPointRef = useRef(null);
  const displayCursorRef = useRef(null);
  const lastPointRef = useRef(null);
  const lastPointTimeRef = useRef(0);
  const lastSpeedRef = useRef(0);

  const {
    ready: stickersReady,
    assetError,
    placements,
    autoSnapSticker,
    removeSticker,
    clearStickers,
    drawStickers,
    renderFaceEffects,
    getEffectNotice,
    getFaceStickers,
    getTrackingStatus,
    validateSnapshotTransforms,
    getDebugInfo,
  } = useStickers();

  const getStage = useCallback(
    () => cameraColumnRef.current?.querySelector(".camera-stage"),
    [],
  );

  // Use the same painted target as a mouse, including clipping and overlays.
  const findButtonAt = useCallback(point => {
    if (!point) return null;
    const target = document.elementFromPoint(point.x, point.y)?.closest("button, a[href]");
    if (!target || target.disabled || !target.closest("[data-cv-selectable]") ||
        target.closest("[inert]") || !interactionRef.current?.contains(target)) return null;
    return target;
  }, []);

  const resetDwell = useCallback(() => {
    debugDwell.current.state = "reset";
    debugDwell.current.ms = 0;
    if (dwellTargetRef.current?.button) {
      dwellTargetRef.current.button.style.setProperty("--dwell-progress", "0");
      dwellTargetRef.current.button.classList.remove("is-dwelling");
    }
    dwellTargetRef.current = null;

    if (cursorRef.current) {
      cursorRef.current.classList.remove("is-dwelling");
    }
  }, []);

  const reportStatus = useCallback((camera, cv) => {
    setCameraStatus(camera);
    setCvStatus(cv);
  }, []);

  const reportFrame = useCallback(
    (data, diagnostics) => {
      const previousAt = lastFrameAtRef.current;
      const previousHandId = latestFrameRef.current?.controller.handId;
      latestFrameRef.current = data;
      if (!data.faces.some(face => face.id === mouseFaceRef.current && !face.stale)) mouseFaceRef.current = null;
      const now = performance.now();
      lastFrameAtRef.current = now;
      // Damp once per camera frame so painting and all hit tests share one UI point.
      const locked = data.controller.kind === "locked";
      const previous = uiPointRef.current;
      const hover = hoveredButtonRef.current;
      const damp = locked && previous && hover && previousHandId === data.controller.handId &&
        now - previousAt <= INTERACTION.statusDebounce && findButtonAt(previous) === hover;
      const uiPoint = locked
        ? viewportPointer(data.cursor, window.innerWidth, window.innerHeight, damp ? previous : null)
        : null;
      uiPointRef.current = uiPoint;
      const dwell = dwellTargetRef.current;
      if (dwell?.button.dataset.review && (!uiPoint ||
          !data.hands.some(hand => hand.id === data.controller.handId) ||
          now - previousAt > INTERACTION.statusDebounce ||
          findButtonAt(uiPoint) !== dwell.button)) resetDwell();
      const waiting = waitingForPointing(dwell, data, now);
      if (commitTracking && dwell?.kind && !waiting && !syncStickerDwell(dwell, data, now)) resetDwell();

      // Sample pointing once per camera frame, even if several arrive between paints.
      // Preserve the last real sample while the existing tracking grace pauses a dwell.
      const held = dwellTargetRef.current?.kind && (commitTracking
        ? dwell.pausedAt != null
        : stableOwnership && (!data.cursor || data.controllerTarget?.status === "pending" || waiting));
      if (!held) {
        const point = data.pointing ? uiPoint : null;
        const sample = samplePointer(stickerPointerRef.current, {
          point, button: point ? findButtonAt(point) : null,
          handId: data.controller.handId, faceId: data.controllerTarget?.faceId,
          at: now, cooldownUntil: dwellCooldownUntilRef.current,
        });
        stickerPointerRef.current = sample;
        if (dwellTargetRef.current?.kind && (!sample?.ready || sample.button !== dwell.button)) resetDwell();
      }
      metricsLogger.onFrame(data, held ? null : stickerPointerRef.current, diagnostics, now);

      const tracked = locked && data.hands.some(hand => hand.id === data.controller.handId);
      if (tracked) {
        wasLocked.current = true;
        lossSince.current = null;
        setControl("Đang điều khiển");
        setOwnershipNotice(confirmedStickerFace(data, now) != null ? "" :
          data.controllerTarget?.status === "unavailable"
            ? "Không nhận diện được cơ thể. Dùng chuột chọn mặt để dán sticker."
            : "Để camera thấy rõ mặt, vai và cổ tay để dán sticker.");
      } else {
        lossSince.current ??= now;
        if (now - lossSince.current < INTERACTION.statusDebounce) return;
        const arming = data.controller.kind === "arming";
        setControl(arming ? "Đang nhận quyền" : wasLocked.current ? "Mất quyền điều khiển" :
          data.hands.length ? "Chưa giành quyền điều khiển" : "Chưa nhận diện tay");
        setOwnershipNotice(arming ? "Tiếp tục giữ bàn tay mở." :
          wasLocked.current ? "Mất quyền điều khiển. Giữ bàn tay mở để nhận lại quyền." : "");
      }
    },
    [findButtonAt, metricsLogger, resetDwell],
  );

  const resetCv = useCallback(() => {
    latestFrameRef.current = null;
    delete debugDwell.current.lastSnap;
    mouseFaceRef.current = null;
    lastFrameAtRef.current = 0;
    wasLocked.current = false;
    lossSince.current = null;
    setControl("Chưa nhận diện tay");
    setOwnershipNotice("");
    resetDwell();

    uiPointRef.current = null;
    displayCursorRef.current = null;
    stickerPointerRef.current = null;
    if (cursorRef.current) cursorRef.current.hidden = true;
    hoveredButtonRef.current?.classList.remove("cv-hover");
    hoveredButtonRef.current = null;
  }, [resetDwell]);

  // Sidebar scroll state
  const updateScrollState = useCallback(() => {
    const area = panelScrollRef.current;
    if (!area) return;

    const next = {
      canUp: area.scrollTop > 2,
      canDown: area.scrollTop + area.clientHeight < area.scrollHeight - 2,
    };

    setScrollState((previous) =>
      previous.canUp === next.canUp && previous.canDown === next.canDown
        ? previous
        : next,
    );
  }, []);

  useEffect(() => {
    const area = panelScrollRef.current;
    const body = panelBodyRef.current;
    if (!area || !body) return;

    area.scrollTop = 0;
    updateScrollState();

    const observer = new ResizeObserver(updateScrollState);
    observer.observe(area);
    observer.observe(body);
    return () => observer.disconnect();
  }, [activePanel, captureWide, updateScrollState]);

  function scrollPanel(direction) {
    const area = panelScrollRef.current;
    if (!area) return;

    area.scrollBy({
      top: direction * Math.max(100, area.clientHeight * 0.7),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }

  // Mouse selection support
  const handleStickerPick = useCallback(
    (kind) => {
      const data = latestFrameRef.current;
      const stage = getStage();
      const faces = data?.faces ?? [];

      const activeFaces = faces.filter(face => !face.stale);
      const faceId = activeFaces.length === 1 ? activeFaces[0].id : mouseFaceRef.current;
      if (faceId == null || performance.now() - lastFrameAtRef.current > 350) {
        notify("Bấm chọn một khuôn mặt trong camera trước khi chọn sticker.");
        return;
      }
      const result = autoSnapSticker(kind, faces, faceId, stage);
      if (result.success) {
        metricsLogger.logEvent("STICKER_SELECTED", { stickerId: kind, cursorSpeed: null });
        notify(stickerResultMessage(result, kind));

      } else {
        notify(
          "Không tìm thấy khuôn mặt phù hợp. Hãy đứng trước camera.",
        );
      }
    },
    [autoSnapSticker, getStage, metricsLogger, notify],
  );

  // Paint the ring between camera frames. Only a fresh sample can confirm a sticker.
  useEffect(() => {
    let animationId;
    let activatedBounds = null;
    let openedPhoto = null;

    function draw() {
      const data = latestFrameRef.current;
      const now = performance.now();
      const fresh = now - lastFrameAtRef.current <= 500;

      if (data && !fresh && wasLocked.current) {
        setControl("Mất quyền điều khiển");
        setOwnershipNotice("Giữ bàn tay mở trước camera để nhận lại quyền.");
      }
      const isLocked = fresh && data?.controller.kind === "locked";
      const isPointing = isLocked && Boolean(data?.pointing);

      const point = isLocked ? uiPointRef.current : null;

      // Update cursor position & visual styling
      let displayPoint = point;
      if (stableOwnership) {
        const previous = displayCursorRef.current;
        if (point) {
          displayCursorRef.current = { point, handId: data.controller.handId, seen: lastFrameAtRef.current };
        } else if (isLocked && previous?.handId === data.controller.handId &&
            now - previous.seen <= OWNERSHIP_STABILITY.cursorHoldMs) {
          displayPoint = previous.point;
        } else displayCursorRef.current = null;
      }
      const sample = stickerPointerRef.current;
      if (cursorRef.current) {
        // A brief CV gap can leave the displayed cursor visible throughout.
        if (point && cursorRef.current.hidden) {
          metricsLogger.onCursorSpawn(data.cursor, sample?.at === lastFrameAtRef.current && sample.blockedUntilExit);
        }
        cursorRef.current.hidden = !displayPoint;
        if (displayPoint) {
          cursorRef.current.style.left = `${displayPoint.x}px`;
          cursorRef.current.style.top = `${displayPoint.y}px`;
          cursorRef.current.classList.toggle("is-pointing", isPointing);
        }
      }

      // Hit test target button using held cursor position when stableOwnership bridges a brief drop
      const button = findButtonAt(displayPoint);
      if (point && activatedBounds && (point.x < activatedBounds.left || point.x >= activatedBounds.right ||
          point.y < activatedBounds.top || point.y >= activatedBounds.bottom)) activatedBounds = null;
      if (point && openedPhoto && interactionRef.current?.querySelector(".gallery-row") &&
          button?.dataset.review !== openedPhoto) openedPhoto = null;

      // Update button hover highlight
      if (button !== hoveredButtonRef.current) {
        hoveredButtonRef.current?.classList.remove("cv-hover");
        button?.classList.add("cv-hover");
        hoveredButtonRef.current = button;
      }

      // Check velocity / speed stability
      const sampleTime = stableOwnership ? lastFrameAtRef.current : now;
      let speed = 0;
      if (point && lastPointRef.current && sampleTime === lastPointTimeRef.current) {
        speed = lastSpeedRef.current;
      } else if (point && lastPointRef.current) {
        const distMoved = Math.hypot(
          point.x - lastPointRef.current.x,
          point.y - lastPointRef.current.y,
        );
        const dt = Math.max(1, sampleTime - lastPointTimeRef.current);
        speed = distMoved / dt;
      }
      if (point) {
        lastPointRef.current = point;
        lastPointTimeRef.current = sampleTime;
        lastSpeedRef.current = speed;
      } else {
        lastPointRef.current = null;
      }

      // Dwell interaction processing
      const inCooldown = now < dwellCooldownUntilRef.current;
      const sticker = button?.dataset.stickerKind;
      const duration = (sticker || dwellTargetRef.current?.kind) ? INTERACTION.dwellMs :
        Number(button?.dataset.dwellMs) || UI_DWELL_MS;
      debugDwell.current.duration = duration;
      const canDwell =
        isLocked &&
        Boolean(point) &&
        button &&
        !inCooldown && !activatedBounds &&
        (!button.dataset.review || (button.dataset.review !== openedPhoto &&
          data.hands.some(hand => hand.id === data.controller.handId) &&
          now - lastFrameAtRef.current <= INTERACTION.statusDebounce)) &&
        (sticker
          ? isPointing && sample?.ready && sample.button === button && confirmedStickerFace(data, now) !== null
          : isPointing || speed < 0.6);

      debugDwell.current.state = inCooldown ? "paused" : "reset";
      debugDwell.current.ms = 0;
      if (isLocked && !inCooldown && (waitingForPointing(dwellTargetRef.current, data, now) ||
          (commitTracking && stickerHold(dwellTargetRef.current, data, now)))) {
        const dwell = dwellTargetRef.current;
        debugDwell.current.state = "paused";
        debugDwell.current.ms = Math.min(duration, Math.max(0, Math.round(dwell.pausedAt - dwell.startTime)));
      } else if (canDwell) {
        const targetFaceId = confirmedStickerFace(data, now);
        const handId = data.controller.handId;
        const isSameTarget = dwellTargetRef.current?.button === button &&
          dwellTargetRef.current?.handId === handId && dwellTargetRef.current?.faceId === targetFaceId;

        if (!isSameTarget) {
          // Switch to new target
          if (dwellTargetRef.current?.button) {
            dwellTargetRef.current.button.style.setProperty("--dwell-progress", "0");
            dwellTargetRef.current.button.classList.remove("is-dwelling");
          }

          dwellTargetRef.current = {
            button,
            kind: button.dataset.stickerKind || null,
            startTime: sticker ? sample.since + INTERACTION.settleDelay : now,
            lastActiveAt: now,
            onTransition: ownershipMetrics?.event,
            handId,
            faceId: targetFaceId,
          };
        }

        const dwell = dwellTargetRef.current;
        if (dwell) {
          resumeStickerDwell(dwell, now);
          // If moving too quickly, pause/reset dwell progress
          const swiping = !dwell.kind && speed > MAX_STABLE_SPEED;
          if (swiping) {
            dwell.startTime = now;
          }

          dwell.lastActiveAt = now;
          const elapsed = now - dwell.startTime;
          const progress = Math.min(1, elapsed / duration);

          debugDwell.current.state = swiping ? "reset" : "counting";
          debugDwell.current.ms = Math.round(progress * duration);

          // Update progress ring directly on DOM for 60fps performance
          button.style.setProperty("--dwell-progress", progress.toFixed(3));
          button.classList.toggle("is-dwelling", progress > 0.05);
          cursorRef.current?.classList.toggle("is-dwelling", progress > 0.05);

          if (progress >= 1 && (!button.dataset.review || lastFrameAtRef.current - dwell.startTime >= duration)
              && (!dwell.kind || sample.at - dwell.startTime >= duration)) {
            button.style.setProperty("--dwell-progress", "0");
            button.classList.remove("is-dwelling");
            cursorRef.current?.classList.remove("is-dwelling");

            activatedBounds = button.getBoundingClientRect();
            if (button.dataset.review) openedPhoto = button.dataset.review;
            button.classList.add("cv-pressed");
            window.setTimeout(() => button.classList.remove("cv-pressed"), 160);
            dwellCooldownUntilRef.current = now + (dwell.kind ? INTERACTION.postSelectCooldown : UI_COOLDOWN_MS);
            dwellTargetRef.current = null;


            if (dwell.kind) {
              // Smart Snap-to-Face!
              const stage = getStage();
              const faces = data?.faces ?? [];
              const faceId = confirmedStickerFace(data, performance.now());
              if (faceId === null || faceId !== dwell.faceId || data.controller.handId !== dwell.handId) {
                resetDwell();
                animationId = requestAnimationFrame(draw);
                return;
              }
              const result = autoSnapSticker(dwell.kind, faces, faceId, stage);

              if (result.success) {
                metricsLogger.logEvent("STICKER_SELECTED", { stickerId: dwell.kind, cursorSpeed: sample.speed });
                ownershipMetrics?.event({ type: "sticker_applied", at: now, handId: dwell.handId, faceId, sticker: dwell.kind });
                debugDwell.current.lastSnap = { handId: dwell.handId, faceId };
                notify(stickerResultMessage(result, dwell.kind));

              } else {
                notify(
                  "Không tìm thấy khuôn mặt phù hợp. Hãy đứng trước camera.",
                );
              }
            } else {
              // Manual placement needs the cursor coordinates that .click() omits.
              if (button.hasAttribute("data-placement")) {
                button.dispatchEvent(new MouseEvent("click", {
                  bubbles: true, detail: 1, clientX: point.x, clientY: point.y,
                }));
              } else {
                button.click();
              }
            }
          }
        }
      } else if (stableOwnership && isLocked && !inCooldown && speed <= MAX_STABLE_SPEED &&
          (isPointing || speed < 0.6) &&
          ((!point && cursorHold(dwellTargetRef.current, button, data.controller.handId,
              displayCursorRef.current?.seen, now, OWNERSHIP_STABILITY.cursorHoldMs, true)) ||
            legacyStickerHold(dwellTargetRef.current, button, data, now, OWNERSHIP_STABILITY.holdMs))) {
        const dwell = dwellTargetRef.current;
        debugDwell.current.state = "paused";
        debugDwell.current.ms = Math.min(duration, Math.round(dwell.pausedAt - dwell.startTime));
      } else {
        // Not dwelling on any button
        if (dwellTargetRef.current) {
          resetDwell();
        }
        if (isLocked && data.controllerTarget?.status !== "unavailable" &&
            confirmedStickerFace(data, now) === null) {
          debugDwell.current.state = "confirming";
        }
      }

      animationId = requestAnimationFrame(draw);
    }

    draw();

    return () => {
      cancelAnimationFrame(animationId);
      hoveredButtonRef.current?.classList.remove("cv-hover");
      resetDwell();
    };
  }, [
    autoSnapSticker,
    findButtonAt,
    getStage,
    metricsLogger,
    notify,
    resetDwell,
  ]);

  const selectMouseFace = useCallback((event) => {
    if (event.target.closest("button, a, input")) return;
    if (!event.target.closest(".camera-stage")) return;
    const stage = getStage();
    const rect = stage?.getBoundingClientRect();
    if (!rect?.width || !rect?.height || performance.now() - lastFrameAtRef.current > 350) return;
    const canvas = stage.querySelector(".camera-layer");
    if (!canvas?.width || !canvas.height) return;
    // Map clicks back through the same centered crop as the camera and AR layers.
    const scale = Math.max(stage.clientWidth / canvas.width, stage.clientHeight / canvas.height);
    const width = canvas.width * scale;
    const height = canvas.height * scale;
    mouseFaceRef.current = faceAtPoint(latestFrameRef.current?.faces ?? [], {
      x: (event.clientX - rect.left - stage.clientLeft + (width - stage.clientWidth) / 2) / width,
      y: (event.clientY - rect.top - stage.clientTop + (height - stage.clientHeight) / 2) / height,
    });
    notify(mouseFaceRef.current === null
      ? "Bấm vào một khuôn mặt rõ ràng để chọn."
      : "Đã chọn mặt. Bấm sticker để dán.");
  }, [getStage, notify]);

  const drawFaceTarget = useCallback((ctx, size, data) => {
    const now = performance.now();
    if (now - lastFrameAtRef.current > 350) return;
    const gestureFace = confirmedStickerFace(data, now);
    const mouseFace = data?.faces.find(face => face.id === mouseFaceRef.current && !face.stale);
    if (mouseFace && mouseFace.id !== gestureFace) {
      const box = faceBounds(mouseFace);
      ctx.save();
      ctx.strokeStyle = "#ff966f";
      ctx.fillStyle = "#ff966f";
      ctx.lineWidth = 4;
      ctx.font = "18px sans-serif";
      ctx.strokeRect(box.left * size.width, box.top * size.height,
        (box.right - box.left) * size.width, (box.bottom - box.top) * size.height);
      ctx.fillText("Chuột", box.left * size.width, box.top * size.height - 8);
      ctx.restore();
    }
    const owner = data?.faces.find(face => face.id === gestureFace);
    if (owner) drawStickerNametag(ctx, size, faceBounds(owner));
  }, []);

  const cvBridge = useMemo(
    () => ({
      metricsLogger,
      debugDwell,
      reportFrame,
      reportStatus,
      resetCv,
      resetInteraction: resetDwell,
      notify,
      drawStickers,
      renderFaceEffects,
      getEffectNotice,
      getFaceStickers,
      getStickerDwellFace,
      drawFaceTarget,
      clearStickers,
      reportPhotos,
      getTrackingStatus,
      validateSnapshotTransforms,
      getDebugInfo,
    }),
    [
      metricsLogger,
      reportFrame,
      reportStatus,
      resetCv,
      resetDwell,
      notify,
      drawStickers,
      renderFaceEffects,
      getEffectNotice,
      getFaceStickers,
      getStickerDwellFace,
      drawFaceTarget,
      clearStickers,
      reportPhotos,
      getTrackingStatus,
      validateSnapshotTransforms,
      getDebugInfo,
    ],
  );

  const reviewOpen = phase === "review" || phase === "qr";
  const stage = phase === "qr" ? 4 : phase === "review" ? (editing ? 3 : 2) : 1;
  const openGallery = () => galleryActionRef.current?.();
  const recentPhotosPanel = (
    <section className="photo-panel">
      <div className="photo-panel-heading">
        <h2>Ảnh vừa chụp · {recentPhotos.length}/5</h2>
        {recentPhotos.length === 5 && <strong>Đã đủ 5 ảnh</strong>}
      </div>

      {recentPhotos.length > 0 ? (
        <button
          type="button"
          className="recent-photo-button"
          disabled={galleryBusy}
          onClick={openGallery}
          aria-label={`Xem ${recentPhotos.length} ảnh vừa chụp`}
          data-cv-selectable
        >
          <span className="recent-photo-grid">
            {recentPhotos.map((photo, index) => (
              <img key={photo.id ?? photo.previewUrl} src={photo.previewUrl} alt={`Ảnh vừa chụp ${index + 1}`} />
            ))}
          </span>
        </button>
      ) : (
        <p className="recent-photo-empty">
          Giữ bàn tay mở để nhận quyền điều khiển. Giơ chữ V để chụp ảnh.
        </p>
      )}
    </section>
  );

  return (
    <CvUiContext.Provider value={cvBridge}>
      <main className="app-shell">
        <AppHeader stage={stage} camera={cameraStatus} cv={cvStatus} control={control} />
        <div ref={interactionRef} data-review-open={reviewOpen ? "" : undefined} className={`booth-layout${captureWide ? " booth-layout--wide" : ""}`}>
          <div ref={cameraColumnRef} className="camera-column" onPointerDown={selectMouseFace}>
            <CameraStage
              onPhaseChange={setPhase}
              onEditing={setEditing}
              warning={ownershipNotice}
              recovery={cameraStatus === "ready" && control === "Mất quyền điều khiển"}
              toast={toast}
              recentPhotosPanel={recentPhotosPanel}
            />
          </div>

          <aside className="booth-sidebar" inert={captureWide}>
            {!captureWide && <section className="control-panel" aria-label="Bảng công cụ">
              <Tabs label="Công cụ chụp ảnh" value={activePanel}
                options={PANELS.map(panel => panel.id === "placed" ?
                  { ...panel, label: `Đã dán (${placements.length})` } : panel)}
                onChange={id => { resetDwell(); setActivePanel(id); }} />

              <div
                ref={panelScrollRef}
                className={activePanel === "stickers" ? "panel-scroll panel-paged" : "panel-scroll"}
                onScroll={updateScrollState}
                tabIndex={0}
                role="region"
                aria-label={
                  PANELS.find((item) => item.id === activePanel)?.label
                }
              >
                <div ref={panelBodyRef} className="panel-content">
                  {activePanel === "guide" && (
                    <>
                      <h2>Cách sử dụng</h2>
                      <ol className="instructions">
                        <li>Giữ bàn tay mở để nhận quyền điều khiển.</li>
                        <li>Giơ ngón trỏ để trỏ vào sticker hoặc nút.</li>
                        <li>
                          Giữ yên đến khi vòng tròn đầy. Giữ {(UI_DWELL_MS / 1000).toLocaleString("vi-VN")} giây
                          cho nút thường, 0,9 giây để chuyển bước hoặc lưu ảnh, 1,3 giây để xóa hoặc quay lại.
                        </li>
                        <li>Sticker tự động dán lên khuôn mặt của bạn!</li>
                        <li>Giơ chữ V để bắt đầu đếm ngược {DEFAULT_ENGINE.controller.countdownMs / 1000} giây trước khi chụp.</li>
                      </ol>
                    </>
                  )}

                  {activePanel === "stickers" && (
                    <StickerPicker
                      ready={stickersReady}
                      error={assetError}
                      page={page}
                      onPageChange={setPage}
                      placements={placements}
                      onPick={handleStickerPick}
                    />
                  )}
                  {activePanel === "placed" && (
                    <PlacedStickerList placements={placements} onRemove={id => { removeSticker(id); notify("Đã xóa sticker."); }} />
                  )}
                </div>
              </div>

              {activePanel !== "stickers" && <div className="panel-scroll-controls" data-cv-selectable>
                {activePanel === "placed" && (
                  <button
                    type="button"
                    className="danger"
                    data-dwell-ms={1300}
                    onClick={() => { clearStickers(); notify("Đã xóa tất cả sticker."); }}
                    disabled={placements.length === 0}
                  >
                    Xóa tất cả
                  </button>
                )}
                {(scrollState.canUp || scrollState.canDown) && <>
                  <button
                    type="button"
                    className="scroll-button"
                    aria-label="Cuộn lên"
                    disabled={!scrollState.canUp}
                    onClick={() => scrollPanel(-1)}
                  >
                    <BoothIcon direction="up" />
                  </button>
                  <button
                    type="button"
                    className="scroll-button"
                    aria-label="Cuộn xuống"
                    disabled={!scrollState.canDown}
                    onClick={() => scrollPanel(1)}
                  >
                    <BoothIcon direction="down" />
                  </button>
                </>}
              </div>}
              <button className="primary-button" type="button" data-cv-selectable data-dwell-ms={900}
                disabled={galleryBusy || !recentPhotos.length} onClick={openGallery}>Tiếp tục →</button>
            </section>}
          </aside>
        </div>

        <div
          ref={cursorRef}
          className="cv-ui-cursor"
          aria-hidden="true"
          hidden
        />
      </main>
    </CvUiContext.Provider>
  );
}
