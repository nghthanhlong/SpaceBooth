# SpaceBooth

## Run the app

Install dependencies from the repository root, then start the frontend:

```bash
npm install
npm run dev
```

The frontend is served by Vite. It imports the `spacebooth-cv` workspace package
from `cv-module`, while the CV module's setup script places its MediaPipe WASM
files and models in `frontend/public/mediapipe` for the browser to load.
`CameraStage` starts the CV engine after the frontend camera is ready and passes
its capture event to the existing photo/album flow. For the integrated app,
start only the root dev server; the CV module's own dev server is a separate
debug playground, not a server the frontend needs to connect to.

To run that standalone CV playground instead:

```bash
npm run dev --workspace cv-module
```

If model downloads were skipped because the machine was offline, run
`npm run setup` after reconnecting, then restart the dev server.

Run `npm run build` to type-check the CV module and build the frontend.

## Gesture activation

Hold an open palm for 1.5 seconds to activate control initially. After activation,
reacquiring control takes 200 ms until 30 seconds pass without seeing the
controlling hand. A short disappearance retains the existing lock for 1.5 seconds.
Once that lock is released, anyone in the group can acquire control; the session
does not identify individual people. Manual release or stopping the CV engine
ends the interaction session. This session is separate from saved photo albums.

Timing is configurable with `dwellMs`, `reacquireDwellMs`, and
`sessionIdleTimeoutMs` in the CV controller configuration.

## Sticker ownership

Gesture stickers use a Pose Landmarker Lite model to associate the controlling
hand's wrist with a body and that body's face. Keep your face, shoulders and
wrist in the camera frame. Point and hold over a sticker for 700 ms to apply it
to the committed face. Pending associations cannot start a sticker dwell; a
brief continuity loss pauses an existing dwell, and release resets it. The
200 ms warm acquisition time does not bypass face confirmation.

Pose runs at most 10 times per second for up to four people. Confirmation needs
three fresh observations spanning 200 ms; evidence expires after 350 ms. The
thresholds are configurable through `EngineConfig.ownership`. This geometric
association is not biometric identification and can refuse ambiguous scenes.

With a mouse, click the desired face before picking a sticker when multiple
faces are visible. If a face track disappears entirely, its stickers are removed
instead of reassigned by position. Missing pose assets disable gesture stickers;
camera capture and explicit mouse selection remain available. Run `npm run setup`
to download the new model. The debug HUD shows FPS, pose time and target status.

Before event use, test 2–4 people crossing arms, hiding wrists, swapping places,
and leaving/re-entering the frame on the booth laptop. Target at least 20 FPS;
automated landmark tests cannot establish real webcam accuracy or performance.

While stickers are placed, face detection runs every processed camera frame.
Pose association is skipped when no hands are visible. Sticker smoothing consumes
each face detection once, using its timestamp rather than the display refresh
rate, and follows faster motion with less smoothing. Same-ID reacquisition attaches
immediately. Frozen fallback transforms are displayed for at most 300 ms; snapshots
also require fresh transforms and omit the live sticker pop animation. Face ID
matching uses bounded short-term motion prediction and defers ambiguous detections
without creating competing duplicate tracks.

## Ownership A/B debug

Commit-once-then-track is enabled by default through `COMMIT_TRACKING.enabled`
and `EngineConfig.commitTracking`. The frontend query flag is independent of
the older `ownership` stability flag. Reload the same booth URL with:

| Mode | Query parameters |
| --- | --- |
| New architecture | `?commitTracking=true&ownership=true&debug=true&metrics=true` |
| Legacy with old buffers | `?commitTracking=false&ownership=true&debug=true&metrics=true` |
| Legacy without old buffers | `?commitTracking=false&ownership=false&debug=true&metrics=true` |

When `commitTracking=true`, the old ownership/entry history and UI cursor/dwell
buffers are disabled regardless of `ownership`. Both resolvers reuse the
existing wrist/pose/head geometry. The new resolver requires consecutive entry
observations and the configured margin, then uses local continuity only.
Pose inference is skipped when the only visible hand is already committed.

The new overlay shows gray unmatched faces, dashed orange pending faces with
their limiting entry margin, solid green committed faces with lost-frame counts,
and a dashed light-blue release flash for 350 ms. Small circles mark the previous
valid wrist/face anchors actually used by the continuity check. Per-hand rows
mark `[CONTROLLER]` separately from ownership state. Legacy mode retains its
confirmed/stale/ambiguous palette and labels its pipeline explicitly.

Margin is `100 * (competitorCost / winnerCost - 1)`, using the smaller margin
from wrist and head matching (including conflicts for the same target).
A tie is 0%; an unopposed or zero-cost winner has an unbounded margin, logged as
`marginPercent: null, marginUnbounded: true`. This avoids inventing a percentage.
Configure `EngineConfig.ownership.activeZone` to enforce zone-exit release;
otherwise the overlay's zone is explicitly labeled as a guide.

With `metrics=true`, browser console records under `[SpaceBooth ownership]`
include `entry_started`, `committed` with margin, `released` with
`continuity`/`active_zone`, and one `dwell_pause`/`dwell_resume` per actual pause.
`sticker_applied` records the hand and face used for each placement. A cumulative
summary every five seconds includes entry attempts, commits, entry/commit rate,
release counts by reason, pause/resume counts, placements, processing time,
FPS and target changes without a release. Legacy summaries count pending
episodes followed by confirmation; they do not claim to measure continuity
releases, which that architecture does not implement.

Replay each mode with the same camera, lighting and quality flag: A steps left
while B's right hand enters, B reaches near A after commitment, then A moves
far away before B enters. Compare the summaries and inspect every placement's
face ID against the intended person. `targetChangesWithoutRelease` is a review
signal, not a measured wrong-person rate; that requires labeled replay or
manual observation. Automated synthetic tests cover margin gating, exclusion,
anchor/loss updates, release/re-entry, buffer isolation and the easy handoff.
They do not establish live-camera accuracy or FPS.

## Test photo storage

Run `npm run dev`, allow camera access, and wait for the camera status to show
that it is active. Use **Chụp ảnh** or the Victory-hand countdown to capture up
to five photos. The camera toolbar shows the capture count and **Lưu album**;
use it to upload the photos and create a Firestore document in the `sessions`
collection. The **Album đã lưu** section reads and displays the 20 most recent
sessions. Photo files are hosted on Cloudinary; Firestore stores their URLs and
session metadata. Both services must be reachable and allow the configured
operations.
