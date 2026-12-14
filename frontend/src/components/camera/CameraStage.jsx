import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { visionDebug, visionDebugEnabled } from "../../config/visionDebug";
import { VisionDiagnostics, drawDiagnostics } from "../../core/debug/overlay";
import { qualityEnabled, qualityMetricsEnabled, stableOwnership, commitTracking, legacyOwnershipStability, ownershipMetrics } from "../../config/camera";
import { CvEngine, QualityMetrics, DEFAULT_ENGINE } from "spacebooth-cv";
import useWebcam from "../../hooks/useWebcam";
import useCountdownAudio from "../../hooks/useCountdownAudio";
import { createPhotoSession } from "../../firebase";
import { CvUiContext } from "./CvUiContext";
import CountdownOverlay from "./CountdownOverlay";
import CaptureScreen from "./CaptureScreen";
import "../../styles/button-feedback.css";
import "../../styles/backgrounds.css";
import QRDisplay from "./QRDisplay";
import "../../styles/capture.css";

const COUNTDOWN_MS = 5_000;
const MAX_PHOTOS = 5;

function MetricsHud({ logger }) {
  const [seconds, setSeconds] = useState(0);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor(logger.elapsedMs / 1000)), 1000);
    return () => clearInterval(timer);
  }, [logger]);
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  return (
    <aside className="metrics-hud" aria-label="CV metrics">
      <span>● REC LOG [{minutes}:{String(seconds % 60).padStart(2, "0")}]</span>
      <button type="button" onClick={() => setMissing(!logger.saveLast())}>Save Last Log</button>
      {missing && <span role="status">Chưa có bản lưu</span>}
    </aside>
  );
}

function drawArming(ctx, size, data, captureProgress) {
  ctx.save();

  if (data?.controller.kind === "arming") {
    const hand = data.hands.find(
      (item) => item.id === data.controller.handId,
    );
    const wrist = hand?.landmarks[0];

    if (wrist) {
      ctx.beginPath();
      ctx.arc(
        wrist.x * size.width,
        wrist.y * size.height,
        28,
        -Math.PI / 2,
        -Math.PI / 2 + data.controller.progress * Math.PI * 2,
      );
      ctx.strokeStyle = "#ffe18a";
      ctx.lineWidth = 6;
      ctx.stroke();
    }
  }

  if (captureProgress > 0) {
    ctx.fillStyle = "rgba(66,59,56,.9)";
    ctx.fillRect(12, 12, size.width - 24, 42);
    ctx.fillStyle = "#ffffff";
    ctx.font = "18px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `Giữ chữ V: ${Math.round(captureProgress * 100)}%`,
      size.width / 2,
      33,
      size.width - 48,
    );
  }

  ctx.restore();
}

