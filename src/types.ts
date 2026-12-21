export type QuestionCategory = 'Behavioral' | 'Technical' | 'Leadership' | 'Product' | 'Custom';

export interface InterviewQuestion {
  id: string;
  category: QuestionCategory;
  prompt: string;
  tip: string;
  recommendedSeconds: number;
}

export interface FillerOccurrence {
  phrase: string;
  timestampMs: number;
  indexInTranscript: number;
}

export interface PauseEvent {
  startMs: number;
  durationMs: number;
  kind: 'natural' | 'long'; // 0.6s-1.8s natural, >1.8s long/awkward
}

export interface TimeSeriesPoint {
  timeSec: number;
  wpm: number;
  eyeContact: number; // 0-100 rolling percentage
  isLooking: boolean;
  audioLevel: number; // 0-100
}

export interface TranscriptSegment {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  isFinal: boolean;
  pauseBeforeMs?: number;
}

export interface CategoryScores {
  overall: number;
  pace: number;
  fillers: number;
  pauses: number;
  eyeContact: number;
}

export interface CoachingInsight {
  id: string;
  area: 'Pace' | 'Filler Words' | 'Pauses' | 'Eye Contact' | 'Structure';
  severity: 'strength' | 'improve' | 'warning';
  title: string;
  detail: string;
  drill?: string;
}

export interface AiFeedback {
  summary: string;
  strengths: string[];
  improvements: string[];
  starAssessment: string;
  suggestedOpening: string;
  generatedAt: string;
}

export interface GazeAwayEvent {
  startMs: number;
  durationMs: number;
  direction: 'down' | 'left' | 'right' | 'up';
  isReadingPattern?: boolean;
}

export interface SessionSummary {
  id: string;
  createdAt: string;
  question: InterviewQuestion;
  durationSec: number;
  wordCount: number;
  avgWpm: number;
  minWpm: number;
  maxWpm: number;
  fillerCount: number;
  fillersPerMinute: number;
  fillerBreakdown: Record<string, number>;
  pauseCount: number;
  longPauseCount: number;
  avgPauseSec: number;
  longestPauseSec: number;
  eyeContactPct: number;
  gazeShifts: number;
  screenLookCount?: number;
  longestLookAwaySec?: number;
  scriptReadingDetected?: boolean;
  gazeAwayEvents?: GazeAwayEvent[];
  scores: CategoryScores;
  insights: CoachingInsight[];
  transcript: TranscriptSegment[];
  pauses: PauseEvent[];
  timeline: TimeSeriesPoint[];
  aiFeedback?: AiFeedback;
  isDemo?: boolean;
}

export interface CoachSettings {
  geminiApiKey: string;
  geminiModel: string;
  targetWpmMin: number;
  targetWpmMax: number;
  showLiveTranscript: boolean;
  pauseThresholdMs: number;
}

export type AppView = 'setup' | 'live' | 'report' | 'history';

export type EyeContactStatus =
  | 'initializing'
  | 'active'
  | 'no-face'
  | 'unavailable'
  | 'permission-denied';
