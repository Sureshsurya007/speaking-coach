import { useCallback, useEffect, useRef, useState } from 'react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { EyeContactStatus, GazeAwayEvent } from '../types';

export type GazeDirection = 'lens' | 'down' | 'left' | 'right' | 'up';

export interface GazeCalibration {
  gazeX: number;
  gazeY: number;
  downL: number;
  downR: number;
  upL: number;
  upR: number;
  headYaw: number;
  headPitch: number;
}

export interface EyeContactMetrics {
  status: EyeContactStatus;
  isLooking: boolean;
  hasSamples: boolean;
  eyeContactPct: number;
  rollingPct: number;
  gazeShifts: number;
  gazeDirection: GazeDirection;
  awayDurationSec: number;
  screenLookCount: number;
  longestLookAwaySec: number;
  isReadingScript: boolean;
  scriptReadingDetected: boolean;
  isCalibrated: boolean;
  deltaH: number; // live horizontal eye drift from lens baseline
  deltaV: number; // live vertical eye drift from lens baseline (+ = down at screen)
  gazeOffset: { x: number; y: number }; // normalized -1..1 for HUD reticle
}

const MEDIAPIPE_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const FACE_LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Looking away > 1.2s counts as a sustained screen/script glance
const SUSTAINED_AWAY_MS = 1200;

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

interface BlendshapeCategory {
  categoryName: string;
  score: number;
}

interface RawGazeSample {
  gazeX: number;
  gazeY: number;
  downL: number;
  downR: number;
  upL: number;
  upR: number;
  headYaw: number;
  headPitch: number;
  source: 'blendshapes' | 'iris';
}

function extractRawGaze(
  landmarks: Array<{ x: number; y: number; z: number }>,
  categories?: BlendshapeCategory[]
): RawGazeSample {
  const noseTip = landmarks[1];
  const forehead = landmarks[10];
  const chin = landmarks[152];
  const lCheek = landmarks[234];
  const rCheek = landmarks[454];

  const faceWidth = Math.max(dist(lCheek, rCheek), 0.001);
  const faceHeight = Math.max(dist(forehead, chin), 0.001);

  const cheekMidX = (lCheek.x + rCheek.x) / 2;
  const headYaw = (noseTip.x - cheekMidX) / (faceWidth * 0.5);

  const faceMidY = (forehead.y + chin.y) / 2;
  const headPitch = (noseTip.y - faceMidY) / (faceHeight * 0.5);

  if (categories && categories.length > 0) {
    const score = (name: string) =>
      categories.find((c) => c.categoryName === name)?.score ?? 0;

    const downL = score('eyeLookDownLeft');
    const downR = score('eyeLookDownRight');
    const upL = score('eyeLookUpLeft');
    const upR = score('eyeLookUpRight');
    const inL = score('eyeLookInLeft');
    const outL = score('eyeLookOutLeft');
    const inR = score('eyeLookInRight');
    const outR = score('eyeLookOutRight');

    // Coherent horizontal gaze across both eyes
    const lookSideA = (outL + inR) / 2;
    const lookSideB = (inL + outR) / 2;
    const gazeX = lookSideB - lookSideA;
    const gazeY = (downL + downR) / 2 - (upL + upR) / 2;

    return {
      gazeX,
      gazeY,
      downL,
      downR,
      upL,
      upR,
      headYaw,
      headPitch,
      source: 'blendshapes',
    };
  }

  // Safe abs() iris fallback
  let gazeX = 0;
  let gazeY = 0;
  if (landmarks.length >= 474) {
    const lIris = landmarks[468];
    const rIris = landmarks[473];
    const lOuter = landmarks[33];
    const lInner = landmarks[133];
    const rInner = landmarks[362];
    const rOuter = landmarks[263];
    const lTop = landmarks[159];
    const lBot = landmarks[145];
    const rTop = landmarks[386];
    const rBot = landmarks[374];

    const spanL = Math.max(Math.abs(lInner.x - lOuter.x), 0.001);
    const spanR = Math.max(Math.abs(rOuter.x - rInner.x), 0.001);
    gazeX =
      ((lIris.x - (lInner.x + lOuter.x) / 2) / spanL +
        (rIris.x - (rInner.x + rOuter.x) / 2) / spanR);

    const hL = Math.max(Math.abs(lBot.y - lTop.y), 0.001);
    const hR = Math.max(Math.abs(rBot.y - rTop.y), 0.001);
    gazeY =
      ((lIris.y - (lTop.y + lBot.y) / 2) / hL +
        (rIris.y - (rTop.y + rBot.y) / 2) / hR);
  }

  return {
    gazeX,
    gazeY,
    downL: Math.max(0, gazeY),
    downR: Math.max(0, gazeY),
    upL: Math.max(0, -gazeY),
    upR: Math.max(0, -gazeY),
    headYaw,
    headPitch,
    source: 'iris',
  };
}

