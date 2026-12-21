import { useCallback, useEffect, useRef, useState } from 'react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { EyeContactStatus, GazeAwayEvent } from '../types';

export type GazeDirection = 'lens' | 'down' | 'left' | 'right' | 'up';

export interface GazeCalibration {
  gazeX: number;
  gazeY: number;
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
  gazeOffset: { x: number; y: number }; // normalized -1..1 for HUD reticle
}

const MEDIAPIPE_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const FACE_LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Strict threshold: looking away > 1.2s counts as a sustained screen/script glance
const SUSTAINED_AWAY_MS = 1200;

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

interface BlendshapeCategory {
  categoryName: string;
  score: number;
}

interface RawGazeSample {
  /** Signed horizontal eye gaze (-1 = viewer's left, +1 = viewer's right) */
  gazeX: number;
  /** Signed vertical eye gaze (-1 = up, +1 = down at screen) */
  gazeY: number;
  headYaw: number;
  headPitch: number;
  source: 'blendshapes' | 'iris';
  /** Raw horizontal/vertical magnitude from ARKit neural blendshapes */
  horizStrength: number;
  downStrength: number;
  upStrength: number;
}

/**
 * Extracts gaze using MediaPipe's neural ARKit eye-gaze blendshapes (immune to
 * mirroring / landmark-ordering sign bugs) plus safe head-pose orientation.
 */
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

  // Primary path: MediaPipe neural eye-gaze blendshapes (far more accurate!)
  if (categories && categories.length > 0) {
    const score = (name: string) =>
      categories.find((c) => c.categoryName === name)?.score ?? 0;

    const lookDownL = score('eyeLookDownLeft');
    const lookDownR = score('eyeLookDownRight');
    const lookUpL = score('eyeLookUpLeft');
    const lookUpR = score('eyeLookUpRight');
    const lookInL = score('eyeLookInLeft');
    const lookOutL = score('eyeLookOutLeft');
    const lookInR = score('eyeLookInRight');
    const lookOutR = score('eyeLookOutRight');

    // Looking to the camera's left vs right combines both eyes coherently
    const lookSideA = (lookOutL + lookInR) / 2;
    const lookSideB = (lookInL + lookOutR) / 2;
    const gazeX = lookSideB - lookSideA; // signed (-1..1)

    const downStrength = (lookDownL + lookDownR) / 2;
    const upStrength = (lookUpL + lookUpR) / 2;
    const gazeY = downStrength - upStrength; // positive = looking down at screen

    const horizStrength = Math.max(lookSideA, lookSideB);

    return {
      gazeX,
      gazeY,
      headYaw,
      headPitch,
      source: 'blendshapes',
      horizStrength,
      downStrength,
      upStrength,
    };
  }

  // Fallback path: safe abs()-based iris ratio (never divides by negative!)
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

    const eyeSpanL = Math.max(Math.abs(lInner.x - lOuter.x), 0.001);
    const eyeMidXL = (lInner.x + lOuter.x) / 2;
    const eyeSpanR = Math.max(Math.abs(rOuter.x - rInner.x), 0.001);
    const eyeMidXR = (rInner.x + rOuter.x) / 2;

    gazeX = (((lIris.x - eyeMidXL) / eyeSpanL) + ((rIris.x - eyeMidXR) / eyeSpanR)) / 2 * 2;

    const eyeHL = Math.max(Math.abs(lBot.y - lTop.y), 0.001);
    const eyeMidYL = (lTop.y + lBot.y) / 2;
    const eyeHR = Math.max(Math.abs(rBot.y - rTop.y), 0.001);
    const eyeMidYR = (rTop.y + rBot.y) / 2;

    gazeY = (((lIris.y - eyeMidYL) / eyeHL) + ((rIris.y - eyeMidYR) / eyeHR)) / 2 * 2;
  }

  return {
    gazeX,
    gazeY,
    headYaw,
    headPitch,
    source: 'iris',
    horizStrength: Math.abs(gazeX),
    downStrength: Math.max(0, gazeY),
    upStrength: Math.max(0, -gazeY),
  };
}

/**
 * Evaluates true eye-to-camera lens contact.
 * Tolerates slight forward head lean when eyes stay locked on the lens (pic #2),
 * while strictly catching sideways/downward eye drift (pic #1 / script reading).
 */
