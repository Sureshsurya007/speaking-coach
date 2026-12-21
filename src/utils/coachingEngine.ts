import type {
  CategoryScores,
  CoachSettings,
  CoachingInsight,
  GazeAwayEvent,
  InterviewQuestion,
  PauseEvent,
  SessionSummary,
  TimeSeriesPoint,
  TranscriptSegment,
} from '../types';
import { countWords, detectFillers } from './fillerDetector';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function computeScores(params: {
  avgWpm: number;
  fillersPerMinute: number;
  longPauseCount: number;
  durationSec: number;
  eyeContactPct: number;
  settings: CoachSettings;
}): CategoryScores {
  const { avgWpm, fillersPerMinute, longPauseCount, durationSec, eyeContactPct, settings } = params;

  // Pace score: 100 within [targetMin, targetMax], tapering off outside
  let pace = 100;
  if (avgWpm === 0) {
    pace = 0;
  } else if (avgWpm < settings.targetWpmMin) {
    const diff = settings.targetWpmMin - avgWpm;
    pace = clamp(100 - diff * 1.15, 25, 100);
  } else if (avgWpm > settings.targetWpmMax) {
    const diff = avgWpm - settings.targetWpmMax;
    pace = clamp(100 - diff * 1.25, 25, 100);
  }

  // Filler score: < 1.5/min is excellent, penalize linearly up to ~10/min
  let fillers = 100;
  if (fillersPerMinute > 1.0) {
    fillers = clamp(100 - (fillersPerMinute - 1.0) * 9.5, 20, 100);
  }

  // Pause score: reward natural pacing, penalize excessive long pauses (>1.8s)
  const minutes = Math.max(durationSec / 60, 0.25);
  const longPausesPerMin = longPauseCount / minutes;
  let pauses = 96;
  if (longPausesPerMin > 1.5) {
    pauses = clamp(96 - (longPausesPerMin - 1.5) * 14, 30, 96);
  } else if (longPausesPerMin === 0 && durationSec > 30) {
    // Slightly lower if zero pauses at all (may feel rushed/breathless)
    pauses = 90;
  }

  // Eye contact score: >= 75% is strong in video interviews
  const eyeContact = clamp(
    eyeContactPct >= 75 ? 88 + ((eyeContactPct - 75) / 25) * 12 : eyeContactPct * 1.16,
    20,
    100
  );

  const overall = Math.round(
    pace * 0.28 + fillers * 0.27 + pauses * 0.2 + eyeContact * 0.25
  );

  return {
    overall,
    pace: Math.round(pace),
    fillers: Math.round(fillers),
    pauses: Math.round(pauses),
    eyeContact: Math.round(eyeContact),
  };
}

