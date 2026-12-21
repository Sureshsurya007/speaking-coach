import { useCallback, useEffect, useRef, useState } from 'react';
import type { PauseEvent, TranscriptSegment } from '../types';
import { countWords, detectFillers } from '../utils/fillerDetector';

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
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

export interface SpeechAudioState {
  speechSupported: boolean;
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
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;

  const finalSegmentsRef = useRef<TranscriptSegment[]>([]);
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

  const reset = useCallback(() => {
    startTimeRef.current = performance.now();
    finalSegmentsRef.current = [];
    wordTimestampsRef.current = [];
    lastFillerCountRef.current = 0;
    pausesRef.current = [];
    hasSpokenRef.current = false;
    silenceStartRef.current = null;
    lastSpeechEndMsRef.current = 0;
    setState((prev) => ({
      ...prev,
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
    const now = performance.now();
    const elapsedMin = Math.max((now - startTimeRef.current) / 60000, 1 / 60);

    const finalText = finalSegmentsRef.current.map((s) => s.text).join(' ');
    const combined = `${finalText} ${interim}`.trim();
    const totalWords = countWords(combined);

    // Track word timestamps lazily for rolling 15s WPM
    while (wordTimestampsRef.current.length < totalWords) {
      wordTimestampsRef.current.push(now);
    }
    const windowStart = now - 15000;
    const recentWords = wordTimestampsRef.current.filter((ts) => ts >= windowStart).length;
    const windowMin = Math.min(elapsedMin, 0.25);
    const rollingWpm = elapsedMin < 0.05 ? 0 : Math.round(recentWords / Math.max(windowMin, 0.05));
    const avgWpm = elapsedMin < 0.05 ? 0 : Math.round(totalWords / elapsedMin);

    // Blend rolling and average for smooth HUD reading
    const liveWpm = totalWords < 4 ? avgWpm : Math.round(rollingWpm * 0.65 + avgWpm * 0.35);

    const { total: fillerCount, breakdown: fillerBreakdown } = detectFillers(combined);

    let latestFiller: { phrase: string; id: number } | null = null;
    if (fillerCount > lastFillerCountRef.current) {
      // Pick whichever filler increased or most common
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

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    audioCtxRef.current = ctx;

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.3;
    source.connect(analyser);

    const buffer = new Uint8Array(analyser.fftSize);
    const SPEECH_THRESHOLD = 9; // gentle RMS level on 0..100 scale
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

      // Also decay live WPM smoothly if the user stays quiet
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

  // Web Speech API Transcription
  useEffect(() => {
    if (!isRecording || !speechSupported) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      return;
    }

    const RecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!RecognitionCtor) return;

    const recognition = new RecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript ?? '';
        if (res.isFinal) {
          const trimmed = text.trim();
          if (trimmed) {
            const relNow = Math.max(0, Math.round(performance.now() - startTimeRef.current));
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
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        isRecordingRef.current = false;
      }
    };

    recognition.onend = () => {
      if (isRecordingRef.current) {
        try {
          recognition.start();
        } catch {
          // ignore rapid restart error
        }
      }
    };

    try {
      recognition.start();
    } catch {
      // ignore if already started
    }
    recognitionRef.current = recognition;

    return () => {
      try {
        recognition.onend = null;
        recognition.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    };
  }, [isRecording, speechSupported, recomputeTextMetrics]);

  return { state, reset, audioLevelRef };
}
