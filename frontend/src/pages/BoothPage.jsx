import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CameraStage from "../components/camera/CameraStage";
import StickerPicker, { PlacedStickerList } from "../components/stickers/StickerPicker";
import { CvUiContext } from "../components/camera/CvUiContext";
import { MetricsLogger } from "../core/debug/MetricsLogger";
import useStickers from "../hooks/useStickers";
import { INTERACTION, samplePointer, waitingForPointing } from "../hooks/boothInteraction";
import { OWNERSHIP_STABILITY } from "spacebooth-cv";
import { legacyOwnershipStability as stableOwnership, commitTracking, ownershipMetrics } from "../config/camera";
import { resumeStickerDwell, stickerHold, legacyStickerHold, syncStickerDwell, cursorHold, confirmedStickerFace, faceAtPoint, faceBounds } from "../hooks/stickerTarget";
import { drawStickerNametag } from "../utils/stickerNametag";
import { FRAMES } from "../data/frames";
import { FACE_STICKERS as STICKERS } from "../data/stickers";
import "../styles/stickers.css";
import { viewportPointer } from "../utils/viewportPointer";
import BoothIcon from "../components/layout/BoothIcon";
import "../styles/booth-icons.css";

const PANELS = [
  { id: "guide", label: "Hướng dẫn" },
  { id: "stickers", label: "Sticker" },
  { id: "placed", label: "Đã dán" },
];

const UI_DWELL_MS = 500;
const UI_COOLDOWN_MS = 900;
const MAX_STABLE_SPEED = 1.4; // px/ms threshold to prevent dwelling during fast hand swipes