export function generateCoachingInsights(params: {
  avgWpm: number;
  maxWpm: number;
  minWpm: number;
  fillersPerMinute: number;
  fillerBreakdown: Record<string, number>;
  longPauseCount: number;
  longestPauseSec: number;
  eyeContactPct: number;
  gazeShifts: number;
  screenLookCount?: number;
  longestLookAwaySec?: number;
  scriptReadingDetected?: boolean;
  durationSec: number;
  wordCount: number;
  settings: CoachSettings;
}): CoachingInsight[] {
  const {
    avgWpm,
    maxWpm,
    fillersPerMinute,
    fillerBreakdown,
    longPauseCount,
    longestPauseSec,
    eyeContactPct,
    gazeShifts,
    screenLookCount = 0,
    longestLookAwaySec = 0,
    scriptReadingDetected = false,
    durationSec,
    wordCount,
    settings,
  } = params;

  const insights: CoachingInsight[] = [];
  const minutes = Math.max(durationSec / 60, 0.25);

  // 1. Pace
  if (avgWpm >= settings.targetWpmMin && avgWpm <= settings.targetWpmMax) {
    insights.push({
      id: 'pace-good',
      area: 'Pace',
      severity: 'strength',
      title: `Ideal conversational pace (${Math.round(avgWpm)} WPM)`,
      detail: `Your average speed landed squarely inside the ${settings.targetWpmMin}–${settings.targetWpmMax} WPM interview sweet spot, making your points easy to follow.`,
    });
  } else if (avgWpm > settings.targetWpmMax) {
    insights.push({
      id: 'pace-fast',
      area: 'Pace',
      severity: avgWpm > settings.targetWpmMax + 25 ? 'warning' : 'improve',
      title: `Speaking slightly fast (${Math.round(avgWpm)} WPM, peak ${Math.round(maxWpm)})`,
      detail: `Rushing makes interviewers work harder to absorb metrics and tradeoffs. Aim to shave ~${Math.round(
        avgWpm - settings.targetWpmMax
      )} WPM off your delivery.`,
      drill: 'Insert a silent 1-second breath after every headline metric or transition sentence.',
    });
  } else if (avgWpm > 0) {
    insights.push({
      id: 'pace-slow',
      area: 'Pace',
      severity: 'improve',
      title: `Measured pace could use more energy (${Math.round(avgWpm)} WPM)`,
      detail: `You averaged below ${settings.targetWpmMin} WPM. While deliberate, adding slight momentum keeps interviewers engaged during longer stories.`,
      drill: 'Pre-outline your STAR bullets in 3 keywords so you spend less time searching for the next phrase.',
    });
  }

  // 2. Fillers
  const topFillers = Object.entries(fillerBreakdown)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  if (fillersPerMinute <= 2.0) {
    insights.push({
      id: 'fillers-good',
      area: 'Filler Words',
      severity: 'strength',
      title: 'Clean, confident phrasing',
      detail: `You kept fillers to just ${fillersPerMinute.toFixed(1)} per minute—well below the typical nervous interview range of 6–10/min.`,
    });
  } else {
    const topList = topFillers.map(([phrase, count]) => `"${phrase}" (${count}×)`).join(', ');
    insights.push({
      id: 'fillers-high',
      area: 'Filler Words',
      severity: fillersPerMinute > 5.5 ? 'warning' : 'improve',
      title: `Frequent filler words (${fillersPerMinute.toFixed(1)}/min)`,
      detail: `Your most common crutches were ${topList}. Fillers typically spike during transitions when your brain plans the next clause.`,
      drill: `Whenever you feel "${topFillers[0]?.[0] ?? 'um'}" coming on, close your mouth for 0.8 seconds instead—silence sounds authoritative.`,
    });
  }

  // 3. Pauses
  const longPausesPerMin = longPauseCount / minutes;
  if (longPauseCount === 0 && durationSec >= 25) {
    insights.push({
      id: 'pauses-good',
      area: 'Pauses',
      severity: 'strength',
      title: 'Smooth flow without awkward freezes',
      detail: 'You avoided any pauses longer than 1.8 seconds. Try keeping brief half-second pauses after key results so they land.',
    });
  } else if (longPausesPerMin <= 2.0) {
    insights.push({
      id: 'pauses-ok',
      area: 'Pauses',
      severity: 'improve',
      title: `${longPauseCount} extended pause${longPauseCount === 1 ? '' : 's'} (longest ${longestPauseSec.toFixed(1)}s)`,
      detail: 'Brief thoughtful pauses are great; keep silences under 2 seconds when bridging between the Action and Result of your story.',
      drill: 'Practice a bridge phrase like "That led us to..." to smoothly step into your outcome.',
    });
  } else {
    insights.push({
      id: 'pauses-high',
      area: 'Pauses',
      severity: 'warning',
      title: `Frequent long pauses (${longPauseCount} over 1.8s)`,
      detail: `Your longest silence lasted ${longestPauseSec.toFixed(1)}s. Long mid-sentence stalls can break narrative momentum.`,
      drill: 'Answer the question in 1-sentence chunks: headline first, then 2 supporting details, then the metric.',
    });
  }

  // 4. Eye Contact (strict eye-to-camera + screen/script reading check)
  if (scriptReadingDetected) {
    insights.push({
      id: 'eye-script',
      area: 'Eye Contact',
      severity: 'warning',
      title: `Possible script reading detected (${screenLookCount} look-aways >1.2s)`,
      detail: `Your eyes moved side-to-side while looking off-camera (longest glance: ${longestLookAwaySec.toFixed(1)}s). Recruiters quickly notice when candidates read full sentences from the screen.`,
      drill: 'Switch from full scripts to 3 short bullet words placed right below the webcam lens, then deliver each point looking straight at the lens.',
    });
  } else if (screenLookCount >= 3 || longestLookAwaySec >= 3.0) {
    insights.push({
      id: 'eye-screen-long',
      area: 'Eye Contact',
      severity: 'warning',
      title: `Sustained screen glances (${screenLookCount}× over 1.2s, longest ${longestLookAwaySec.toFixed(1)}s)`,
      detail: `Brief 1-second glances are natural, but holding gaze on the screen for ${longestLookAwaySec.toFixed(1)}s breaks eye-to-camera connection with the interviewer.`,
      drill: 'Keep glances under 1 second and immediately lock back onto the webcam lens before finishing each sentence.',
    });
  } else if (eyeContactPct >= 75 && screenLookCount <= 1) {
    insights.push({
      id: 'eye-good',
      area: 'Eye Contact',
      severity: 'strength',
      title: `Strong eye-to-camera presence (${Math.round(eyeContactPct)}% on lens)`,
      detail: 'You maintained steady, direct gaze toward the webcam lens with minimal sustained screen glances—this reads as confident and genuine.',
    });
  } else if (eyeContactPct >= 50) {
    insights.push({
      id: 'eye-mid',
      area: 'Eye Contact',
      severity: 'improve',
      title: `Moderate eye-to-camera contact (${Math.round(eyeContactPct)}%)`,
      detail: `You shifted away ${gazeShifts} times (${screenLookCount} sustained >1.2s). Looking at notes or the lower screen reads as avoiding eye contact.`,
      drill: 'Click "Calibrate" while looking straight at your webcam lens before starting, and keep notes right beneath the camera.',
    });
  } else {
    insights.push({
      id: 'eye-low',
      area: 'Eye Contact',
      severity: 'warning',
      title: `Low eye-to-camera contact (${Math.round(eyeContactPct)}%)`,
      detail: `Direct lens alignment stayed below 50% (longest away: ${longestLookAwaySec.toFixed(1)}s). Interviewers feel disconnected when you answer while watching the screen.`,
      drill: 'Place a tiny visual cue right beside your webcam lens and hold gaze there during your opening and key metrics.',
    });
  }

  // 5. Answer length / structure hint
  if (durationSec > 0) {
    if (durationSec < 30 || wordCount < 55) {
      insights.push({
        id: 'struct-short',
        area: 'Structure',
        severity: 'improve',
        title: 'Answer was quite brief',
        detail: `At ${Math.round(durationSec)}s (${wordCount} words), consider adding one concrete example and a measurable result.`,
      });
    } else if (durationSec > 150) {
      insights.push({
        id: 'struct-long',
        area: 'Structure',
        severity: 'improve',
        title: 'Answer ran over 2.5 minutes',
        detail: `Try trimming setup context to 15 seconds so you leave plenty of room for follow-up questions.`,
      });
    }
  }

  return insights;
}

