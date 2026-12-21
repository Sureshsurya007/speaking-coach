import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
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
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(3);
  const [flashFiller, setFlashFiller] = useState<string | null>(null);

  const timelineRef = useRef<TimeSeriesPoint[]>([]);
  const startMsRef = useRef<number>(0);

  const { metrics: eyeMetrics, reset: resetEye } = useEyeContact(
    videoRef,
    Boolean(stream)
  );

  const { state: speech, reset: resetSpeech } = useSpeechAndAudio({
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

  // Request camera + microphone
  useEffect(() => {
    let activeStream: MediaStream | null = null;
    let cancelled = false;

    async function startMedia() {
      try {
        activeStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        if (cancelled) {
          activeStream.getTracks().forEach((t) => t.stop());
          return;
        }
        setStream(activeStream);
        if (videoRef.current) {
          videoRef.current.srcObject = activeStream;
          await videoRef.current.play().catch(() => {});
        }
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
      if (activeStream) {
        activeStream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // 3-2-1 countdown once media stream is ready
  useEffect(() => {
    if (!stream || countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      resetEye();
      resetSpeech();
      timelineRef.current = [];
      startMsRef.current = performance.now();
      setIsRecording(true);
      return;
    }
    const timer = window.setTimeout(() => setCountdown(countdown - 1), 800);
    return () => window.clearTimeout(timer);
  }, [stream, countdown, resetEye, resetSpeech]);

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
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }

    const finalTranscript = [...speech.transcript];
    if (speech.interimText.trim()) {
      finalTranscript.push({
        id: `seg-final-${Date.now()}`,
        text: speech.interimText.trim(),
        startMs: Math.max(0, Math.round(elapsedSec * 1000 - 2000)),
        endMs: Math.round(elapsedSec * 1000),
        isFinal: true,
      });
    }

    const summary = buildSessionSummary({
      question,
      durationSec: Math.max(elapsedSec, 1),
      transcript: finalTranscript,
      pauses: speech.pauses,
      timeline: timelineRef.current,
      eyeContactPct: eyeMetrics.eyeContactPct,
      gazeShifts: eyeMetrics.gazeShifts,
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

        {/* Subtle gaze alignment border pulse when looking away */}
        {isRecording && eyeMetrics.status === 'active' && !eyeMetrics.isLooking && (
          <div className="gaze-alert-frame" />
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
              <span className="countdown-sub">Look at your webcam lens</span>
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
          <div className="hud-card hud-eye-card">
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
                    eyeMetrics.status !== 'active'
                      ? '#94a3b8'
                      : eyeMetrics.eyeContactPct >= 75
                      ? '#10b981'
                      : eyeMetrics.eyeContactPct >= 50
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
                {eyeMetrics.status === 'initializing'
                  ? '…'
                  : `${eyeMetrics.eyeContactPct}%`}
              </div>
            </div>

            {/* Live Gaze Reticle */}
            <div className="gaze-reticle-box" title="Live gaze direction relative to lens">
              <div className="gaze-crosshair-h" />
              <div className="gaze-crosshair-v" />
              <div className="gaze-target-ring" />
              <div
                className={`gaze-dot ${eyeMetrics.isLooking ? 'gaze-dot-on' : 'gaze-dot-off'}`}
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
                (eyeMetrics.isLooking ? 'Locked on lens' : 'Glancing away')}
            </div>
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

        {/* Bottom Live Captions Bar */}
        {settings.showLiveTranscript && speech.speechSupported && (
          <div className="hud-captions">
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
