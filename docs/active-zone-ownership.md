# Active-zone ownership and camera tuning

Global face detection always uses the full camera image. `useStickers` owns
placements keyed by `faceId`; the engine exposes them as `TrackedFace.stickerIds`
and remembers the time of the last placement change. Zone exit, ownership reset,
and control handoff never remove placements. Tracks survive 2500 ms of occlusion;
regression coverage includes 45 missed face detections at 33 ms intervals. Stale
stickers are only drawn for the existing short transform hold, then reattach to
the same returning ID. Retired IDs are never reassigned by proximity.

The commit pipeline first matches noses to face boxes, then matches detected
hands to reliable pose wrists through shoulders and optional elbows. Confidence
and arm-length checks reject hallucinated wrists. Globally reserved hands cannot
be taken by the face fallback, including hands owned by people outside the zone.
Only eligible faces contribute to entry margin. An incomplete crowded scene can
still reject a hand crossing someone else's face; it does not invent ownership.

A new face needs center-inside (or at least 65% coverage), **and at least 70%
coverage** to enter. An admitted face stays eligible down to 40%. Coverage means
intersection area / face-box area, not IoU with the much larger active zone.
This deliberately reconciles the center rule with the stronger requested entry
threshold. The hysteresis band is 40%-70%.

Newcomers are ranked before sticker owners; owners who changed a sticker within
4 seconds rank last. A committed owner yields to a verified open-palm newcomer
once that newcomer has three observations over 200 ms. An active sticker dwell
prevents that handoff. Neither priority nor cooldown reassigns someone else's
anatomically reserved hand. A lone sticker owner can still change their sticker.

## Thresholds

Edit `DEFAULT_OWNERSHIP` in `cv-module/src/cv/ownership.ts` unless noted below.
Distances use camera pixels before normalization, so camera aspect ratio does
not distort shoulder/face scales.

| Setting | Default | Effect |
| --- | --- | --- |
| `zoneEnterCoverage` / `zoneExitCoverage` | 0.70 / 0.40 | Face admission / exit hysteresis |
| `handZonePadding` | 0.25 | Add 25% of face-zone width to each horizontal side; clip to frame |
| `wristConfidence` | 0.65 | Both wrist visibility AND presence must be strictly greater |
| `wristRadius` | 0.50 | Hand wrist must be strictly closer than half a shoulder width |
| `faceRadius` | 1.0 | Maximum pose-nose to face-center distance in face widths |
| `maxArmSegment` | 1.6 | Maximum confident shoulder-elbow or elbow-wrist length in shoulder widths |
| `fallbackHorizontal` / `fallbackVertical` | 2.5 / 3.5 | Search radius horizontally / below face center in face widths; upper bound is 0.75 widths above |
| `entryMargin` / `ambiguityRatio` | 0.45 / 0.70 | Effective rival cost must exceed the winner by at least 45%; eligible faces only |
| `observations` / `stableMs` | 3 / 200 ms | Distinct valid open-palm observations required for ownership |
| `maxAgeMs` | 350 ms | Maximum evidence age; missing observations do not add evidence |
| `commitGraceMs` | 200 ms | Pause an existing sticker dwell through a short hand/face loss |
| `postCommitCooldownMs` | 4000 ms | Lower acquisition priority after an actual sticker placement change |
| `DEFAULT_ENGINE.controller.dwellMs` | 500 ms | Initial controller open-palm hold; warm hold remains 200 ms |
| `DWELL_DURATION_MS` in `BoothPage.jsx` | 500 ms | Cursor hold over a sticker/button |
| `DEFAULT_ENGINE.faceTrackHoldMs` | 2500 ms | Preserve face ID and sticker association through occlusion |
| `DEFAULT_ENGINE.numFaces / numPoses / numHands` | 6 / 4 / 4 | Detector capacities; commit mode enforces minimums 6 / 4 / 2 |
| `DEFAULT_ENGINE.poseIntervalMs` | 100 ms | Pose inference cadence; debug keeps pose available after commitment |
| `visionDebug.activeZone` | x 0.30-0.70, y 0.05-0.95 | Existing booth face zone; hand zone becomes x 0.20-0.80 |

The installed Tasks Vision SDK has optional per-landmark `presence`. A missing
presence value rejects the wrist, just like a low value; it is never replaced
with visibility or the pose-level presence threshold. The HUD labels this as
`p=missing ... rejected`. Do not lower the confidence checks just to hide a
missing SDK field. A present pose with invalid wrists is not eligible for the
missing-pose fallback.

`numPoses` is a detector maximum, not a guarantee that four bodies are visible.
The HUD reports detected/configured pose count, e.g. `poses 1/4`.
See the [MediaPipe Pose Landmarker web options](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker?tab=Web).

## Automated checks

- `ownership.multiplePeople.test.ts`: outside/under-30% A vs central B; different
  face heights and low/missing wrist confidence; cropped elbow/legs; reserved-hand
  fallback exclusion; 70%/40% hysteresis; soft lock; cooldown and handoff; four-person ownership.
- `engine.ownership.test.ts`: default 500 ms controller dwell, full-frame faces
  despite hand ROI, 45 missed face detections, expanded hand zone, pose failure and reacquisition.
- `useStickers.slots.test.js`: real hook/render callbacks draw all four stickers;
  only the selected fourth person's placement changes; brief staleness preserves the first person's sticker.
- `overlay.test.js`: anatomical link segments, visibility/presence and independent zone labels.

Run from the repository root:

```sh
npm test -w spacebooth-cv
npm test -w frontend
npm run build
```

## Camera acceptance

Open the booth with `?debug=true&metrics=true`. Keep the existing camera mounting
and half-body framing. Check both directions and swap people between trials:

1. A selects, then leaves the zone or overlaps under 30%. B enters the center and
   reaches toward A. B must become the confirmed owner; A's sticker stays visible.
2. Use people approximately 1.55 m and 1.75 m tall. One lowers their hands below
   the frame while the other raises a hand to chest height. Rejected wrist labels
   must not produce a committed link to the wrong face.
3. Three sticker owners stand around the frame while the fourth changes a sticker
   in the center. Verify all four rendered placements and the `sticker_applied`
   face ID in the metrics log.
4. During dwell, let another face approach the edge; the selected face must remain
   stable. Briefly hide the selected hand and return inside the grace deadline;
   progress should pause and resume. Face exit must release immediately.

Synthetic tests establish the matching/state behavior for supplied landmarks.
They do not establish 100% recognition, real-camera height robustness, or FPS.
Those require the physical camera trials above. Debug adds pose inference after
commitment, so compare FPS with debug both enabled and disabled.