export function buildSessionSummary(params: {
  question: InterviewQuestion;
  durationSec: number;
  transcript: TranscriptSegment[];
  pauses: PauseEvent[];
  timeline: TimeSeriesPoint[];
  eyeContactPct: number;
  gazeShifts: number;
  screenLookCount?: number;
  longestLookAwaySec?: number;
  scriptReadingDetected?: boolean;
  gazeAwayEvents?: GazeAwayEvent[];
  settings: CoachSettings;
  isDemo?: boolean;
}): SessionSummary {
  const fullText = params.transcript.map((s) => s.text).join(' ').trim();
  const wordCount = countWords(fullText);
  const minutes = Math.max(params.durationSec / 60, 1 / 60);
  const avgWpm = params.durationSec >= 3 ? wordCount / minutes : 0;

  const wpmPoints = params.timeline.map((p) => p.wpm).filter((w) => w > 20);
  const minWpm = wpmPoints.length ? Math.min(...wpmPoints) : Math.round(avgWpm);
  const maxWpm = wpmPoints.length ? Math.max(...wpmPoints) : Math.round(avgWpm);

  const { total: fillerCount, breakdown: fillerBreakdown } = detectFillers(fullText);
  const fillersPerMinute = fillerCount / minutes;

  const longPauses = params.pauses.filter((p) => p.kind === 'long');
  const pauseDurations = params.pauses.map((p) => p.durationMs / 1000);
  const avgPauseSec = pauseDurations.length
    ? pauseDurations.reduce((a, b) => a + b, 0) / pauseDurations.length
    : 0;
  const longestPauseSec = pauseDurations.length ? Math.max(...pauseDurations) : 0;

  const scores = computeScores({
    avgWpm,
    fillersPerMinute,
    longPauseCount: longPauses.length,
    durationSec: params.durationSec,
    eyeContactPct: params.eyeContactPct,
    settings: params.settings,
  });

  const insights = generateCoachingInsights({
    avgWpm,
    maxWpm,
    minWpm,
    fillersPerMinute,
    fillerBreakdown,
    longPauseCount: longPauses.length,
    longestPauseSec,
    eyeContactPct: params.eyeContactPct,
    gazeShifts: params.gazeShifts,
    screenLookCount: params.screenLookCount,
    longestLookAwaySec: params.longestLookAwaySec,
    scriptReadingDetected: params.scriptReadingDetected,
    durationSec: params.durationSec,
    wordCount,
    settings: params.settings,
  });

  return {
    id: `session-${Date.now()}`,
    createdAt: new Date().toISOString(),
    question: params.question,
    durationSec: Math.round(params.durationSec),
    wordCount,
    avgWpm: Math.round(avgWpm),
    minWpm: Math.round(minWpm),
    maxWpm: Math.round(maxWpm),
    fillerCount,
    fillersPerMinute: Number(fillersPerMinute.toFixed(1)),
    fillerBreakdown,
    pauseCount: params.pauses.length,
    longPauseCount: longPauses.length,
    avgPauseSec: Number(avgPauseSec.toFixed(1)),
    longestPauseSec: Number(longestPauseSec.toFixed(1)),
    eyeContactPct: Math.round(params.eyeContactPct),
    gazeShifts: params.gazeShifts,
    screenLookCount: params.screenLookCount ?? 0,
    longestLookAwaySec: params.longestLookAwaySec ?? 0,
    scriptReadingDetected: params.scriptReadingDetected ?? false,
    gazeAwayEvents: params.gazeAwayEvents ?? [],
    scores,
    insights,
    transcript: params.transcript,
    pauses: params.pauses,
    timeline: params.timeline,
    isDemo: params.isDemo,
  };
}

