import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Eye,
  EyeOff,
  Gauge,
  MessageSquareWarning,
  Mic,
  PauseCircle,
  Square,
  VideoOff,
} from 'lucide-react';
import type {
  CoachSettings,
  InterviewQuestion,
  SessionSummary,
  TimeSeriesPoint,
} from '../types';
import { useEyeContact } from '../hooks/useEyeContact';
import { useSpeechAndAudio } from '../hooks/useSpeechAndAudio';
import { tokenizeWithFillers } from '../utils/fillerDetector';
import { buildSessionSummary } from '../utils/coachingEngine';

interface LiveStudioViewProps {
  question: InterviewQuestion;
  settings: CoachSettings;
  onComplete: (session: SessionSummary) => void;
  onCancel: () => void;
}

const VIDEO_DEVICE_KEY = 'speaking_coach_video_device_v1';

const VIRTUAL_CAMERA_RE =
  /phone link|link to windows|windows virtual|continuity|iriun|droidcam|camo|obs virtual|snap camera|epoccam|virtual camera/i;

const PREFERRED_PC_CAMERA_RE =
  /integrated|webcam|internal|built-in|hd camera|hd webcam|usb|facetime|front|user|chicony|logitech|brio|c920|c922/i;

function isVirtualCamera(label: string): boolean {
  return VIRTUAL_CAMERA_RE.test(label);
}

function pickPreferredCamera(
  cameras: MediaDeviceInfo[],
  savedId: string | null
): MediaDeviceInfo | undefined {
  if (!cameras.length) return undefined;
  if (savedId) {
    const saved = cameras.find((c) => c.deviceId === savedId);
    if (saved) return saved;
  }
  const physical = cameras.filter((c) => !isVirtualCamera(c.label));
  if (physical.length > 0) {
    return (
      physical.find((c) => PREFERRED_PC_CAMERA_RE.test(c.label)) ?? physical[0]
    );
  }
  return cameras[0];
}

