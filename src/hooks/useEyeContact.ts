import { useCallback, useEffect, useRef, useState } from 'react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { EyeContactStatus, GazeAwayEvent } from '../types';

export type GazeDirection = 'lens' | 'down' | 'left' | 'right' | 'up';

export interface GazeCalibration {
  irisX: number;
  irisY: number;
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
  awayDurationSec: number; // continuous seconds currently away from lens
  screenLookCount: number; // sustained look-aways > 1.2s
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

interface RawGazeSample {
  irisX: number;
  irisY: number;
  headYaw: number;
  headPitch: number;
  hasIris: boolean;
}

function extractRawGaze(
  landmarks: Array<{ x: number; y: number; z: number }>
): RawGazeSample {
  const lOuter = landmarks[33];
  const lInner = landmarks[133];
  const rInner = landmarks[362];
  const rOuter = landmarks[263];

  const lTop = landmarks[159];
  const lBottom = landmarks[145];
  const rTop = landmarks[386];
  const rBottom = landmarks[374];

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

  let irisX = 0.5;
  let irisY = 0.4;
  const hasIris = landmarks.length >= 474;

  if (hasIris) {
    const lIris = landmarks[468];
    const rIris = landmarks[473];

    const lRatioX = (lIris.x - lOuter.x) / Math.max(lInner.x - lOuter.x, 0.001);
    const rRatioX = (rIris.x - rInner.x) / Math.max(rOuter.x - rInner.x, 0.001);
    irisX = (lRatioX + rRatioX) / 2;

    const lRatioY = (lIris.y - lTop.y) / Math.max(lBottom.y - lTop.y, 0.001);
    const rRatioY = (rIris.y - rTop.y) / Math.max(rBottom.y - rTop.y, 0.001);
    irisY = (lRatioY + rRatioY) / 2;
  }

  return { irisX, irisY, headYaw, headPitch, hasIris };
}

/**
 * Strict eye-to-camera evaluator.
 * Designed to catch looking down/sideways at a script on screen, not just big head turns.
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
  // Expected lens-centered baseline (calibrated if user clicked Calibrate, otherwise strict webcam defaults)
  const baseIrisX = calibration ? calibration.irisX : 0.5;
  const baseIrisY = calibration ? calibration.irisY : 0.39; // looking directly at top-bezel lens lifts iris slightly
  const baseYaw = calibration ? calibration.headYaw : 0.0;
  const basePitch = calibration ? calibration.headPitch : 0.04;

  const dYaw = raw.headYaw - baseYaw;
  const dPitch = raw.headPitch - basePitch;
  const dIrisX = raw.hasIris ? raw.irisX - baseIrisX : 0;
  const dIrisY = raw.hasIris ? raw.irisY - baseIrisY : 0;

  // Tight iris-weighted deviation (catches eye-only reading on screen even when head stays still!)
  const combinedX = raw.hasIris ? dIrisX * 0.72 + dYaw * 0.28 : dYaw;
  const combinedY = raw.hasIris ? dIrisY * 0.74 + dPitch * 0.26 : dPitch;

  // Strict thresholds (calibrated mode is even tighter)
  const maxIrisX = calibration ? 0.08 : 0.095;
  const maxIrisDown = calibration ? 0.09 : 0.11; // looking down at screen / notes
  const maxIrisUp = calibration ? 0.1 : 0.12;
  const maxYaw = calibration ? 0.16 : 0.18;
  const maxPitchDown = calibration ? 0.13 : 0.15;
  const maxPitchUp = calibration ? 0.14 : 0.16;

  const lookingHorizontally =
    Math.abs(dYaw) <= maxYaw && (!raw.hasIris || Math.abs(dIrisX) <= maxIrisX);
  const lookingVertically =
    dPitch <= maxPitchDown &&
    dPitch >= -maxPitchUp &&
    (!raw.hasIris || (dIrisY <= maxIrisDown && dIrisY >= -maxIrisUp));

  const isLooking = lookingHorizontally && lookingVertically;

  let direction: GazeDirection = 'lens';
  if (!isLooking) {
    if (dIrisY > maxIrisDown || dPitch > maxPitchDown) {
      direction = 'down';
    } else if (dIrisY < -maxIrisUp || dPitch < -maxPitchUp) {
      direction = 'up';
    } else if (combinedX < 0) {
      direction = 'left';
    } else {
      direction = 'right';
    }
  }

  return {
    isLooking,
    direction,
    offsetX: Math.max(-1, Math.min(1, combinedX * 8.5)),
    offsetY: Math.max(-1, Math.min(1, combinedY * 7.5)),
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

  // Accumulated session stats
  const sessionStartRef = useRef(0);
  const totalSamplesRef = useRef(0);
  const lookingSamplesRef = useRef(0);
  const recentWindowRef = useRef<boolean[]>([]);
  const smoothedLookRef = useRef(true);
  const gazeShiftsRef = useRef(0);
  const lastStateChangeRef = useRef(0);
  const lastUiUpdateRef = useRef(0);

  // Sustained look-away & reading-pattern tracking
  const awayStartMsRef = useRef<number | null>(null);
  const awayDirectionRef = useRef<GazeDirection>('down');
  const awayIrisXHistoryRef = useRef<number[]>([]);
  const eventsRef = useRef<GazeAwayEvent[]>([]);
  const screenLookCountRef = useRef(0);
  const longestLookAwayMsRef = useRef(0);
  const scriptReadingDetectedRef = useRef(false);

  const calibrate = useCallback(() => {
    const raw = lastRawRef.current;
    if (!raw) return false;
    calibrationRef.current = {
      irisX: raw.irisX,
      irisY: raw.irisY,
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
    awayIrisXHistoryRef.current = [];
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
    // Close any open look-away window at finish
    const now = performance.now();
    if (awayStartMsRef.current !== null) {
      const durationMs = now - awayStartMsRef.current;
      if (durationMs >= SUSTAINED_AWAY_MS) {
        const dir = awayDirectionRef.current;
        if (dir !== 'lens') {
          eventsRef.current.push({
            startMs: Math.max(0, Math.round(awayStartMsRef.current - sessionStartRef.current)),
            durationMs: Math.round(durationMs),
            direction: dir,
            isReadingPattern: scriptReadingDetectedRef.current,
          });
          screenLookCountRef.current += 1;
          longestLookAwayMsRef.current = Math.max(longestLookAwayMsRef.current, durationMs);
        }
      }
    }
    const total = Math.max(totalSamplesRef.current, 1);
    return {
      eyeContactPct: totalSamplesRef.current > 0
        ? Math.round((lookingSamplesRef.current / total) * 100)
        : 0,
      gazeShifts: gazeShiftsRef.current,
      screenLookCount: screenLookCountRef.current,
      longestLookAwaySec: Number((longestLookAwayMsRef.current / 1000).toFixed(1)),
      scriptReadingDetected: scriptReadingDetectedRef.current,
      gazeAwayEvents: [...eventsRef.current],
    };
  }, []);

  // Load MediaPipe FaceLandmarker once
  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);
        if (cancelled) return;

        const landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
        });

        if (cancelled) {
          landmarker.close();
          return;
        }
        landmarkerRef.current = landmarker;
        setMetrics((prev) => ({ ...prev, status: 'active' }));
      } catch {
        try {
          const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);
          if (cancelled) return;
          const landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: FACE_LANDMARKER_MODEL,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numFaces: 1,
          });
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

          if (face && face.length > 0) {
            const raw = extractRawGaze(face);
            lastRawRef.current = raw;

            const { isLooking, direction, offsetX, offsetY } = evaluateStrictGaze(
              raw,
              calibrationRef.current
            );

            // Very short window (6 frames ~0.2s) — ignores a quick blink, catches every real glance away
            const win = recentWindowRef.current;
            win.push(isLooking);
            if (win.length > 6) win.shift();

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

            // Track sustained look-away duration and horizontal reading saccades
            let currentAwayMs = 0;
            let isReadingNow = false;

            if (!smoothed) {
              if (awayStartMsRef.current === null) {
                awayStartMsRef.current = now;
                awayDirectionRef.current = direction === 'lens' ? 'down' : direction;
                awayIrisXHistoryRef.current = [raw.irisX];
              } else {
                currentAwayMs = now - awayStartMsRef.current;
                awayIrisXHistoryRef.current.push(raw.irisX);
                if (awayIrisXHistoryRef.current.length > 45) {
                  awayIrisXHistoryRef.current.shift();
                }

                // Detect horizontal eye sweep (script reading pattern) while looking off-lens > 1.2s
                if (currentAwayMs >= SUSTAINED_AWAY_MS) {
                  const xs = awayIrisXHistoryRef.current;
                  const spread = Math.max(...xs) - Math.min(...xs);
                  // Significant side-to-side scan while looking down/away = likely reading text
                  if (spread > 0.045) {
                    isReadingNow = true;
                    scriptReadingDetectedRef.current = true;
                  }
                }
              }
            } else if (awayStartMsRef.current !== null) {
              const durationMs = now - awayStartMsRef.current;
              if (durationMs >= SUSTAINED_AWAY_MS) {
                const dir = awayDirectionRef.current;
                const xs = awayIrisXHistoryRef.current;
                const spread = xs.length > 1 ? Math.max(...xs) - Math.min(...xs) : 0;
                const readingFlag = spread > 0.045;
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
              awayIrisXHistoryRef.current = [];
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