/**
 * Generates a realistic mock interview session so users can explore the full report
 * without enabling their webcam or microphone.
 */
export function createDemoSession(
  question: InterviewQuestion,
  settings: CoachSettings
): SessionSummary {
  const transcript: TranscriptSegment[] = [
    {
      id: 'demo-1',
      text: 'So, during our Q3 payments migration, um, our backend lead and I disagreed on whether to ship a dual-write layer or cut over in a single maintenance window.',
      startMs: 0,
      endMs: 11200,
      isFinal: true,
    },
    {
      id: 'demo-2',
      text: 'I was, like, really concerned about rollback risk because checkout handles around forty thousand transactions a day, you know, and even ten minutes of downtime would hurt trust.',
      startMs: 12100,
      endMs: 24500,
      isFinal: true,
      pauseBeforeMs: 900,
    },
    {
      id: 'demo-3',
      text: 'Instead of debating opinions, I proposed a quick two-day spike to benchmark the dual-write latency. Uh, we actually discovered that shadow traffic stayed under twelve milliseconds p99.',
      startMs: 26900,
      endMs: 39800,
      isFinal: true,
      pauseBeforeMs: 2400,
    },
    {
      id: 'demo-4',
      text: 'Once we looked at the real numbers together, he agreed to ship the dual-write approach behind a feature flag. We rolled it out to five percent, then twenty-five, and basically hit full traffic with zero dropped payments.',
      startMs: 41000,
      endMs: 56200,
      isFinal: true,
      pauseBeforeMs: 1200,
    },
    {
      id: 'demo-5',
      text: 'Looking back, bringing data early turned a tense debate into a really collaborative decision, and we still use that rollout checklist today.',
      startMs: 58300,
      endMs: 68500,
      isFinal: true,
      pauseBeforeMs: 2100,
    },
  ];

  const pauses: PauseEvent[] = [
    { startMs: 11200, durationMs: 900, kind: 'natural' },
    { startMs: 24500, durationMs: 2400, kind: 'long' },
    { startMs: 39800, durationMs: 1200, kind: 'natural' },
    { startMs: 56200, durationMs: 2100, kind: 'long' },
  ];

  const timeline: TimeSeriesPoint[] = [];
  const durationSec = 70;
  for (let t = 2; t <= durationSec; t += 2) {
    const wpmBase = t < 20 ? 152 : t < 38 ? 168 : t < 56 ? 146 : 138;
    const wave = Math.sin(t / 4) * 9;
    const isLooking = !(t >= 22 && t <= 28) && !(t >= 48 && t <= 52) && t !== 12 && t !== 60;
    const eyeContact = t < 22 ? 84 : t < 30 ? 64 : t < 48 ? 78 : t < 54 ? 68 : 76;
    timeline.push({
      timeSec: t,
      wpm: Math.round(wpmBase + wave),
      eyeContact: Math.round(eyeContact + Math.cos(t / 5) * 4),
      isLooking,
      audioLevel: Math.round(isLooking ? 48 + Math.abs(Math.sin(t)) * 30 : 12),
    });
  }

  return buildSessionSummary({
    question,
    durationSec,
    transcript,
    pauses,
    timeline,
    eyeContactPct: 76,
    gazeShifts: 7,
    settings,
    isDemo: true,
  });
}