export default function CameraStage({
  onPhaseChange,
  onEditing,
  warning,
  recovery,
  toast,
  recentPhotosPanel = null,
}) {
  const bridge = useContext(CvUiContext);
  const audio = useCountdownAudio();

  const rootRef = useRef(null);
  const cameraRef = useRef(null);
  const metricsLogger = bridge.metricsLogger;
  const [visionDebugOn, setVisionDebugOn] = useState(visionDebugEnabled);
  const debugCanvas = useRef(null);
  const diagnostics = useRef(null);
  const overlayRef = useRef(null);
  const dataRef = useRef(null);
  const engineRef = useRef(null);
  const frameAtRef = useRef(0);
  const progressRef = useRef(0);
  const mountedRef = useRef(false);
  const phaseRef = useRef("live");
  const deadlineRef = useRef(0);
  const lastSecondRef = useRef(null);
  const snapshotRef = useRef(() => {});
  const countdownRequestRef = useRef(() => {});
  const photosRef = useRef([]);
  const urlsRef = useRef(new Set());
  const savingRef = useRef(false);
  const flashTimerRef = useRef(null);

  // Tracking fallback & countdown pause refs
  const countdownPausedRef = useRef(false);
  const pausedRemainingMsRef = useRef(0);
  const recoveryStableStartRef = useRef(0);

  const [aspectRatio, setAspectRatio] = useState("16 / 9");
  const [phase, setPhase] = useState("live");
  const [seconds, setSeconds] = useState(null);
  const [countdownPaused, setCountdownPaused] = useState(false);
  const [countdownPauseMessage, setCountdownPauseMessage] = useState("");
  const [trackingNotice, setTrackingNotice] = useState("");
  const [flash, setFlash] = useState(false);
  const [photos, setPhotos] = useState([]);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const [cvStatus, setCvStatus] = useState("waiting");
  const [reviewHost, setReviewHost] = useState(null);
  const [savedSession, setSavedSession] = useState(null);

  // Debug Mode state
  const [debugMode, setDebugMode] = useState(false);
  const [debugData, setDebugData] = useState(null);

  const { videoRef, status, error, retry } = useWebcam();
  const { playTick, playCapture } = audio;

  const changePhase = useCallback((next) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  useLayoutEffect(() => { onPhaseChange?.(phase); }, [phase, onPhaseChange]);
  const updatePhotos = useCallback((next) => {
    photosRef.current = next;
    setPhotos(next);
  }, []);

  // D controls CV diagnostics and recording. Shift+D is the independent sticker HUD.
  useEffect(() => {
    if (visionDebugEnabled()) metricsLogger.start(dataRef.current);
    function onKeyDown(e) {
      if (e.repeat) return;
      if (e.key !== "d" && e.key !== "D") return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.isContentEditable ||
          e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.shiftKey) {
        setDebugMode(prev => !prev);
        return;
      }
      if (metricsLogger.active) metricsLogger.stop();
      else metricsLogger.start(dataRef.current);
      setVisionDebugOn(metricsLogger.active);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      metricsLogger.stop(false);
    };
  }, [metricsLogger]);

  useEffect(() => {
    bridge?.reportStatus(status, cvStatus);
  }, [bridge, status, cvStatus]);

  useEffect(() => {
    const urls = urlsRef.current;
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      window.clearTimeout(flashTimerRef.current);
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  useLayoutEffect(() => {
    setReviewHost(rootRef.current.closest(".booth-layout"));
  }, []);

  const startCountdown = useCallback(() => {
    if (phaseRef.current !== "live" || savingRef.current) return;
    const effectNotice = bridge?.getEffectNotice?.();
    if (effectNotice) return;

    const video = videoRef.current;

    if (
      status !== "ready" ||
      !video ||
      video.readyState < 2 ||
      video.videoWidth === 0
    ) {
      bridge.notify("Camera chưa sẵn sàng.");
      return;
    }

    if (photosRef.current.length >= MAX_PHOTOS) return;

    bridge?.resetInteraction?.();
    progressRef.current = 0;
    lastSecondRef.current = COUNTDOWN_MS / 1000;
    deadlineRef.current = performance.now() + COUNTDOWN_MS;

    countdownPausedRef.current = false;
    pausedRemainingMsRef.current = 0;
    recoveryStableStartRef.current = 0;
    setCountdownPaused(false);
    setCountdownPauseMessage("");
    setTrackingNotice("");

    setFeedback("");
    setSeconds(COUNTDOWN_MS / 1000);
    changePhase("countdown");
    playTick(COUNTDOWN_MS / 1000);
  }, [status, videoRef, bridge, changePhase, playTick]);

  useEffect(() => {
    countdownRequestRef.current = startCountdown;
  }, [startCountdown]);

  /**
   * Snapshot rendering with robust fallback:
   * Validates transforms before capture and composites stickers using live or preserved transforms.
   */
  const takeSnapshot = useCallback(() => {
    if (phaseRef.current !== "countdown") return;

    // Pre-snapshot validation: verify sticker transforms are safe
    const validation = bridge?.validateSnapshotTransforms?.(dataRef.current?.faces ?? []) ?? { valid: true };
    if (!validation.valid) {

      countdownPausedRef.current = true;
      pausedRemainingMsRef.current = 1500;
      recoveryStableStartRef.current = 0;
      setCountdownPaused(true);
      setCountdownPauseMessage("Hãy nhìn về phía camera để tiếp tục.");
      return;
    }

    changePhase("capturing");
    setSeconds(null);
    setCountdownPaused(false);
    setTrackingNotice("");

    const video = videoRef.current;

    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      setFeedback("Camera bị gián đoạn. Hãy thử chụp lại.");
      changePhase("live");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");

    if (!ctx) {
      setFeedback("Không thể tạo ảnh.");
      changePhase("live");
      return;
    }

    ctx.save();
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    ctx.restore();

    const size = { width: canvas.width, height: canvas.height };
    const rawFaces = structuredClone(dataRef.current?.faces ?? []);
    const faces = bridge?.renderFaceEffects?.(ctx, size, rawFaces, {snapshot:true}) ?? rawFaces;

    // Pass snapshot flag so fallback transforms are safely composited
    bridge?.drawStickers(
      ctx,
      size,
      faces,
      false,
      { snapshot: true },
    );

    playCapture();
    setFlash(true);

    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setFlash(false);
    }, 350);

    const capturedFaces = structuredClone(faces.filter(face => !face.stale));
    canvas.toBlob((blob) => {
      if (!mountedRef.current) return;

      if (!blob) {
        setFeedback("Không tạo được ảnh. Hãy thử lại.");
        changePhase("live");
        return;
      }

      const id = crypto.randomUUID();

      const file = new File([blob], `spacebooth_${id}.png`, {
        type: "image/png",
      });

      const previewUrl = URL.createObjectURL(file);
      urlsRef.current.add(previewUrl);

      updatePhotos([
        ...photosRef.current,
        { id, file, previewUrl, faces: capturedFaces },
      ]);

      bridge.notify("Đã chụp ảnh thành công.");
      setFeedback("");
      changePhase("live");
    }, "image/png");
  }, [
    bridge,
    videoRef,
    changePhase,
    playCapture,
    updatePhotos,
  ]);

  useEffect(() => {
    snapshotRef.current = takeSnapshot;
  }, [takeSnapshot]);

  /**
   * Countdown timer with robust Face Tracking pause/resume:
   * If tracking is lost beyond critical timeout, pauses countdown and preserves remaining time.
   * Resumes seamlessly after tracking is recovered and stable for 500ms.
   */
  useEffect(() => {
    if (phase !== "countdown") return;

    let animationId;

    function tick() {
      if (status === "error") {
        changePhase("live");
        setSeconds(null);
        return;
      }
      const now = performance.now();
      const trackingStatus = bridge?.getTrackingStatus?.();

      const isTrackingLost = trackingStatus?.state === "TRACKING_LOST";

      if (isTrackingLost && !countdownPausedRef.current) {
        // Critical timeout exceeded -> PAUSE COUNTDOWN
        countdownPausedRef.current = true;
        pausedRemainingMsRef.current = Math.max(0, deadlineRef.current - now);
        recoveryStableStartRef.current = 0;
        setCountdownPaused(true);
        setCountdownPauseMessage(
          "Hãy nhìn về phía camera để tiếp tục.",
        );
      } else if (countdownPausedRef.current) {
        // Paused: wait for stable recovery (500ms continuous tracking)
        const isRecovered =
          trackingStatus?.state === "TRACKING" || trackingStatus?.state === "RECOVERY";

        if (isRecovered) {
          if (recoveryStableStartRef.current === 0) {
            recoveryStableStartRef.current = now;
          } else if (now - recoveryStableStartRef.current >= 500) {
            // Stable recovery established! Resume countdown from remaining time
            countdownPausedRef.current = false;
            deadlineRef.current = now + pausedRemainingMsRef.current;
            recoveryStableStartRef.current = 0;
            setCountdownPaused(false);
            setCountdownPauseMessage("");
          }
        } else {
          recoveryStableStartRef.current = 0;
        }

        animationId = requestAnimationFrame(tick);
        return;
      }

      // Live countdown calculation
      const remaining = Math.max(
        0,
        Math.ceil((deadlineRef.current - now) / 1000),
      );

      if (remaining <= 0) {
        snapshotRef.current();
        // A rejected snapshot keeps the countdown alive while tracking/model recovers.
        if (phaseRef.current === "countdown") animationId = requestAnimationFrame(tick);
        return;
      }

      if (remaining !== lastSecondRef.current) {
        lastSecondRef.current = remaining;
        setSeconds(remaining);
        playTick(remaining);
      }

      animationId = requestAnimationFrame(tick);
    }

    animationId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(animationId);
  }, [phase, playTick, bridge, status, changePhase]);

  useEffect(() => {
    if (status !== "ready") return;

    let active = true;

    const metrics = qualityMetricsEnabled ? new QualityMetrics(qualityEnabled) : null;
    ownershipMetrics?.reset();
    const engine = new CvEngine(videoRef.current, {
      inputQuality: qualityEnabled,
      stableOwnership,
      commitTracking,
      numHands: 4, numFaces: 6, numPoses: 4,
      ownership: { ...DEFAULT_ENGINE.ownership, activeZone: visionDebug.activeZone },
      controller: {
        ...DEFAULT_ENGINE.controller,
        countdownMs: COUNTDOWN_MS,
      },
    });
    engineRef.current = engine;

    const unsubs = [
      engine.on("ownershipTransition", event => ownershipMetrics?.event(event)),
      engine.on("frame", (data) => {
        if (!active) return;

        engine.setFaceStickers(bridge?.getFaceStickers?.() ?? []);
        engine.setStickerDwellFace(bridge?.getStickerDwellFace?.() ?? null);
        dataRef.current = data;
        frameAtRef.current = performance.now();
        metrics?.frame(data, frameAtRef.current);
        ownershipMetrics?.frame(data, frameAtRef.current);
        diagnostics.current?.frame(data, frameAtRef.current);
        bridge?.reportFrame(data, diagnostics.current);
      }),

      engine.on("release", () => {
        if (active) {
          bridge?.resetInteraction?.();
        }
      }),

      engine.on("captureProgress", ({ progress }) => {
        if (active && phaseRef.current === "live") {
          progressRef.current = progress;
        }
      }),

      engine.on("countdownStart", () => {
        if (active && phaseRef.current === "live") {
          countdownRequestRef.current();
        }
      }),
    ];

    engine.start()
      .then(() => {
        if (!active) {
          engine.stop();
          return;
        }

        setCvStatus("ready");

      })
      .catch((startError) => {
        engine.stop();

        if (active) {
          setCvStatus("error");
          console.error(startError);
        }
      });

    return () => {
      active = false;
      unsubs.forEach((unsubscribe) => unsubscribe());
      engine.stop();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
      dataRef.current = null;
      progressRef.current = 0;
      bridge?.resetCv();
    };
  }, [status, videoRef, bridge]);

  useEffect(() => {
    if (!visionDebugOn) return;
    const debug = new VisionDiagnostics(engineRef.current?.cfg.ownership ?? DEFAULT_ENGINE.ownership, legacyOwnershipStability);
    diagnostics.current = debug;
    const engine = engineRef.current;
    engine?.setObservationListener(debug.observe);
    return () => {
      engine?.setObservationListener();
      diagnostics.current = null;
    };
  }, [visionDebugOn, status, videoRef, bridge]);

  useEffect(() => {
    const canvas = debugCanvas.current;
    if (!canvas) return;
    // Paint immediately, including before getUserMedia resolves. The live loop
    // takes over as soon as the first processed frame arrives.
    function paint() {
      drawDiagnostics(canvas, diagnostics.current, dataRef.current, bridge?.debugDwell?.current, performance.now());
    }
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [visionDebugOn, phase, status, bridge]);

  // Live video and overlay canvas render loop
  useEffect(() => {
    if (status !== "ready") return;

    const video = videoRef.current;
    const camera = cameraRef.current;
    const overlay = overlayRef.current;
    const cameraContext = camera.getContext("2d");
    const ctx = overlay.getContext("2d");

    if (!cameraContext || !ctx) return;

    let animationId;

    let lastDraw = 0;
    let lastDebug = 0;
    function draw() {
      const now = performance.now();
      if (document.hidden || !['live','countdown','capturing'].includes(phaseRef.current) || now - lastDraw < 1000 / 30 - 1) {
        animationId = requestAnimationFrame(draw);
        return;
      }
      lastDraw = now;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const width = video.videoWidth;
        const height = video.videoHeight;
        const size = { width, height };

        if (camera.width !== width || camera.height !== height) {
          camera.width = width;
          camera.height = height;
          overlay.width = width;
          overlay.height = height;
          setAspectRatio(`${width} / ${height}`);
        }

        cameraContext.save();
        cameraContext.translate(width, 0);
        cameraContext.scale(-1, 1);
        cameraContext.drawImage(video, 0, 0, width, height);
        cameraContext.restore();

        ctx.clearRect(0, 0, width, height);

        const data = dataRef.current;
        if (debugCanvas.current && diagnostics.current) {
          drawDiagnostics(debugCanvas.current, diagnostics.current, data, bridge?.debugDwell.current, now);
        }
        const rawFaces = data?.faces ?? [];
        const faces = bridge?.renderFaceEffects?.(cameraContext, size, rawFaces) ?? rawFaces;

        bridge?.drawStickers(
          ctx,
          size,
          faces,
          phaseRef.current === "live",
        );

        if (phaseRef.current === "live") {
          bridge?.drawFaceTarget?.(ctx, size, data);
          drawArming(ctx, size, data, progressRef.current);
        }

        // Tracking notice for live preview
        const trackingStatus = bridge?.getTrackingStatus?.();
        engineRef.current?.setFaceTrackingActive(Boolean(trackingStatus?.hasPlacements));
        const effectNotice = bridge?.getEffectNotice?.();
        if (effectNotice) { setTrackingNotice(effectNotice); }
        else if (trackingStatus?.hasPlacements && phaseRef.current !== "review" && phaseRef.current !== "qr") {
          if (trackingStatus.state === "TEMPORARY_HOLD") {
            setTrackingNotice("Đang giữ vị trí sticker...");
          } else if (trackingStatus.state === "TRACKING_LOST") {
            setTrackingNotice("Không nhận diện được khuôn mặt. Hãy nhìn về phía camera.");
          } else if (trackingStatus.state === "RECOVERY") {
            setTrackingNotice("Đã nhận diện lại khuôn mặt");
          } else {
            setTrackingNotice("");
          }
        } else {
          setTrackingNotice("");
        }

        // Live debug data refresh
        if (debugMode && now - lastDebug >= 200) {
          lastDebug = now;
          const info = bridge?.getDebugInfo?.();
          setDebugData({ ...info, stats: data?.stats, controllerTarget: data?.controllerTarget,
            faces: faces.map(face => ({ id: face.id, stale: face.stale })) });
        }
      }

      animationId = requestAnimationFrame(draw);
    }

    draw();

    return () => cancelAnimationFrame(animationId);
  }, [status, videoRef, bridge, debugMode]);

  function retryCamera() {
    setFeedback("");
    if (phaseRef.current === "countdown") {
      changePhase("live");
      setSeconds(null);
    }

    setCvStatus("waiting");
    retry();
  }

  const openReview = useCallback(() => {
    if (phaseRef.current !== "live" || photosRef.current.length === 0) return;

    bridge?.resetInteraction?.();
    changePhase("review");
  }, [bridge, changePhase]);

  function backToCamera() {
    if (savingRef.current) return;
    changePhase("live");
  }

  async function saveSelectedPhotos(selectedIds, stripFile) {
    if (savingRef.current || phaseRef.current !== "review") return;

    const selected = photosRef.current.filter(
      (photo) => selectedIds.includes(photo.id),
    );

    if (
      selected.length === 0 ||
      selected.length !== selectedIds.length ||
      !(stripFile instanceof File)
    ) {
      throw new Error("Hãy chọn ảnh và đợi tạo xong dải xem trước.");
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const result = await createPhotoSession([stripFile]);
      if (!mountedRef.current) return;
      if (!result.success) throw new Error("Chưa lưu được ảnh. Kiểm tra kết nối và thử lại.");
      const urls = (result.urls ?? []).filter(url => {
        try { return new URL(url).protocol === "https:"; }
        catch { return false; }
      });
      if (!urls.length) throw new Error("Chưa nhận được liên kết tải ảnh. Hãy thử lưu lại.");

      const savedIds = new Set(selected.map((photo) => photo.id));
      const remaining = photosRef.current.filter(
        (photo) => !savedIds.has(photo.id),
      );

      selected.forEach((photo) => {
        URL.revokeObjectURL(photo.previewUrl);
        urlsRef.current.delete(photo.previewUrl);
      });

      updatePhotos(remaining);

      if (remaining.length === 0) {
        bridge?.clearStickers();
      }

      setSavedSession({ sessionId: result.sessionId, urls });
      bridge?.resetInteraction?.();
      changePhase("qr");
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  function closeQr() {
    if (savingRef.current) return;

    setSavedSession(null);
    const nextPhase = photosRef.current.length > 0 ? "review" : "live";
    changePhase(nextPhase);
  }

  function discardPhoto(id) {
    if (savingRef.current || phaseRef.current !== "review") return;

    const discarded = photosRef.current.find((photo) => photo.id === id);
    if (!discarded) return;

    const remaining = photosRef.current.filter((photo) => photo.id !== id);

    URL.revokeObjectURL(discarded.previewUrl);
    urlsRef.current.delete(discarded.previewUrl);
    updatePhotos(remaining);

    if (remaining.length === 0) {
      bridge.notify("Đã xóa ảnh cuối cùng.");
      changePhase("live");
    }
  }

  useEffect(() => {
    bridge?.reportPhotos?.(
      photos,
      openReview,
      phase !== "live" || saving,
    );
  }, [photos, openReview, phase, saving, bridge]);

  return (
    <section ref={rootRef} className="camera-section" aria-label="Chụp ảnh AR">
      <div className="camera-stage" style={{ aspectRatio }}>
        <video ref={videoRef} autoPlay muted playsInline hidden />

        <canvas
          ref={cameraRef}
          className="camera-layer"
          aria-label="Hình ảnh trực tiếp từ webcam"
        />

        <canvas
          ref={overlayRef}
          className="overlay-layer"
          aria-hidden="true"
        />

        {visionDebugOn && (phase === "live" || phase === "countdown") && (
          <canvas ref={debugCanvas} className="overlay-layer vision-debug-layer" aria-label="CV diagnostics" />
        )}

        <CountdownOverlay
          seconds={seconds}
          paused={countdownPaused}
          pauseMessage={countdownPauseMessage}
        />

        {status === "ready" && phase === "live" && (
          <>
            {cvStatus === "error" ? (
              <div className="cv-error" role="alert">
                <p>Không tải được nhận diện tay.</p>
                <button type="button" data-cv-selectable onClick={retryCamera}>Thử lại</button>
              </div>
            ) : (trackingNotice || warning || feedback || audio.error) && (
              <p className="notice" role="status">{trackingNotice || warning || feedback || audio.error}</p>
            )}
            {toast}
          </>
        )}

        {visionDebugOn && <MetricsHud logger={metricsLogger} />}

        {/* Debug HUD Overlay */}
        {debugMode && (
          <aside className="spacebooth-debug-hud" aria-label="Tracking Diagnostics">
            <div className="debug-hud-header">
              <h4>CV Diagnostics (Live)</h4>
              <button
                type="button"
                onClick={() => setDebugMode(false)}
                aria-label="Đóng debug"
              >
                ×
              </button>
            </div>
            <div className="debug-hud-body">
              <p>
                <strong>Tracking State:</strong>{" "}
                <span
                  className={`debug-badge badge-${
                    debugData?.trackingState || "UNKNOWN"
                  }`}
                >
                  {debugData?.trackingState || "IDLE"}
                </span>
              </p>
              <p>
                <strong>Frame Age:</strong> {debugData?.frameAgeMs ?? "--"} ms
              </p>
              <p>
                <strong>Active Faces:</strong>{" "}
                {debugData?.faces?.filter((f) => !f.stale)?.length ?? 0} (IDs:{" "}
                {debugData?.faces
                  ?.map((f) => `#${f.id}${f.stale ? "(stale)" : ""}`)
                  .join(", ") || "none"}
                )
              </p>
              <p>
                <strong>FPS / Pose:</strong> {debugData?.stats?.fps?.toFixed(1) ?? "--"}
                {" / "}{debugData?.stats?.poseMs?.toFixed(1) ?? "--"} ms
              </p>
              <p>
                <strong>Sticker target:</strong> {debugData?.controllerTarget?.status ?? "pending"}
                {" / "}{debugData?.controllerTarget?.faceId ?? "--"}
              </p>
              <p>
                <strong>Attached Stickers:</strong>{" "}
                {debugData?.placementsCount ?? 0}
              </p>
              {(debugData?.preservedTransforms ?? []).map((t) => (
                <div key={t.stickerId} className="debug-transform-row">
                  <span>
                    {t.kind} (Face #{t.faceId}) - [{t.state}]
                  </span>
                  <code>
                    x:{t.x} y:{t.y} w:{t.width} a:{t.angle} (age:{t.ageMs}ms)
                  </code>
                </div>
              ))}
              <p>
                <strong>Countdown:</strong> {phase}{" "}
                {countdownPaused ? "[TẠM DỪNG]" : ""}
              </p>
              <p>
                <strong>Snapshot Valid:</strong>{" "}
                {debugData?.snapshotValid ? "HỢP LỆ (READY)" : "CHƯA HỢP LỆ"}
              </p>
            </div>
          </aside>
        )}

        {flash && <div className="capture-flash" aria-hidden="true" />}

        {status !== "ready" && (
          <div className="camera-message">
            {status === "loading" ? (
              <p>Hãy cho phép trình duyệt sử dụng camera.</p>
            ) : (
              <>
                <p role="alert">{error}</p>
                <button type="button" data-cv-selectable onClick={retryCamera}>
                  Thử lại
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {recentPhotosPanel}

      {phase !== "qr" && photos.length > 0 && (
        <CaptureScreen
          host={reviewHost}
          visible={phase === "review"}
          recovery={recovery}
          onEditing={onEditing}
          photos={photos}
          saving={saving}
          onBack={backToCamera}
          onSave={saveSelectedPhotos}
          onDiscard={discardPhoto}
        />
      )}
      {phase === "qr" && savedSession && (
        <QRDisplay
          key={savedSession.sessionId}
          host={reviewHost}
          session={savedSession}
          remainingCount={photos.length}
          onBack={closeQr}
        />
      )}
    </section>
  );
}
