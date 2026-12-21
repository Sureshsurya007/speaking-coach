import { useCallback, useEffect, useRef, useState } from 'react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { EyeContactStatus } from '../types';

export interface EyeContactMetrics {
  status: EyeContactStatus;
  isLooking: boolean;
  eyeContactPct: number;
  rollingPct: number;
  gazeShifts: number;
  gazeOffset: { x: number; y: number }; // normalized -1..1 for HUD reticle
}

const MEDIAPIPE_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const FACE_LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Estimates whether the speaker is looking toward the webcam lens using
 * MediaPipe FaceLandmarker iris centers and head orientation.
 */
function evaluateGaze(landmarks: Array<{ x: number; y: number; z: number }>) {
  // Eye corners & eyelids
  const lOuter = landmarks[33];
  const lInner = landmarks[133];
  const rInner = landmarks[362];
  const rOuter = landmarks[263];

  const lTop = landmarks[159];
  const lBottom = landmarks[145];
  const rTop = landmarks[386];
  const rBottom = landmarks[374];

  // Head pose landmarks
  const noseTip = landmarks[1];
  const forehead = landmarks[10];
  const chin = landmarks[152];
  const lCheek = landmarks[234];
  const rCheek = landmarks[454];

  const faceWidth = Math.max(dist(lCheek, rCheek), 0.001);
  const faceHeight = Math.max(dist(forehead, chin), 0.001);

  // Head yaw offset: nose horizontal position relative to cheek midpoint
  const cheekMidX = (lCheek.x + rCheek.x) / 2;
  const headYaw = (noseTip.x - cheekMidX) / (faceWidth * 0.5); // ~0 when facing straight

  // Head pitch offset: nose vertical position relative to forehead-chin midpoint
  const faceMidY = (forehead.y + chin.y) / 2;
  const headPitch = (noseTip.y - faceMidY) / (faceHeight * 0.5); // slightly positive normally

  // Iris ratios (available when 478 landmarks are present)
  let irisOffsetX = 0;
  let irisOffsetY = 0;
  if (landmarks.length >= 474) {
    const lIris = landmarks[468];
    const rIris = landmarks[473];

    const lRatioX = (lIris.x - lOuter.x) / Math.max(lInner.x - lOuter.x, 0.001);
    const rRatioX = (rIris.x - rInner.x) / Math.max(rOuter.x - rInner.x, 0.001);
    const avgRatioX = (lRatioX + rRatioX) / 2;

    const lRatioY = (lIris.y - lTop.y) / Math.max(lBottom.y - lTop.y, 0.001);
    const rRatioY = (rIris.y - rTop.y) / Math.max(rBottom.y - rTop.y, 0.001);
    const avgRatioY = (lRatioY + rRatioY) / 2;

    irisOffsetX = (avgRatioX - 0.5) * 2; // -1..1
    irisOffsetY = (avgRatioY - 0.45) * 2; // -1..1 (slightly above center looks at webcam)
  }

  // Combine head pose and iris gaze gently
  const combinedX = headYaw * 0.65 + irisOffsetX * 0.35;
  const combinedY = (headPitch - 0.06) * 0.6 + irisOffsetY * 0.4;

  // Forgiving thresholds tuned for laptop webcams just above the screen
  const isLooking =
    Math.abs(headYaw) < 0.28 &&
    headPitch > -0.22 &&
    headPitch < 0.34 &&
    Math.abs(combinedX) < 0.32 &&
    Math.abs(combinedY) < 0.38;

  return {
    isLooking,
    gazeOffset: {
      x: Math.max(-1, Math.min(1, combinedX * 2.2)),
      y: Math.max(-1, Math.min(1, combinedY * 2.2)),
    },
  };
}

export function useEyeContact(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  isTracking: boolean
) {
  const [metrics, setMetrics] = useState<EyeContactMetrics>({
    status: 'initializing',
    isLooking: true,
    eyeContactPct: 100,
    rollingPct: 100,
    gazeShifts: 0,
    gazeOffset: { x: 0, y: 0 },
  });

  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);

  // Accumulated session stats
  const totalSamplesRef = useRef(0);
  const lookingSamplesRef = useRef(0);
  const recentWindowRef = useRef<boolean[]>([]);
  const smoothedLookRef = useRef(true);
  const gazeShiftsRef = useRef(0);
  const lastStateChangeRef = useRef(0);
  const lastUiUpdateRef = useRef(0);

  const reset = useCallback(() => {
    totalSamplesRef.current = 0;
    lookingSamplesRef.current = 0;
    recentWindowRef.current = [];
    smoothedLookRef.current = true;
    gazeShiftsRef.current = 0;
    lastStateChangeRef.current = 0;
    setMetrics((prev) => ({
      ...prev,
      isLooking: true,
      eyeContactPct: 100,
      rollingPct: 100,
      gazeShifts: 0,
      gazeOffset: { x: 0, y: 0 },
    }));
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
        // Fallback to CPU if GPU delegate fails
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

  // Run detection loop when video is ready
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
            const { isLooking, gazeOffset } = evaluateGaze(face);

            // Short sliding window (last 18 frames ~0.6s) to ignore natural blinks
            const win = recentWindowRef.current;
            win.push(isLooking);
            if (win.length > 18) win.shift();

            const recentLookingCount = win.filter(Boolean).length;
            const smoothed = recentLookingCount / win.length >= 0.45;

            totalSamplesRef.current += 1;
            if (smoothed) lookingSamplesRef.current += 1;

            if (smoothed !== smoothedLookRef.current && now - lastStateChangeRef.current > 450) {
              if (!smoothed) {
                gazeShiftsRef.current += 1;
              }
              smoothedLookRef.current = smoothed;
              lastStateChangeRef.current = now;
            }

            // Throttle React state updates to ~10 Hz
            if (now - lastUiUpdateRef.current > 100) {
              lastUiUpdateRef.current = now;
              const total = Math.max(totalSamplesRef.current, 1);
              const pct = (lookingSamplesRef.current / total) * 100;
              const rollPct = (recentLookingCount / win.length) * 100;

              setMetrics({
                status: 'active',
                isLooking: smoothed,
                eyeContactPct: Math.round(pct),
                rollingPct: Math.round(rollPct),
                gazeShifts: gazeShiftsRef.current,
                gazeOffset,
              });
            }
          } else if (now - lastUiUpdateRef.current > 250) {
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

  return { metrics, reset };
}