/**
 * Pure eye-to-camera precision evaluator.
 * When calibrated (auto-run during countdown or via button), checks each eye's
 * angular drift directly from the personal webcam-lens zero point.
 */
function evaluateEyeToLens(
  raw: RawGazeSample,
  calibration: GazeCalibration | null
): {
  isLooking: boolean;
  direction: GazeDirection;
  deltaH: number;
  deltaV: number;
  offsetX: number;
  offsetY: number;
} {
  if (calibration && raw.source === 'blendshapes') {
    const dx = raw.gazeX - calibration.gazeX;
    // Check both eyes individually so subtle screen-reading immediately flags
    const dDownL = raw.downL - calibration.downL;
    const dDownR = raw.downR - calibration.downR;
    const dDown = (dDownL + dDownR) / 2;

    const dUpL = raw.upL - calibration.upL;
    const dUpR = raw.upR - calibration.upR;
    const dUp = (dUpL + dUpR) / 2;

    const dYaw = raw.headYaw - calibration.headYaw;

    // Razor-tight eye-only tolerances relative to personal lens baseline:
    // - Dropping eyes down slightly to read the screen triggers at +0.095
    // - Shifting eyes horizontally to scan a line triggers at 0.09
    const horizTol = 0.09;
    const downTol = 0.095;
    const upTol = 0.12;
    const yawTol = 0.22;

    const effH = Math.abs(dx);
    const effDown = Math.max(dDown, Math.min(dDownL, dDownR));
    const isSideways = effH > horizTol || Math.abs(dYaw) > yawTol;
    const isDown = effDown > downTol;
    const isUp = dUp > upTol;

    const isLooking = !isSideways && !isDown && !isUp;

    let direction: GazeDirection = 'lens';
    if (!isLooking) {
      if (isSideways && effH >= Math.max(0, effDown)) {
        direction = (dx !== 0 ? dx : dYaw) < 0 ? 'right' : 'left';
      } else if (isDown) {
        direction = 'down';
      } else if (isUp) {
        direction = 'up';
      }
    }

    const signedV = isDown ? effDown : isUp ? -dUp : dDown - dUp;

    return {
      isLooking,
      direction,
      deltaH: Number(effH.toFixed(2)),
      deltaV: Number(signedV.toFixed(2)),
      offsetX: Math.max(-1, Math.min(1, -dx * 4.8)),
      offsetY: Math.max(-1, Math.min(1, signedV * 4.4)),
    };
  }

  // Before calibration: tighter defaults that still catch clear off-lens glances
  const dx = raw.gazeX;
  const dy = (raw.downL + raw.downR) / 2 - (raw.upL + raw.upR) / 2;
  const effH = Math.abs(dx);
  const effDown = (raw.downL + raw.downR) / 2;
  const effUp = (raw.upL + raw.upR) / 2;

  const isSideways = effH > 0.15 || Math.abs(raw.headYaw) > 0.22;
  const isDown = effDown > 0.52;
  const isUp = effUp > 0.42;
  const isLooking = !isSideways && !isDown && !isUp;

  let direction: GazeDirection = 'lens';
  if (!isLooking) {
    if (isSideways && effH >= Math.max(0, effDown - 0.3)) {
      direction = dx < 0 ? 'right' : 'left';
    } else if (isDown) {
      direction = 'down';
    } else {
      direction = 'up';
    }
  }

  return {
    isLooking,
    direction,
    deltaH: Number(effH.toFixed(2)),
    deltaV: Number((dy - 0.24).toFixed(2)),
    offsetX: Math.max(-1, Math.min(1, -dx * 3.2)),
    offsetY: Math.max(-1, Math.min(1, (dy - 0.24) * 2.4)),
  };
}

