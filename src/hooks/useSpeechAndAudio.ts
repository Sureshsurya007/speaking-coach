import { useCallback, useEffect, useRef, useState } from 'react';
import type { PauseEvent, TranscriptSegment } from '../types';
import { countWords, detectFillers } from '../utils/fillerDetector';

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      0: { transcript: string };
    };
  };
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  }
}

export type SpeechEngineStatus =
  | 'idle'
  | 'listening'
  | 'restarting'
  | 'error'
  | 'unsupported';

export interface SpeechAudioState {
  speechSupported: boolean;
  speechStatus: SpeechEngineStatus;
  speechError: string | null;
  transcript: TranscriptSegment[];
  interimText: string;
  wordCount: number;
  liveWpm: number;
  avgWpm: number;
  fillerCount: number;
  fillerBreakdown: Record<string, number>;
  latestFiller: { phrase: string; id: number } | null;
  audioLevel: number; // 0-100
  isSpeakingNow: boolean;
  currentSilenceSec: number;
  pauses: PauseEvent[];
}

function getSpeechLang(): string {
  if (typeof navigator !== 'undefined' && navigator.language?.startsWith('en')) {
    return navigator.language;
  }
  return 'en-US';
}

export function useSpeechAndAudio(options: {
  stream: MediaStream | null;
  isRecording: boolean;
  pauseThresholdMs: number;
}) {
  const { stream, isRecording, pauseThresholdMs } = options;

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  const [state, setState] = useState<SpeechAudioState>({
    speechSupported,
    speechStatus: speechSupported ? 'idle' : 'unsupported',
    speechError: null,
    transcript: [],
    interimText: '',
    wordCount: 0,
    liveWpm: 0,
    avgWpm: 0,
    fillerCount: 0,
    fillerBreakdown: {},
    latestFiller: null,
    audioLevel: 0,
    isSpeakingNow: false,
    currentSilenceSec: 0,
    pauses: [],
  });

  const startTimeRef = useRef<number>(0);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;

  const finalSegmentsRef = useRef<TranscriptSegment[]>([]);
  const lastInterimRef = useRef<string>('');
  const wordTimestampsRef = useRef<number[]>([]);
  const lastFillerCountRef = useRef(0);
  const fillerFlashIdRef = useRef(0);
  const pausesRef = useRef<PauseEvent[]>([]);

  // Audio VAD refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vadIntervalRef = useRef<number | null>(null);
  const hasSpokenRef = useRef(false);
  const silenceStartRef = useRef<number | null>(null);
  const lastSpeechEndMsRef = useRef<number>(0);
  const audioLevelRef = useRef(0);

  const commitInterimAsFinal = useCallback(() => {
    const text = lastInterimRef.current.trim();
    if (!text) return;
    const relNow = Math.max(0, Math.round(performance.now() - (startTimeRef.current || performance.now())));
    const lastPause = pausesRef.current[pausesRef.current.length - 1];
    const attachPause =
      lastPause && relNow - (lastPause.startMs + lastPause.durationMs) < 3500
        ? lastPause.durationMs
        : undefined;

    finalSegmentsRef.current.push({
      id: `seg-flush-${Date.now()}-${finalSegmentsRef.current.length}`,
      text,
      startMs: Math.max(0, relNow - text.length * 60),
      endMs: relNow,
      isFinal: true,
      pauseBeforeMs: attachPause,
    });
    lastInterimRef.current = '';
  }, []);

  /**
   * Returns a guaranteed up-to-date snapshot of transcript & pauses when finishing.
   */
  const getFinalSnapshot = useCallback(() => {
    commitInterimAsFinal();
    return {
      transcript: [...finalSegmentsRef.current],
      pauses: [...pausesRef.current],
    };
  }, [commitInterimAsFinal]);

  const reset = useCallback(() => {
    startTimeRef.current = performance.now();
    finalSegmentsRef.current = [];
    lastInterimRef.current = '';
    wordTimestampsRef.current = [];
    lastFillerCountRef.current = 0;
    pausesRef.current = [];
    hasSpokenRef.current = false;
    silenceStartRef.current = null;
    lastSpeechEndMsRef.current = 0;
    setState((prev) => ({
      ...prev,
      speechError: null,
      transcript: [],
      interimText: '',
      wordCount: 0,
      liveWpm: 0,
      avgWpm: 0,
      fillerCount: 0,
      fillerBreakdown: {},
      latestFiller: null,
      audioLevel: 0,
      isSpeakingNow: false,
      currentSilenceSec: 0,
      pauses: [],
    }));
  }, []);

  const recomputeTextMetrics = useCallback((interim: string) => {
    lastInterimRef.current = interim;
    const now = performance.now();
    const base = startTimeRef.current || now;
    const elapsedMin = Math.max((now - base) / 60000, 1 / 60);

    const finalText = finalSegmentsRef.current.map((s) => s.text).join(' ');
    const combined = `${finalText} ${interim}`.trim();
    const totalWords = countWords(combined);

    while (wordTimestampsRef.current.length < totalWords) {
      wordTimestampsRef.current.push(now);
    }
    const windowStart = now - 15000;
    const recentWords = wordTimestampsRef.current.filter((ts) => ts >= windowStart).length;
    const windowMin = Math.min(elapsedMin, 0.25);
    const rollingWpm = elapsedMin < 0.05 ? 0 : Math.round(recentWords / Math.max(windowMin, 0.05));
    const avgWpm = elapsedMin < 0.05 ? 0 : Math.round(totalWords / elapsedMin);

    const liveWpm = totalWords < 4 ? avgWpm : Math.round(rollingWpm * 0.65 + avgWpm * 0.35);

    const { total: fillerCount, breakdown: fillerBreakdown } = detectFillers(combined);

    let latestFiller: { phrase: string; id: number } | null = null;
    if (fillerCount > lastFillerCountRef.current) {
      const entries = Object.entries(fillerBreakdown);
      const newestPhrase = entries[entries.length - 1]?.[0] ?? 'filler';
      fillerFlashIdRef.current += 1;
      latestFiller = { phrase: newestPhrase, id: fillerFlashIdRef.current };
    }
    lastFillerCountRef.current = fillerCount;

    setState((prev) => ({
      ...prev,
      transcript: [...finalSegmentsRef.current],
      interimText: interim,
      wordCount: totalWords,
      liveWpm: Math.min(liveWpm, 280),
      avgWpm: Math.min(avgWpm, 280),
      fillerCount,
      fillerBreakdown,
      latestFiller: latestFiller ?? prev.latestFiller,
      pauses: [...pausesRef.current],
    }));
  }, []);

  // Audio RMS / Pause Detection (VAD)
  useEffect(() => {
    if (!stream || !isRecording) {
      if (vadIntervalRef.current) {
        window.clearInterval(vadIntervalRef.current);
        vadIntervalRef.current = null;
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) return;

    startTimeRef.current = startTimeRef.current || performance.now();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    // Ensure AudioContext is resumed after autoplay policies
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    audioCtxRef.current = ctx;

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.3;
    source.connect(analyser);

    const buffer = new Uint8Array(analyser.fftSize);
    const SPEECH_THRESHOLD = 9;
    const MIN_PAUSE_MS = 650;

    vadIntervalRef.current = window.setInterval(() => {
      analyser.getByteTimeDomainData(buffer);
      let sumSq = 0;
      for (let i = 0; i < buffer.length; i++) {
        const normalized = (buffer[i] - 128) / 128;
        sumSq += normalized * normalized;
      }
      const rms = Math.sqrt(sumSq / buffer.length);
      const level = Math.min(100, Math.round(rms * 320));
      audioLevelRef.current = level;

      const now = performance.now();
      const relNow = now - startTimeRef.current;
      const speaking = level >= SPEECH_THRESHOLD;

      if (speaking) {
        if (silenceStartRef.current !== null && hasSpokenRef.current) {
          const durationMs = now - silenceStartRef.current;
          if (durationMs >= MIN_PAUSE_MS) {
            const pauseEvent: PauseEvent = {
              startMs: Math.round(silenceStartRef.current - startTimeRef.current),
              durationMs: Math.round(durationMs),
              kind: durationMs >= pauseThresholdMs ? 'long' : 'natural',
            };
            pausesRef.current.push(pauseEvent);
          }
        }
        hasSpokenRef.current = true;
        silenceStartRef.current = null;
        lastSpeechEndMsRef.current = relNow;
      } else if (hasSpokenRef.current && silenceStartRef.current === null) {
        silenceStartRef.current = now;
      }

      const currentSilenceSec =
        hasSpokenRef.current && silenceStartRef.current !== null
          ? Number(((now - silenceStartRef.current) / 1000).toFixed(1))
          : 0;

      const elapsedMin = Math.max((now - startTimeRef.current) / 60000, 1 / 60);
      const totalWords = wordTimestampsRef.current.length;
      const recentWords = wordTimestampsRef.current.filter((ts) => ts >= now - 15000).length;
      const rollingWpm = Math.round(recentWords / Math.max(Math.min(elapsedMin, 0.25), 0.05));
      const avgWpm = Math.round(totalWords / elapsedMin);
      const liveWpm = totalWords < 4 ? avgWpm : Math.round(rollingWpm * 0.65 + avgWpm * 0.35);

      setState((prev) => ({
        ...prev,
        audioLevel: level,
        isSpeakingNow: speaking,
        currentSilenceSec,
        liveWpm: Math.min(liveWpm, 280),
        avgWpm: Math.min(avgWpm, 280),
        pauses: [...pausesRef.current],
      }));
    }, 100);

    return () => {
      if (vadIntervalRef.current) {
        window.clearInterval(vadIntervalRef.current);
        vadIntervalRef.current = null;
      }
      ctx.close().catch(() => {});
      audioCtxRef.current = null;
    };
  }, [stream, isRecording, pauseThresholdMs]);

  // Web Speech API Transcription with safe delayed auto-restart & error surfacing
  useEffect(() => {
    if (!isRecording || !speechSupported) {
      if (restartTimerRef.current) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onend = null;
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      if (!isRecording && speechSupported) {
        setState((prev) => ({ ...prev, speechStatus: 'idle' }));
      }
      return;
    }

    const RecognitionCtor =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!RecognitionCtor) return;

    let cancelled = false;
    let fatalError = false;

    const createAndStart = () => {
      if (cancelled || !isRecordingRef.current || fatalError) return;

      const recognition = new RecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.lang = getSpeechLang();

      recognition.onstart = () => {
        if (!cancelled) {
          setState((prev) => ({
            ...prev,
            speechStatus: 'listening',
            speechError: null,
          }));
        }
      };

      recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0]?.transcript ?? '';
          if (res.isFinal) {
            const trimmed = text.trim();
            if (trimmed) {
              const relNow = Math.max(
                0,
                Math.round(performance.now() - (startTimeRef.current || performance.now()))
              );
              const lastPause = pausesRef.current[pausesRef.current.length - 1];
              const attachPause =
                lastPause && relNow - (lastPause.startMs + lastPause.durationMs) < 3500
                  ? lastPause.durationMs
                  : undefined;

              finalSegmentsRef.current.push({
                id: `seg-${Date.now()}-${i}`,
                text: trimmed,
                startMs: Math.max(0, relNow - trimmed.length * 60),
                endMs: relNow,
                isFinal: true,
                pauseBeforeMs: attachPause,
              });
            }
          } else {
            interim += text;
          }
        }
        recomputeTextMetrics(interim.trim());
      };

      recognition.onerror = (event) => {
        const code = event.error;
        if (code === 'no-speech' || code === 'aborted') {
          // Benign; onend will safely restart
          return;
        }
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          fatalError = true;
          setState((prev) => ({
            ...prev,
            speechStatus: 'error',
            speechError: 'Microphone speech permission blocked. Allow mic access in browser settings.',
          }));
          return;
        }
        if (code === 'audio-capture') {
          setState((prev) => ({
            ...prev,
            speechStatus: 'error',
            speechError: 'No active microphone found for speech recognition.',
          }));
          return;
        }
        if (code === 'network') {
          setState((prev) => ({
            ...prev,
            speechStatus: 'error',
            speechError: 'Browser speech service network error (try Chrome/Edge or check internet/adblocker).',
          }));
          return;
        }
        setState((prev) => ({
          ...prev,
          speechStatus: 'error',
          speechError: `Speech error: ${code}`,
        }));
      };

      recognition.onend = () => {
        // Save any pending interim phrase so nothing gets dropped on auto-restart
        if (lastInterimRef.current.trim()) {
          commitInterimAsFinal();
          recomputeTextMetrics('');
        }
        if (cancelled || !isRecordingRef.current || fatalError) return;

        setState((prev) => ({ ...prev, speechStatus: 'restarting' }));
        // Delay restart slightly so Chrome doesn't throw InvalidStateError or silently die
        restartTimerRef.current = window.setTimeout(() => {
          createAndStart();
        }, 220);
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        // Retry once after a short delay
        restartTimerRef.current = window.setTimeout(() => {
          if (!cancelled && isRecordingRef.current && !fatalError) {
            try {
              recognition.start();
            } catch {
              setState((prev) => ({
                ...prev,
                speechStatus: 'error',
                speechError: 'Could not start speech recognition. Reload and try again.',
              }));
            }
          }
        }, 350);
      }
    };

    createAndStart();

    return () => {
      cancelled = true;
      if (restartTimerRef.current) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onend = null;
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, [isRecording, speechSupported, recomputeTextMetrics, commitInterimAsFinal]);

  return { state, reset, getFinalSnapshot, audioLevelRef };
}