function evaluateStrictGaze(
  raw: RawGazeSample,
  calibration: GazeCalibration | null
): {
  isLooking: boolean;
  direction: GazeDirection;
  offsetX: number;
  offsetY: number;
} {
  const baseX = calibration ? calibration.gazeX : 0;
  const baseY = calibration ? calibration.gazeY : 0;
  const baseYaw = calibration ? calibration.headYaw : 0;

  // Relative eye gaze delta (mirrored display X matches viewer perspective)
  const dx = raw.gazeX - baseX;
  const dy = raw.gazeY - baseY;
  const dYaw = raw.headYaw - baseYaw;

  if (raw.source === 'blendshapes') {
    // MediaPipe's eyeLookDown baseline naturally sits around 0.20–0.50 on laptop webcams
    // (relaxed upper eyelids read as slight "down"), while actually reading the screen
    // pushes eyeLookDown to 0.60–0.90+. Sideways eye glance stays strictly low (< 0.20).
    const horizThresh = calibration ? 0.18 : 0.21;
    const downThresh = calibration ? 0.24 : 0.58;
    const upThresh = calibration ? 0.28 : 0.45;
    const yawThresh = calibration ? 0.20 : 0.24;

    const effHoriz = Math.abs(dx);
    const effDown = calibration ? Math.max(0, dy) : raw.downStrength;
    const effUp = calibration ? Math.max(0, -dy) : raw.upStrength;

    const isSideways = effHoriz > horizThresh || Math.abs(dYaw) > yawThresh;
    const isDown = effDown > downThresh;
    const isUp = effUp > upThresh;

    const isLooking = !isSideways && !isDown && !isUp;

    let direction: GazeDirection = 'lens';
    if (!isLooking) {
      if (isSideways && effHoriz >= Math.max(0, effDown - 0.35)) {
        direction = (dx !== 0 ? dx : dYaw) < 0 ? 'right' : 'left';
      } else if (isDown) {
        direction = 'down';
      } else if (isUp) {
        direction = 'up';
      } else {
        direction = dYaw < 0 ? 'right' : 'left';
      }
    }

    // Center the reticle dot vertically on natural straight-ahead resting gaze
    const visualDy = calibration ? dy : dy - 0.28;

    return {
      isLooking,
      direction,
      offsetX: Math.max(-1, Math.min(1, -dx * 2.4)),
      offsetY: Math.max(-1, Math.min(1, visualDy * 1.8)),
    };
  }

  // Fallback iris mode
  const isLooking =
    Math.abs(dx) < 0.20 &&
    dy < 0.24 &&
    dy > -0.28 &&
    Math.abs(dYaw) < 0.22;

  let direction: GazeDirection = 'lens';
  if (!isLooking) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      direction = dx < 0 ? 'right' : 'left';
    } else {
      direction = dy > 0 ? 'down' : 'up';
    }
  }

  return {
    isLooking,
    direction,
    offsetX: Math.max(-1, Math.min(1, -dx * 2.5)),
    offsetY: Math.max(-1, Math.min(1, dy * 2.5)),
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
    gazeOffset: { x: 0, y: 0 },
  });

  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);
  const calibrationRef = useRef<GazeCalibration | null>(null);
  const lastRawRef = useRef<RawGazeSample | null>(null);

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

  const calibrate = useCallback(() => {
    const raw = lastRawRef.current;
    if (!raw) return false;
    calibrationRef.current = {
      gazeX: raw.gazeX,
      gazeY: raw.gazeY,
      headYaw: raw.headYaw,
      headPitch: raw.headPitch,
    };
    setMetrics((prev) => ({ ...prev, isCalibrated: true }));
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

  // Load MediaPipe FaceLandmarker with neural eye-gaze blendshapes ENABLED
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

  // Detection loop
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
            lastRawRef.current = raw;

            const { isLooking, direction, offsetX, offsetY } = evaluateStrictGaze(
              raw,
              calibrationRef.current
            );

            // Short window (5 frames ~0.16s) ignores blinks while catching every real glance away
            const win = recentWindowRef.current;
            win.push(isLooking);
            if (win.length > 5) win.shift();

            const recentLookingCount = win.filter(Boolean).length;
            const smoothed = recentLookingCount / win.length >= 0.6;

            totalSamplesRef.current += 1;
            if (smoothed) lookingSamplesRef.current += 1;

            if (smoothed !== smoothedLookRef.current && now - lastStateChangeRef.current > 200) {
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

                // Horizontal eye sweep while looking away > 1.2s = reading text on screen
                if (currentAwayMs >= SUSTAINED_AWAY_MS) {
                  const xs = awayGazeXHistoryRef.current;
                  const spread = Math.max(...xs) - Math.min(...xs);
                  if (spread > 0.14) {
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
                const readingFlag = spread > 0.14;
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

            if (now - lastUiUpdateRef.current > 90) {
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