function averageSamples(samples: RawGazeSample[]): GazeCalibration {
  const n = samples.length;
  const sum = samples.reduce(
    (acc, s) => ({
      gazeX: acc.gazeX + s.gazeX,
      gazeY: acc.gazeY + s.gazeY,
      downL: acc.downL + s.downL,
      downR: acc.downR + s.downR,
      upL: acc.upL + s.upL,
      upR: acc.upR + s.upR,
      headYaw: acc.headYaw + s.headYaw,
      headPitch: acc.headPitch + s.headPitch,
    }),
    { gazeX: 0, gazeY: 0, downL: 0, downR: 0, upL: 0, upR: 0, headYaw: 0, headPitch: 0 }
  );
  return {
    gazeX: sum.gazeX / n,
    gazeY: sum.gazeY / n,
    downL: sum.downL / n,
    downR: sum.downR / n,
    upL: sum.upL / n,
    upR: sum.upR / n,
    headYaw: sum.headYaw / n,
    headPitch: sum.headPitch / n,
  };
}

export function useEyeContact(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  isTracking: boolean
) {
  const [metrics, setMetrics] = useState<EyeContactMetrics>({
    status: 'initializing',
    isLooking: false,
    hasSamples: false,
    eyeContactPct: 0,
    rollingPct: 0,
    gazeShifts: 0,
    gazeDirection: 'lens',
    awayDurationSec: 0,
    screenLookCount: 0,
    longestLookAwaySec: 0,
    isReadingScript: false,
    scriptReadingDetected: false,
    isCalibrated: false,
    deltaH: 0,
    deltaV: 0,
    gazeOffset: { x: 0, y: 0 },
  });

  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);
  const calibrationRef = useRef<GazeCalibration | null>(null);
  const recentRawSamplesRef = useRef<RawGazeSample[]>([]);

  const sessionStartRef = useRef(0);
  const totalSamplesRef = useRef(0);
  const lookingSamplesRef = useRef(0);
  const recentWindowRef = useRef<boolean[]>([]);
  const smoothedLookRef = useRef(true);
  const gazeShiftsRef = useRef(0);
  const lastStateChangeRef = useRef(0);
  const lastUiUpdateRef = useRef(0);

  const awayStartMsRef = useRef<number | null>(null);
  const awayDirectionRef = useRef<GazeDirection>('down');
  const awayGazeXHistoryRef = useRef<number[]>([]);
  const eventsRef = useRef<GazeAwayEvent[]>([]);
  const screenLookCountRef = useRef(0);
  const longestLookAwayMsRef = useRef(0);
  const scriptReadingDetectedRef = useRef(false);

  /**
   * Averages recent eye-gaze frames (up to last 12) while the user stares straight
   * into the webcam lens so the personal zero-point is rock-solid.
   */
  const calibrate = useCallback(() => {
    const buf = recentRawSamplesRef.current;
    if (!buf.length) return false;
    calibrationRef.current = averageSamples(buf);
    // Reset look-away timer on fresh calibration
    awayStartMsRef.current = null;
    awayGazeXHistoryRef.current = [];
    setMetrics((prev) => ({
      ...prev,
      isCalibrated: true,
      awayDurationSec: 0,
      isReadingScript: false,
    }));
    return true;
  }, []);

  const reset = useCallback(() => {
    sessionStartRef.current = performance.now();
    totalSamplesRef.current = 0;
    lookingSamplesRef.current = 0;
    recentWindowRef.current = [];
    smoothedLookRef.current = true;
    gazeShiftsRef.current = 0;
    lastStateChangeRef.current = 0;
    awayStartMsRef.current = null;
    awayGazeXHistoryRef.current = [];
    eventsRef.current = [];
    screenLookCountRef.current = 0;
    longestLookAwayMsRef.current = 0;
    scriptReadingDetectedRef.current = false;
    setMetrics((prev) => ({
      ...prev,
      isLooking: false,
      hasSamples: false,
      eyeContactPct: 0,
      rollingPct: 0,
      gazeShifts: 0,
      gazeDirection: 'lens',
      awayDurationSec: 0,
      screenLookCount: 0,
      longestLookAwaySec: 0,
      isReadingScript: false,
      scriptReadingDetected: false,
      deltaH: 0,
      deltaV: 0,
      gazeOffset: { x: 0, y: 0 },
    }));
  }, []);

  const getFinalGazeSnapshot = useCallback(() => {
    const now = performance.now();
    if (awayStartMsRef.current !== null) {
      const durationMs = now - awayStartMsRef.current;
      if (durationMs >= SUSTAINED_AWAY_MS) {
        const dir = awayDirectionRef.current;
        if (dir !== 'lens') {
          eventsRef.current.push({
            startMs: Math.max(
              0,
              Math.round(awayStartMsRef.current - (sessionStartRef.current || now))
            ),
            durationMs: Math.round(durationMs),
            direction: dir,
            isReadingPattern: scriptReadingDetectedRef.current,
          });
          screenLookCountRef.current += 1;
          longestLookAwayMsRef.current = Math.max(
            longestLookAwayMsRef.current,
            durationMs
          );
        }
      }
    }
    const total = Math.max(totalSamplesRef.current, 1);
    return {
      eyeContactPct:
        totalSamplesRef.current > 0
          ? Math.round((lookingSamplesRef.current / total) * 100)
          : 0,
      gazeShifts: gazeShiftsRef.current,
      screenLookCount: screenLookCountRef.current,
      longestLookAwaySec: Number((longestLookAwayMsRef.current / 1000).toFixed(1)),
      scriptReadingDetected: scriptReadingDetectedRef.current,
      gazeAwayEvents: [...eventsRef.current],
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      const createLandmarker = async (delegate: 'GPU' | 'CPU') => {
        const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);
        return FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL,
            delegate,
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: false,
        });
      };

      try {
        const landmarker = await createLandmarker('GPU');
        if (cancelled) {
          landmarker.close();
          return;
        }
        landmarkerRef.current = landmarker;
        setMetrics((prev) => ({ ...prev, status: 'active' }));
      } catch {
        try {
          const landmarker = await createLandmarker('CPU');
          if (cancelled) {
            landmarker.close();
            return;
          }
          landmarkerRef.current = landmarker;
          setMetrics((prev) => ({ ...prev, status: 'active' }));
        } catch {
          if (!cancelled) {
            setMetrics((prev) => ({ ...prev, status: 'unavailable' }));
          }
        }
      }
    }

    init();

    return () => {
      cancelled = true;
      if (landmarkerRef.current) {
        landmarkerRef.current.close();
        landmarkerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isTracking) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    let stopped = false;

    const tick = () => {
      if (stopped) return;
      const video = videoRef.current;
      const landmarker = landmarkerRef.current;

      if (
        video &&
        landmarker &&
        video.readyState >= 2 &&
        video.currentTime !== lastVideoTimeRef.current
      ) {
        lastVideoTimeRef.current = video.currentTime;
        const now = performance.now();

        try {
          const result = landmarker.detectForVideo(video, now);
          const face = result.faceLandmarks?.[0];
          const blendCategories = result.faceBlendshapes?.[0]?.categories;

          if (face && face.length > 0) {
            const raw = extractRawGaze(face, blendCategories);
            const rawBuf = recentRawSamplesRef.current;
            rawBuf.push(raw);
            if (rawBuf.length > 12) rawBuf.shift();

            const { isLooking, direction, deltaH, deltaV, offsetX, offsetY } =
              evaluateEyeToLens(raw, calibrationRef.current);

            // Short window (4 frames ~0.13s): ignores blinks, catches instant eye shifts
            const win = recentWindowRef.current;
            win.push(isLooking);
            if (win.length > 4) win.shift();

            const recentLookingCount = win.filter(Boolean).length;
            const smoothed = recentLookingCount / win.length >= 0.7;

            totalSamplesRef.current += 1;
            if (smoothed) lookingSamplesRef.current += 1;

            if (smoothed !== smoothedLookRef.current && now - lastStateChangeRef.current > 180) {
              if (!smoothed) {
                gazeShiftsRef.current += 1;
              }
              smoothedLookRef.current = smoothed;
              lastStateChangeRef.current = now;
            }

            let currentAwayMs = 0;
            let isReadingNow = false;

            if (!smoothed) {
              if (awayStartMsRef.current === null) {
                awayStartMsRef.current = now;
                awayDirectionRef.current = direction === 'lens' ? 'down' : direction;
                awayGazeXHistoryRef.current = [raw.gazeX];
              } else {
                currentAwayMs = now - awayStartMsRef.current;
                awayGazeXHistoryRef.current.push(raw.gazeX);
                if (awayGazeXHistoryRef.current.length > 45) {
                  awayGazeXHistoryRef.current.shift();
                }

                // Horizontal eye sweep while looking away > 1.2s = reading a script line
                if (currentAwayMs >= SUSTAINED_AWAY_MS) {
                  const xs = awayGazeXHistoryRef.current;
                  const spread = Math.max(...xs) - Math.min(...xs);
                  if (spread > 0.08) {
                    isReadingNow = true;
                    scriptReadingDetectedRef.current = true;
                  }
                }
              }
            } else if (awayStartMsRef.current !== null) {
              const durationMs = now - awayStartMsRef.current;
              if (durationMs >= SUSTAINED_AWAY_MS) {
                const dir = awayDirectionRef.current;
                const xs = awayGazeXHistoryRef.current;
                const spread = xs.length > 1 ? Math.max(...xs) - Math.min(...xs) : 0;
                const readingFlag = spread > 0.08;
                if (dir !== 'lens') {
                  eventsRef.current.push({
                    startMs: Math.max(
                      0,
                      Math.round(awayStartMsRef.current - (sessionStartRef.current || now))
                    ),
                    durationMs: Math.round(durationMs),
                    direction: dir,
                    isReadingPattern: readingFlag,
                  });
                }
                screenLookCountRef.current += 1;
                longestLookAwayMsRef.current = Math.max(
                  longestLookAwayMsRef.current,
                  durationMs
                );
              }
              awayStartMsRef.current = null;
              awayGazeXHistoryRef.current = [];
            }

            if (now - lastUiUpdateRef.current > 85) {
              lastUiUpdateRef.current = now;
              const total = Math.max(totalSamplesRef.current, 1);
              const pct = (lookingSamplesRef.current / total) * 100;
              const rollPct = (recentLookingCount / win.length) * 100;

              setMetrics((prev) => ({
                ...prev,
                status: 'active',
                isLooking: smoothed,
                hasSamples: true,
                eyeContactPct: Math.round(pct),
                rollingPct: Math.round(rollPct),
                gazeShifts: gazeShiftsRef.current,
                gazeDirection: smoothed ? 'lens' : direction,
                awayDurationSec: Number((currentAwayMs / 1000).toFixed(1)),
                screenLookCount: screenLookCountRef.current,
                longestLookAwaySec: Number(
                  (Math.max(longestLookAwayMsRef.current, currentAwayMs) / 1000).toFixed(1)
                ),
                isReadingScript: isReadingNow,
                scriptReadingDetected: scriptReadingDetectedRef.current,
                deltaH,
                deltaV,
                gazeOffset: { x: offsetX, y: offsetY },
              }));
            }
          } else if (now - lastUiUpdateRef.current > 220) {
            lastUiUpdateRef.current = now;
            setMetrics((prev) => ({
              ...prev,
              status: 'no-face',
              isLooking: false,
            }));
          }
        } catch {
          // Ignore single frame errors
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      stopped = true;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isTracking, videoRef]);

  return { metrics, reset, calibrate, getFinalGazeSnapshot };
}