function stickerResultMessage(result, kind) {
  const name = STICKERS.find((item) => item.id === kind)?.name ?? kind;
  if (result.action === "unchanged") return `${name} đã có trên mặt #${result.faceId}.`;
  const verb = result.action === "replaced" ? "Đã đổi sang" : "Đã dán";
  return `${verb} ${name} trên mặt #${result.faceId}.`;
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
  const [controlMessage, setControlMessage] = useState(
    "Giữ bàn tay mở để nhận quyền điều khiển.",
  );
  const [stickerMessage, setStickerMessage] = useState("");
  const [ownershipNotice, setOwnershipNotice] = useState("");
  const [activeDwellKind, setActiveDwellKind] = useState(null);
  const [selectedSnapKind, setSelectedSnapKind] = useState(null);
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
  const messageRef = useRef("");
  const mouseFaceRef = useRef(null);

  // Real-time tracking refs for Dwell
  const debugDwell = useRef({ state: "reset", ms: 0, duration: INTERACTION.dwellMs });
  const stickerPointerRef = useRef(null);
  const dwellTargetRef = useRef(null);
  const getStickerDwellFace = useCallback(() => dwellTargetRef.current?.kind ? dwellTargetRef.current.faceId : null, []);
  const dwellCooldownUntilRef = useRef(0);
  const displayCursorRef = useRef(null);
  const lastPointRef = useRef(null);
  const lastPointTimeRef = useRef(0);
  const lastSpeedRef = useRef(0);
  const snapFeedbackTimerRef = useRef(null);

  const {
    ready: stickersReady,
    assetError,
    placements,
    trackingState,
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

  const selectedFrame =
    FRAMES.find((item) => item.id === "none") ?? FRAMES[0];

  const getStage = useCallback(
    () => cameraColumnRef.current?.querySelector(".camera-stage"),
    [],
  );

  const getPointerPosition = useCallback(
    point => viewportPointer(point, window.innerWidth, window.innerHeight),
    [],
  );

  /**
   * Generous hit-testing: allows comfortable selection at ~1m distance.
   */
  const findButtonAt = useCallback((point) => {
    if (!point || !interactionRef.current) return null;

    // 1. Direct hit
    const direct = document.elementFromPoint(point.x, point.y)?.closest("button");
    if (
      direct &&
      !direct.disabled &&
      direct.closest("[data-cv-selectable]") &&
      interactionRef.current.contains(direct)
    ) {
      return direct;
    }

    // 2. Proximity hit test with 18px boundary expansion for ~1m interaction
    const buttons = interactionRef.current.querySelectorAll(
      "[data-cv-selectable] button:not(:disabled), button[data-cv-selectable]:not(:disabled)",
    );
    const HIT_MARGIN = 18;
    let bestButton = null;
    let minDistance = Infinity;

    for (const btn of buttons) {
      const rect = btn.getBoundingClientRect();
      if (
        point.x >= rect.left - HIT_MARGIN &&
        point.x <= rect.right + HIT_MARGIN &&
        point.y >= rect.top - HIT_MARGIN &&
        point.y <= rect.bottom + HIT_MARGIN
      ) {
        const cx = (rect.left + rect.right) / 2;
        const cy = (rect.top + rect.bottom) / 2;
        const d = Math.hypot(point.x - cx, point.y - cy);
        if (d < minDistance) {
          minDistance = d;
          bestButton = btn;
        }
      }
    }

    return bestButton;
  }, []);

  const resetDwell = useCallback(() => {
    debugDwell.current.state = "reset";
    debugDwell.current.ms = 0;
    if (dwellTargetRef.current?.button) {
      dwellTargetRef.current.button.style.setProperty("--dwell-progress", "0");
      dwellTargetRef.current.button.classList.remove("is-dwelling");
    }
    dwellTargetRef.current = null;
    setActiveDwellKind(null);
    if (cursorRef.current) {
      cursorRef.current.classList.remove("is-dwelling");
    }
  }, []);

  const resetInteraction = useCallback((message = "") => {
    resetDwell();
    if (message) setStickerMessage(message);
  }, [resetDwell]);

  const reportStatus = useCallback((camera, cv) => {
    setCameraStatus(camera);
    setCvStatus(cv);
  }, []);

  const reportFrame = useCallback(
    (data, diagnostics) => {
      if (data.controller.kind === "locked" && latestFrameRef.current?.controller.kind !== "locked") {
        setStickerMessage("");
      }
      latestFrameRef.current = data;
      if (!data.faces.some(face => face.id === mouseFaceRef.current && !face.stale)) mouseFaceRef.current = null;
      const now = performance.now();
      lastFrameAtRef.current = now;
      const dwell = dwellTargetRef.current;
      const waiting = waitingForPointing(dwell, data, now);
      if (commitTracking && dwell?.kind && !waiting && !syncStickerDwell(dwell, data, now)) resetDwell();

      // Sample pointing once per camera frame, even if several arrive between paints.
      // Preserve the last real sample while the existing tracking grace pauses a dwell.
      const held = dwellTargetRef.current?.kind && (commitTracking
        ? dwell.pausedAt != null
        : stableOwnership && (!data.cursor || data.controllerTarget?.status === "pending" || waiting));
      if (!held) {
        const point = data.controller.kind === "locked" && data.pointing && data.cursor
          ? getPointerPosition(data.cursor) : null;
        const sample = samplePointer(stickerPointerRef.current, {
          point, button: point ? findButtonAt(point) : null,
          handId: data.controller.handId, faceId: data.controllerTarget?.faceId,
          at: now, cooldownUntil: dwellCooldownUntilRef.current,
        });
        stickerPointerRef.current = sample;
        if (dwellTargetRef.current?.kind && (!sample?.ready || sample.button !== dwell.button)) resetDwell();
      }
      metricsLogger.onFrame(data, held ? null : stickerPointerRef.current, diagnostics, now);

      let message = "Giữ bàn tay mở để nhận quyền điều khiển.";

      if (data.controller.kind === "arming") {
        message = `Đang nhận quyền: ${Math.round(data.controller.progress * 100)}%`;
      } else if (data.controller.kind === "locked") {
        if (data.pointing) {
          message = "Đang trỏ ngón tay — giữ yên 0.5s để tự động chọn.";
        } else {
          message = "Đã nhận quyền — giơ ngón trỏ để trỏ vào sticker.";
        }
      }

      const confirmedFace = confirmedStickerFace(data, now);
      if (data.controller.kind === "locked") {
        message = confirmedFace !== null
          ? "Sticker sẽ dán vào bạn. Trỏ và giữ 0,5 giây để chọn."
          : data.controllerTarget?.status === "unavailable"
            ? "Không tải được nhận diện cơ thể. Dùng chuột chọn mặt để dán sticker."
            : data.controllerTarget?.commitState === "committed"
              ? (dwellTargetRef.current?.pausedAt != null
                ? "Tạm mất dấu. Đang giữ tiến độ chọn sticker."
                : "Tạm mất dấu. Hãy để camera thấy rõ tay và khuôn mặt.")
              : "Đang xác nhận người chọn sticker. Giữ bàn tay mở để camera thấy vai và cổ tay.";
      }
      setOwnershipNotice(data.controller.kind === "locked" && confirmedFace === null ? message : "");
      if (messageRef.current !== message) {
        messageRef.current = message;
        setControlMessage(message);
      }
    },
    [findButtonAt, getPointerPosition, metricsLogger, resetDwell],
  );

  const resetCv = useCallback(() => {
    latestFrameRef.current = null;
    delete debugDwell.current.lastSnap;
    mouseFaceRef.current = null;
    lastFrameAtRef.current = 0;
    messageRef.current = "";
    setControlMessage("Giữ bàn tay mở để nhận quyền điều khiển.");
    setOwnershipNotice("");
    resetDwell();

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
        setStickerMessage("Bấm chọn một khuôn mặt trong camera trước khi chọn sticker.");
        return;
      }
      const result = autoSnapSticker(kind, faces, faceId, stage);
      if (result.success) {
        metricsLogger.logEvent("STICKER_SELECTED", { stickerId: kind, cursorSpeed: null });
        setStickerMessage(stickerResultMessage(result, kind));
        setSelectedSnapKind(kind);
        window.clearTimeout(snapFeedbackTimerRef.current);
        snapFeedbackTimerRef.current = window.setTimeout(() => {
          setSelectedSnapKind(null);
        }, 1500);
      } else {
        setStickerMessage(
          "Không tìm thấy khuôn mặt phù hợp. Hãy đứng trước camera.",
        );
      }
    },
    [autoSnapSticker, getStage, metricsLogger],
  );

  useEffect(() => {
    return () => {
      window.clearTimeout(snapFeedbackTimerRef.current);
    };
  }, []);

  // Paint the ring between camera frames. Only a fresh sample can confirm a sticker.
  useEffect(() => {
    let animationId;

    function draw() {
      const data = latestFrameRef.current;
      const now = performance.now();
      const fresh = now - lastFrameAtRef.current <= 500;

      const isLocked = fresh && data?.controller.kind === "locked";
      const isPointing = isLocked && Boolean(data?.pointing);

      const point =
        isLocked && data?.cursor ? getPointerPosition(data.cursor) : null;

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
      const button = isPointing && point && sample?.at === lastFrameAtRef.current
        ? sample.button : findButtonAt(displayPoint);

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
      const duration = (sticker || dwellTargetRef.current?.kind) ? INTERACTION.dwellMs : UI_DWELL_MS;
      debugDwell.current.duration = duration;
      const canDwell =
        isLocked &&
        Boolean(point) &&
        button &&
        !inCooldown &&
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

          if (button.dataset.stickerKind) {
            setActiveDwellKind(button.dataset.stickerKind);
          }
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

          if (progress >= 1 && (!dwell.kind || sample.at - dwell.startTime >= duration)) {
            button.style.setProperty("--dwell-progress", "0");
            button.classList.remove("is-dwelling");
            cursorRef.current?.classList.remove("is-dwelling");

            dwellCooldownUntilRef.current = now + (dwell.kind ? INTERACTION.postSelectCooldown : UI_COOLDOWN_MS);
            dwellTargetRef.current = null;
            setActiveDwellKind(null);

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
                setStickerMessage(stickerResultMessage(result, dwell.kind));
                setSelectedSnapKind(dwell.kind);

                window.clearTimeout(snapFeedbackTimerRef.current);
                snapFeedbackTimerRef.current = window.setTimeout(() => {
                  setSelectedSnapKind(null);
                }, 1500);
              } else {
                setStickerMessage(
                  "Không tìm thấy khuôn mặt phù hợp. Hãy đứng trước camera.",
                );
              }
            } else {
              // Regular UI button dwell activation
              button.click();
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
    getPointerPosition,
    getStage,
    metricsLogger,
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
    // Undo the centered object-fit: cover crop before testing a mouse click.
    const scale = Math.max(stage.clientWidth / canvas.width, stage.clientHeight / canvas.height);
    const width = canvas.width * scale;
    const height = canvas.height * scale;
    mouseFaceRef.current = faceAtPoint(latestFrameRef.current?.faces ?? [], {
      x: (event.clientX - rect.left - stage.clientLeft + (width - stage.clientWidth) / 2) / width,
      y: (event.clientY - rect.top - stage.clientTop + (height - stage.clientHeight) / 2) / height,
    });
    setStickerMessage(mouseFaceRef.current === null
      ? "Bấm vào một khuôn mặt rõ ràng để chọn."
      : "Đã chọn mặt. Bấm sticker để dán.");
  }, [getStage]);

  const drawFaceTarget = useCallback((ctx, size, data) => {
    const now = performance.now();
    if (now - lastFrameAtRef.current > 350) return;
    const gestureFace = confirmedStickerFace(data, now);
    const mouseFace = data?.faces.find(face => face.id === mouseFaceRef.current && !face.stale);
    if (mouseFace && mouseFace.id !== gestureFace) {
      const box = faceBounds(mouseFace);
      ctx.save();
      ctx.strokeStyle = "#22d3ee";
      ctx.fillStyle = "#22d3ee";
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
      resetInteraction,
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
      resetInteraction,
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

  const ready = cameraStatus === "ready" && cvStatus === "ready";

  const statusLabel =
    cameraStatus !== "ready"
      ? cameraStatus === "error"
        ? "Camera cần kiểm tra"
        : "Đang mở camera"
      : cvStatus === "ready"
        ? "Camera và nhận diện sẵn sàng"
        : cvStatus === "error"
          ? "Nhận diện cần kiểm tra"
          : "Đang tải nhận diện";

  const recentPhotosPanel = (
    <section className="photo-panel">
      <div className="photo-panel-heading">
        <h2>Ảnh vừa chụp</h2>
        <span>{recentPhotos.length}/5</span>
      </div>

      {recentPhotos.length > 0 ? (
        <button
          type="button"
          className="recent-photo-button"
          disabled={galleryBusy}
          onClick={() => galleryActionRef.current?.()}
          aria-label={`Xem ${recentPhotos.length} ảnh vừa chụp`}
          data-cv-selectable
        >
          <span className="recent-photo-grid">
            {recentPhotos.map((photo, index) => (
              <img key={photo.id ?? photo.previewUrl} src={photo.previewUrl} alt={`Ảnh vừa chụp ${index + 1}`} />
            ))}
          </span>
          <span className="recent-photo-open" aria-hidden="true">
            <BoothIcon direction="right" />
          </span>
        </button>
      ) : (
        <p className="recent-photo-empty">
          Chưa có ảnh trong lượt này.
        </p>
      )}
    </section>
  );

  const interactionMessage = ready
            ? ownershipNotice || stickerMessage ||
              (placements.length > 0 && trackingState === "TEMPORARY_HOLD"
                ? "Đang giữ vị trí sticker..."
                : placements.length > 0 && trackingState === "TRACKING_LOST"
                  ? "Không nhận diện được khuôn mặt. Hãy nhìn về phía camera."
                  : controlMessage)
            : "Có thể dùng chuột để chọn công cụ.";

  return (
    <CvUiContext.Provider value={cvBridge}>
      <main className="app-shell">
        <header className="app-header">
          <div className="brand">
            <h1>SpaceBooth</h1>
            <span>Chụp ảnh không chạm</span>
          </div>
          <p className={`system-status ${ready ? "is-ready" : ""}`}>
            <span className="status-dot" aria-hidden="true" />
            {statusLabel}
          </p>
        </header>

        <div ref={interactionRef} className={`booth-layout${captureWide ? " booth-layout--wide" : ""}`}>
          <div ref={cameraColumnRef} className="camera-column" onPointerDown={selectMouseFace}>
            <CameraStage
              onPhaseChange={setPhase}
              frame={selectedFrame}
              interactionMessage={interactionMessage}
              recentPhotosPanel={recentPhotosPanel}
            />
          </div>

          <aside className="booth-sidebar" inert={captureWide}>
            {!captureWide && <section className="control-panel" aria-label="Bảng công cụ">
              <nav
                className="panel-switcher"
                aria-label="Công cụ chụp ảnh"
                data-cv-selectable
              >
                {PANELS.map((panel) => (
                  <button
                    key={panel.id}
                    type="button"
                    className="panel-button"
                    aria-pressed={activePanel === panel.id}
                    onClick={() => {
                      resetDwell();
                      setActivePanel(panel.id);
                    }}
                  >
                    {panel.id === "placed" ? `Đã dán (${placements.length})` : panel.label}
                  </button>
                ))}
              </nav>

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
                        <li>Giữ yên ngón trỏ trong 0.5s để chọn.</li>
                        <li>Sticker tự động dán lên khuôn mặt của bạn!</li>
                        <li>Giơ chữ V để đếm ngược chụp ảnh.</li>
                      </ol>
                    </>
                  )}

                  {activePanel === "stickers" && (
                    <StickerPicker
                      ready={stickersReady}
                      error={assetError}
                      activeKind={activeDwellKind}
                      page={page}
                      onPageChange={setPage}
                      placements={placements}
                      selectedKind={selectedSnapKind}
                      onPick={handleStickerPick}
                    />
                  )}
                  {activePanel === "placed" && (
                    <PlacedStickerList placements={placements} onRemove={removeSticker} />
                  )}
                </div>
              </div>

              {activePanel !== "stickers" && <div className="panel-scroll-controls" data-cv-selectable>
                {activePanel === "placed" && (
                  <button
                    type="button"
                    className="clear-stickers-button panel-clear-stickers"
                    onClick={clearStickers}
                    disabled={placements.length === 0}
                  >
                    Xóa tất cả
                  </button>
                )}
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
              </div>}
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