function shortCameraLabel(label: string, index: number): string {
  if (!label) return `Camera ${index + 1}`;
  return label.length > 26 ? `${label.slice(0, 24)}…` : label;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const LiveStudioView: React.FC<LiveStudioViewProps> = ({
  question,
  settings,
  onComplete,
  onCancel,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>(() => {
    try {
      return localStorage.getItem(VIDEO_DEVICE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [showCameraMenu, setShowCameraMenu] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(3);
  const [flashFiller, setFlashFiller] = useState<string | null>(null);
  const hasBootstrappedCameraRef = useRef(false);

  const timelineRef = useRef<TimeSeriesPoint[]>([]);
  const startMsRef = useRef<number>(0);

  const {
    metrics: eyeMetrics,
    reset: resetEye,
    calibrate: calibrateEye,
    getFinalGazeSnapshot,
  } = useEyeContact(videoRef, Boolean(stream));

  const {
    state: speech,
    reset: resetSpeech,
    getFinalSnapshot,
  } = useSpeechAndAudio({
    stream,
    isRecording,
    pauseThresholdMs: settings.pauseThresholdMs,
  });

  // Refs for latest metrics in timeline sampler
  const latestRef = useRef({
    wpm: 0,
    eyePct: 100,
    isLooking: true,
    audioLevel: 0,
    eyeShifts: 0,
  });
  latestRef.current = {
    wpm: speech.liveWpm,
    eyePct: eyeMetrics.eyeContactPct,
    isLooking: eyeMetrics.isLooking,
    audioLevel: speech.audioLevel,
    eyeShifts: eyeMetrics.gazeShifts,
  };

  const attachStream = useCallback(async (nextStream: MediaStream) => {
    // Stop any previous video/audio tracks cleanly
    if (streamRef.current && streamRef.current !== nextStream) {
      streamRef.current.getTracks().forEach((t) => t.stop());
    }
    streamRef.current = nextStream;
    setStream(nextStream);
    if (videoRef.current) {
      videoRef.current.srcObject = nextStream;
      await videoRef.current.play().catch(() => {});
    }
  }, []);

  const openCamera = useCallback(
    async (deviceId?: string): Promise<MediaStream> => {
      const videoConstraints: MediaTrackConstraints = deviceId
        ? {
            deviceId: { exact: deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          }
        : {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: 'user',
          };

      try {
        return await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch {
        // Retry with looser constraints (helps on some phones / webcams)
        return await navigator.mediaDevices.getUserMedia({
          video: deviceId ? { deviceId: { exact: deviceId } } : true,
          audio: true,
        });
      }
    },
    []
  );

  // Switch camera live without ending the mock interview
  const handleSwitchCamera = useCallback(
    async (deviceId: string) => {
      setShowCameraMenu(false);
      setSelectedCameraId(deviceId);
      try {
        localStorage.setItem(VIDEO_DEVICE_KEY, deviceId);
      } catch {
        // ignore storage errors
      }
      try {
        const nextStream = await openCamera(deviceId);
        await attachStream(nextStream);
        setMediaError(null);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to switch to selected camera.';
        setMediaError(msg);
      }
    },
    [attachStream, openCamera]
  );

  // Request camera + microphone, automatically preferring a physical PC webcam over Phone Link
  useEffect(() => {
    let cancelled = false;

    async function startMedia() {
      try {
        // Check saved preference first
        let savedId: string | null = null;
        try {
          savedId = localStorage.getItem(VIDEO_DEVICE_KEY);
        } catch {
          savedId = null;
        }

        // Pre-enumerate to see if labels are already available (returning user)
        const initialDevices = await navigator.mediaDevices
          .enumerateDevices()
          .catch(() => []);
        const initialCams = initialDevices.filter((d) => d.kind === 'videoinput');
        const preferredBefore = pickPreferredCamera(initialCams, savedId);

        let activeStream = await openCamera(
          preferredBefore?.label ? preferredBefore.deviceId : undefined
        );
        if (cancelled) {
          activeStream.getTracks().forEach((t) => t.stop());
          return;
        }

        // Now that permission is granted, enumerate again to get full camera labels
        const allDevices = await navigator.mediaDevices
          .enumerateDevices()
          .catch(() => []);
        const camList = allDevices.filter((d) => d.kind === 'videoinput');
        setCameras(camList);

        const activeVideoTrack = activeStream.getVideoTracks()[0];
        const activeLabel = activeVideoTrack?.label ?? '';
        const activeDeviceId = activeVideoTrack?.getSettings()?.deviceId ?? '';

        // Auto-switch off Windows Phone Link / virtual cameras if a real PC webcam exists
        if (!hasBootstrappedCameraRef.current && camList.length > 1) {
          hasBootstrappedCameraRef.current = true;
          const savedMatches = savedId
            ? camList.find((c) => c.deviceId === savedId)
            : undefined;
          const bestCam = savedMatches ?? pickPreferredCamera(camList, null);

          const shouldSwitch =
            bestCam &&
            bestCam.deviceId !== activeDeviceId &&
            (savedMatches !== undefined || isVirtualCamera(activeLabel));

          if (shouldSwitch && bestCam) {
            try {
              const betterStream = await openCamera(bestCam.deviceId);
              if (!cancelled) {
                activeStream.getTracks().forEach((t) => t.stop());
                activeStream = betterStream;
                setSelectedCameraId(bestCam.deviceId);
                try {
                  localStorage.setItem(VIDEO_DEVICE_KEY, bestCam.deviceId);
                } catch {
                  // ignore
                }
              } else {
                betterStream.getTracks().forEach((t) => t.stop());
              }
            } catch {
              // Keep initial stream if switching fails
            }
          } else if (activeDeviceId) {
            setSelectedCameraId(activeDeviceId);
          }
        } else if (activeDeviceId) {
          setSelectedCameraId(activeDeviceId);
        }

        if (cancelled) {
          activeStream.getTracks().forEach((t) => t.stop());
          return;
        }
        await attachStream(activeStream);
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Camera or microphone permission was denied.';
          setMediaError(msg);
          setCountdown(null);
        }
      }
    }

    startMedia();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [attachStream, openCamera]);

  // 3-2-1 countdown once media stream is ready — auto-calibrates eye-to-lens baseline on GO!
  useEffect(() => {
    if (!stream || countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      calibrateEye(); // locks exact personal eye-to-camera lens baseline
      resetEye();
      resetSpeech();
      timelineRef.current = [];
      startMsRef.current = performance.now();
      setIsRecording(true);
      return;
    }
    const timer = window.setTimeout(() => setCountdown(countdown - 1), 950);
    return () => window.clearTimeout(timer);
  }, [stream, countdown, calibrateEye, resetEye, resetSpeech]);

  // Elapsed timer + timeline sampler (every 2s)
  useEffect(() => {
    if (!isRecording) return;

    const timer = window.setInterval(() => {
      const sec = (performance.now() - startMsRef.current) / 1000;
      setElapsedSec(sec);
      if (Math.floor(sec) > 0 && Math.floor(sec) % 2 === 0) {
        const last = timelineRef.current[timelineRef.current.length - 1];
        const t = Math.floor(sec);
        if (!last || last.timeSec !== t) {
          timelineRef.current.push({
            timeSec: t,
            wpm: latestRef.current.wpm,
            eyeContact: latestRef.current.eyePct,
            isLooking: latestRef.current.isLooking,
            audioLevel: latestRef.current.audioLevel,
          });
        }
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [isRecording]);

  // Flash badge briefly whenever a new filler word is caught
  useEffect(() => {
    if (!speech.latestFiller) return;
    setFlashFiller(speech.latestFiller.phrase);
    const t = window.setTimeout(() => setFlashFiller(null), 1300);
    return () => window.clearTimeout(t);
  }, [speech.latestFiller?.id]);

  const handleFinish = () => {
    setIsRecording(false);
    const { transcript: finalTranscript, pauses: finalPauses } = getFinalSnapshot();
    const gazeSnap = getFinalGazeSnapshot();

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    } else if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }

    const summary = buildSessionSummary({
      question,
      durationSec: Math.max(elapsedSec, 1),
      transcript: finalTranscript,
      pauses: finalPauses,
      timeline: timelineRef.current,
      eyeContactPct: gazeSnap.eyeContactPct,
      gazeShifts: gazeSnap.gazeShifts,
      screenLookCount: gazeSnap.screenLookCount,
      longestLookAwaySec: gazeSnap.longestLookAwaySec,
      scriptReadingDetected: gazeSnap.scriptReadingDetected,
      gazeAwayEvents: gazeSnap.gazeAwayEvents,
      settings,
    });

    onComplete(summary);
  };

  // Status helpers for HUD coloring
  const paceStatus =
    speech.liveWpm === 0
      ? 'neutral'
      : speech.liveWpm < settings.targetWpmMin
      ? 'low'
      : speech.liveWpm > settings.targetWpmMax
      ? 'high'
      : 'good';

  const eyeGaugeRadius = 30;
  const eyeCircumference = 2 * Math.PI * eyeGaugeRadius;
  const eyeDashOffset =
    eyeCircumference - (eyeMetrics.eyeContactPct / 100) * eyeCircumference;

  const pacePercent = Math.min(100, Math.max(0, (speech.liveWpm / 220) * 100));
  const optimalMinPct = (settings.targetWpmMin / 220) * 100;
  const optimalMaxPct = (settings.targetWpmMax / 220) * 100;

  const liveCaptionRaw = [
    ...speech.transcript.slice(-2).map((s) => s.text),
    speech.interimText,
  ]
    .filter(Boolean)
    .join(' ');
  const captionTokens = tokenizeWithFillers(liveCaptionRaw.slice(-240));

  const longPauseActive =
    isRecording && speech.currentSilenceSec * 1000 >= settings.pauseThresholdMs;

  if (mediaError) {
    return (
      <div className="error-stage">
        <div className="error-card">
          <VideoOff size={36} className="text-rose mb-3" />
          <h2>Camera &amp; Mic Needed</h2>
          <p>{mediaError}</p>
          <p className="field-hint mt-2">
            Allow camera and microphone permissions in your browser address bar, or return to setup to preview a demo session.
          </p>
          <div className="flex gap-3 mt-4 justify-center">
            <button className="btn btn-secondary" onClick={onCancel}>
              Back to Setup
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="studio-container">
      <div className="video-stage">
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="studio-video"
        />

        {/* Subtle edge vignette so HUD glass reads cleanly */}
        <div className="video-vignette" />

        {/* Gaze alignment border pulse: amber on quick glance, rose when reading screen > 1.2s */}
        {isRecording && eyeMetrics.status === 'active' && !eyeMetrics.isLooking && (
          <div
            className={`gaze-alert-frame ${
              eyeMetrics.awayDurationSec >= 1.2 ? 'gaze-alert-severe' : ''
            }`}
          />
        )}

        {/* Sustained Screen-Reading Alert Banner */}
        {isRecording &&
          eyeMetrics.status === 'active' &&
          !eyeMetrics.isLooking &&
          eyeMetrics.awayDurationSec >= 1.2 && (
            <div className="gaze-warning-toast">
              <EyeOff size={15} />
              <span>
                {eyeMetrics.isReadingScript
                  ? `Possible script reading (${eyeMetrics.awayDurationSec.toFixed(1)}s)`
                  : eyeMetrics.gazeDirection === 'down'
                  ? `Looking at screen (${eyeMetrics.awayDurationSec.toFixed(1)}s) — look at lens`
                  : `Looking ${eyeMetrics.gazeDirection} (${eyeMetrics.awayDurationSec.toFixed(1)}s) — look at lens`}
              </span>
            </div>
          )}

        {/* Top HUD Bar */}
        <div className="hud-top">
          <div className="hud-pill hud-rec-pill">
            <span className={`rec-dot ${isRecording ? 'rec-dot-active' : ''}`} />
            <span className="mono">{formatTime(elapsedSec)}</span>
            <span className="hud-muted">/ {formatTime(question.recommendedSeconds)}</span>
          </div>

          <div className="hud-prompt-pill">
            <span className={`badge badge-${question.category.toLowerCase()}`}>
              {question.category}
            </span>
            <span className="hud-prompt-text">{question.prompt}</span>
          </div>

          <div className="flex items-center gap-2">
            {cameras.length > 0 && (
              <div className="camera-switcher-wrap">
                <button
                  type="button"
                  className="btn btn-ghost-dark btn-sm"
                  onClick={() => setShowCameraMenu((v) => !v)}
                  title="Switch camera (PC webcam / phone / external)"
                >
                  <Camera size={14} />
                  <span className="cam-btn-label">Camera</span>
                </button>
                {showCameraMenu && (
                  <div className="camera-menu">
                    <div className="camera-menu-title">Select Camera</div>
                    {cameras.map((cam, idx) => {
                      const active = cam.deviceId === selectedCameraId;
                      const virt = isVirtualCamera(cam.label);
                      return (
                        <button
                          key={cam.deviceId || idx}
                          type="button"
                          className={`camera-menu-item ${active ? 'camera-menu-item-active' : ''}`}
                          onClick={() => handleSwitchCamera(cam.deviceId)}
                        >
                          <span>{shortCameraLabel(cam.label, idx)}</span>
                          {virt && <span className="cam-tag-virt">Phone / Virtual</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <button className="btn btn-ghost-dark btn-sm" onClick={onCancel}>
              Cancel
            </button>
            <button
              className="btn btn-danger btn-sm"
              onClick={handleFinish}
              disabled={!isRecording}
            >
              <Square size={13} fill="currentColor" />
              Finish &amp; Coach
            </button>
          </div>
        </div>

        {/* Countdown Overlay */}
        {countdown !== null && (
          <div className="countdown-overlay">
            <div className="countdown-ring">
              <span className="countdown-num">{countdown > 0 ? countdown : 'GO'}</span>
              <span className="countdown-sub">
                Stare directly into your webcam lens to auto-calibrate
              </span>
            </div>
          </div>
        )}

        {/* Left Floating HUD Rail: Pace, Fillers, Pauses */}
        <div className="hud-rail hud-rail-left">
          {/* Pace Card */}
          <div className={`hud-card hud-pace-${paceStatus}`}>
            <div className="hud-card-head">
              <Gauge size={14} />
              <span>PACE</span>
              <span className="hud-status-tag">
                {paceStatus === 'good'
                  ? 'Optimal'
                  : paceStatus === 'high'
                  ? 'Slow down'
                  : paceStatus === 'low'
                  ? 'Speed up'
                  : 'Listening'}
              </span>
            </div>
            <div className="hud-big-value">
              <span className="mono">{speech.liveWpm}</span>
              <span className="hud-unit">WPM</span>
            </div>
            <div className="pace-track">
              <div
                className="pace-optimal-zone"
                style={{
                  left: `${optimalMinPct}%`,
                  width: `${optimalMaxPct - optimalMinPct}%`,
                }}
              />
              <div
                className="pace-marker"
                style={{ left: `${pacePercent}%` }}
              />
            </div>
            <div className="pace-labels mono">
              <span>{settings.targetWpmMin}</span>
              <span>target</span>
              <span>{settings.targetWpmMax}</span>
            </div>
          </div>

          {/* Filler Word Card */}
          <div className={`hud-card ${flashFiller ? 'hud-card-flash-amber' : ''}`}>
            <div className="hud-card-head">
              <MessageSquareWarning size={14} />
              <span>FILLER WORDS</span>
              {flashFiller && (
                <span className="filler-flash-pill">+{flashFiller}</span>
              )}
            </div>
            <div className="hud-big-value">
              <span className="mono">{speech.fillerCount}</span>
              <span className="hud-unit">
                {elapsedSec > 10
                  ? `${((speech.fillerCount / elapsedSec) * 60).toFixed(1)}/m`
                  : 'total'}
              </span>
            </div>
            {Object.keys(speech.fillerBreakdown).length > 0 && (
              <div className="hud-mini-tags">
                {Object.entries(speech.fillerBreakdown)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 3)
                  .map(([word, count]) => (
                    <span key={word} className="mini-filler-tag">
                      {word} ×{count}
                    </span>
                  ))}
              </div>
            )}
          </div>

          {/* Pause Card */}
          <div className={`hud-card ${longPauseActive ? 'hud-card-flash-sky' : ''}`}>
            <div className="hud-card-head">
              <PauseCircle size={14} />
              <span>PAUSES</span>
              {longPauseActive && (
                <span className="pause-live-pill">
                  {speech.currentSilenceSec.toFixed(1)}s
                </span>
              )}
            </div>
            <div className="hud-big-value">
              <span className="mono">{speech.pauses.length}</span>
              <span className="hud-unit">
                {speech.pauses.filter((p) => p.kind === 'long').length} long
              </span>
            </div>
          </div>
        </div>

        {/* Right Floating HUD Rail: Eye Contact & Mic */}
        <div className="hud-rail hud-rail-right">
          <div
            className={`hud-card hud-eye-card ${
              eyeMetrics.status === 'active' && eyeMetrics.hasSamples
                ? eyeMetrics.isLooking
                  ? 'hud-eye-good'
                  : eyeMetrics.awayDurationSec >= 1.2
                  ? 'hud-eye-bad'
                  : ''
                : ''
            }`}
          >
            <div className="hud-card-head">
              {eyeMetrics.isLooking ? <Eye size={14} /> : <EyeOff size={14} />}
              <span>EYE CONTACT</span>
            </div>

            <div className="eye-gauge-wrap">
              <svg width="80" height="80" viewBox="0 0 80 80">
                <circle
                  cx="40"
                  cy="40"
                  r={eyeGaugeRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="7"
                />
                <circle
                  cx="40"
                  cy="40"
                  r={eyeGaugeRadius}
                  fill="none"
                  stroke={
                    eyeMetrics.status !== 'active' || !eyeMetrics.hasSamples
                      ? '#94a3b8'
                      : eyeMetrics.eyeContactPct >= 50
                      ? '#10b981'
                      : eyeMetrics.eyeContactPct >= 35
                      ? '#f59e0b'
                      : '#f43f5e'
                  }
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={eyeCircumference}
                  strokeDashoffset={eyeDashOffset}
                  transform="rotate(-90 40 40)"
                  style={{ transition: 'stroke-dashoffset 0.2s ease' }}
                />
              </svg>
              <div className="eye-gauge-center mono">
                {eyeMetrics.status === 'initializing' || !eyeMetrics.hasSamples
                  ? '—'
                  : `${eyeMetrics.eyeContactPct}%`}
              </div>
            </div>

            {/* Live Gaze Reticle */}
            <div className="gaze-reticle-box" title="Live gaze direction relative to lens">
              <div className="gaze-crosshair-h" />
              <div className="gaze-crosshair-v" />
              <div className="gaze-target-ring" />
              <div
                className={`gaze-dot ${
                  eyeMetrics.isLooking
                    ? 'gaze-dot-on'
                    : eyeMetrics.awayDurationSec >= 1.2
                    ? 'gaze-dot-severe'
                    : 'gaze-dot-off'
                }`}
                style={{
                  transform: `translate(${eyeMetrics.gazeOffset.x * 28}px, ${
                    eyeMetrics.gazeOffset.y * 16
                  }px)`,
                }}
              />
            </div>

            <div className="hud-eye-caption">
              {eyeMetrics.status === 'initializing' && 'Loading gaze tracker…'}
              {eyeMetrics.status === 'unavailable' && 'Gaze model unavailable'}
              {eyeMetrics.status === 'no-face' && 'Center your face in frame'}
              {eyeMetrics.status === 'active' &&
                (eyeMetrics.isLooking
                  ? 'Locked on lens'
                  : eyeMetrics.awayDurationSec >= 1.2
                  ? `${eyeMetrics.gazeDirection === 'down' ? 'Screen ↓' : eyeMetrics.gazeDirection.toUpperCase()} · ${eyeMetrics.awayDurationSec.toFixed(1)}s`
                  : `Glance ${eyeMetrics.gazeDirection}`)}
            </div>

            {eyeMetrics.status === 'active' && (
              <>
                <div className="hud-delta-readout mono">
                  {eyeMetrics.isCalibrated ? 'Calibrated' : 'Uncalibrated'} · ΔH {eyeMetrics.deltaH.toFixed(2)} · ΔV {eyeMetrics.deltaV.toFixed(2)}
                </div>
                <button
                  type="button"
                  className="calibrate-btn"
                  onClick={calibrateEye}
                  title="Stare straight into your webcam lens and click to lock exact eye-to-lens zero point"
                >
                  {eyeMetrics.isCalibrated ? 'Recalibrate Lens' : 'Calibrate Lens'}
                </button>
              </>
            )}

            {eyeMetrics.screenLookCount > 0 && (
              <div className="hud-screen-count">
                {eyeMetrics.screenLookCount}× away &gt;1.2s
                {eyeMetrics.scriptReadingDetected ? ' · script?' : ''}
              </div>
            )}
          </div>

          {/* Live Mic Meter */}
          <div className="hud-card hud-mic-card">
            <div className="hud-card-head">
              <Mic size={14} className={speech.isSpeakingNow ? 'text-emerald' : ''} />
              <span>MIC</span>
              <span className="hud-status-tag">
                {speech.isSpeakingNow ? 'Speaking' : 'Quiet'}
              </span>
            </div>
            <div className="vu-bar">
              <div
                className="vu-fill"
                style={{ width: `${speech.audioLevel}%` }}
              />
            </div>
          </div>
        </div>

        {/* Speech API Notice if unsupported */}
        {!speech.speechSupported && (
          <div className="hud-warning-banner">
            <AlertCircle size={15} />
            <span>
              Live transcription requires Chrome, Edge, or Safari. Eye contact &amp; pause tracking are still active.
            </span>
          </div>
        )}

        {/* Bottom Live Captions Bar with speech engine status diagnostics */}
        {settings.showLiveTranscript && speech.speechSupported && (
          <div className="hud-captions">
            <div className="caption-status-row">
              <span
                className={`speech-status-dot ${
                  speech.speechStatus === 'listening'
                    ? 'dot-live'
                    : speech.speechStatus === 'error'
                    ? 'dot-err'
                    : 'dot-wait'
                }`}
              />
              <span className="speech-status-text">
                {speech.speechStatus === 'listening' && 'Live transcription active'}
                {speech.speechStatus === 'restarting' && 'Reconnecting speech…'}
                {speech.speechStatus === 'idle' && 'Speech standby'}
                {speech.speechStatus === 'error' && (speech.speechError || 'Speech error')}
              </span>
            </div>
            {captionTokens.length === 0 ? (
              <span className="hud-muted">
                Start speaking—your live transcript will appear here with filler words highlighted…
              </span>
            ) : (
              <p>
                {captionTokens.map((tok, idx) =>
                  tok.isFiller ? (
                    <mark key={idx} className="filler-mark">
                      {tok.text}
                    </mark>
                  ) : (
                    <span key={idx}>{tok.text}</span>
                  )
                )}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
