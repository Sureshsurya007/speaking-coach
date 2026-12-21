import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Gauge,
  KeyRound,
  Lightbulb,
  Loader2,
  MessageSquareWarning,
  PauseCircle,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { AiFeedback, CoachSettings, SessionSummary } from '../types';
import { tokenizeWithFillers } from '../utils/fillerDetector';
import { generateGeminiFeedback } from '../utils/geminiClient';

interface ReportViewProps {
  session: SessionSummary;
  settings: CoachSettings;
  onUpdateSession: (next: SessionSummary) => void;
  onOpenSettings: () => void;
  onPracticeAgain: () => void;
  onBackHome: () => void;
}

function scoreColor(score: number): string {
  if (score >= 82) return '#10b981';
  if (score >= 65) return '#f59e0b';
  return '#f43f5e';
}

function scoreLabel(score: number): string {
  if (score >= 85) return 'Interview Ready';
  if (score >= 70) return 'Strong Foundation';
  if (score >= 55) return 'Needs Polish';
  return 'Keep Practicing';
}

const TimelineChart: React.FC<{
  session: SessionSummary;
  targetMin: number;
  targetMax: number;
}> = ({ session, targetMin, targetMax }) => {
  const data = session.timeline;
  if (data.length < 2) {
    return (
      <p className="field-hint">
        Record for at least 6 seconds to render the pace &amp; eye contact timeline.
      </p>
    );
  }

  const W = 640;
  const H = 190;
  const pad = { top: 18, right: 20, bottom: 28, left: 38 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;

  const maxTime = Math.max(data[data.length - 1].timeSec, 1);
  const maxWpm = Math.max(210, ...data.map((d) => d.wpm));

  const xScale = (t: number) => pad.left + (t / maxTime) * innerW;
  const yWpm = (w: number) => pad.top + innerH - (Math.min(w, maxWpm) / maxWpm) * innerH;
  const yEye = (e: number) => pad.top + innerH - (Math.min(Math.max(e, 0), 100) / 100) * innerH;

  const wpmPath = data
    .map((d, i) => `${i === 0 ? 'M' : 'L'} ${xScale(d.timeSec).toFixed(1)} ${yWpm(d.wpm).toFixed(1)}`)
    .join(' ');

  const eyePath = data
    .map(
      (d, i) =>
        `${i === 0 ? 'M' : 'L'} ${xScale(d.timeSec).toFixed(1)} ${yEye(d.eyeContact).toFixed(1)}`
    )
    .join(' ');

  const bandTop = yWpm(targetMax);
  const bandHeight = Math.max(0, yWpm(targetMin) - bandTop);

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="timeline-svg" role="img" aria-label="Pace and eye contact timeline">
        {/* Optimal Pace Band */}
        <rect
          x={pad.left}
          y={bandTop}
          width={innerW}
          height={bandHeight}
          fill="rgba(16, 185, 129, 0.12)"
        />
        <line
          x1={pad.left}
          x2={pad.left + innerW}
          y1={bandTop}
          y2={bandTop}
          stroke="rgba(16,185,129,0.28)"
          strokeDasharray="4 4"
        />
        <line
          x1={pad.left}
          x2={pad.left + innerW}
          y1={bandTop + bandHeight}
          y2={bandTop + bandHeight}
          stroke="rgba(16,185,129,0.28)"
          strokeDasharray="4 4"
        />

        {/* Y axis labels */}
        <text x={pad.left - 8} y={pad.top + 4} textAnchor="end" className="axis-label">
          {Math.round(maxWpm)}
        </text>
        <text x={pad.left - 8} y={pad.top + innerH / 2 + 4} textAnchor="end" className="axis-label">
          {Math.round(maxWpm / 2)}
        </text>
        <text x={pad.left - 8} y={pad.top + innerH + 4} textAnchor="end" className="axis-label">
          0
        </text>

        {/* X axis ticks */}
        <text x={pad.left} y={H - 8} className="axis-label">
          0s
        </text>
        <text x={pad.left + innerW / 2} y={H - 8} textAnchor="middle" className="axis-label">
          {Math.round(maxTime / 2)}s
        </text>
        <text x={pad.left + innerW} y={H - 8} textAnchor="end" className="axis-label">
          {Math.round(maxTime)}s
        </text>

        {/* Lines */}
        <path d={eyePath} fill="none" stroke="#a78bfa" strokeWidth="2" strokeDasharray="5 3" />
        <path d={wpmPath} fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinejoin="round" />
      </svg>
      <div className="chart-legend">
        <span><i style={{ background: '#10b981' }} /> Pace (WPM)</span>
        <span><i style={{ background: 'rgba(16,185,129,0.35)' }} /> Target Zone ({targetMin}–{targetMax})</span>
        <span><i style={{ background: '#a78bfa' }} /> Eye Contact %</span>
      </div>
    </div>
  );
};

export const ReportView: React.FC<ReportViewProps> = ({
  session,
  settings,
  onUpdateSession,
  onOpenSettings,
  onPracticeAgain,
  onBackHome,
}) => {
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (session.scores.overall / 100) * circumference;

  const fillerEntries = Object.entries(session.fillerBreakdown).sort((a, b) => b[1] - a[1]);
  const maxFillerCount = fillerEntries[0]?.[1] ?? 1;

  const handleGenerateAi = async () => {
    if (!settings.geminiApiKey.trim()) {
      onOpenSettings();
      return;
    }
    setAiLoading(true);
    setAiError(null);
    try {
      const feedback: AiFeedback = await generateGeminiFeedback(
        session,
        settings.geminiApiKey,
        settings.geminiModel
      );
      onUpdateSession({ ...session, aiFeedback: feedback });
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to generate AI feedback.');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="report-container">
      {/* Header */}
      <div className="report-top">
        <button className="btn btn-ghost btn-sm" onClick={onBackHome}>
          <ArrowLeft size={15} /> Back to Prompts
        </button>
        <div className="flex items-center gap-2">
          {session.isDemo && <span className="badge badge-demo">Sample Demo Report</span>}
          <button className="btn btn-primary btn-sm" onClick={onPracticeAgain}>
            <RotateCcw size={14} /> Practice Again
          </button>
        </div>
      </div>

      {/* Prompt Banner */}
      <div className="report-prompt-card">
        <span className={`badge badge-${session.question.category.toLowerCase()}`}>
          {session.question.category}
        </span>
        <h2>{session.question.prompt}</h2>
        <div className="report-meta-strip">
          <span>{session.durationSec}s duration</span>
          <span>•</span>
          <span>{session.wordCount} words spoken</span>
          <span>•</span>
          <span>{new Date(session.createdAt).toLocaleString()}</span>
        </div>
      </div>

      {/* Overall Score + 4 Metric Cards */}
      <div className="score-grid">
        <div className="score-hero-card">
          <div className="score-ring-wrap">
            <svg width="128" height="128" viewBox="0 0 128 128">
              <circle
                cx="64"
                cy="64"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="10"
              />
              <circle
                cx="64"
                cy="64"
                r={radius}
                fill="none"
                stroke={scoreColor(session.scores.overall)}
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 64 64)"
              />
            </svg>
            <div className="score-ring-center">
              <span className="score-big mono">{session.scores.overall}</span>
              <span className="score-outof">/100</span>
            </div>
          </div>
          <div className="score-verdict" style={{ color: scoreColor(session.scores.overall) }}>
            {scoreLabel(session.scores.overall)}
          </div>
          <p className="field-hint">Weighted delivery readiness score</p>
        </div>

        <div className="metric-cards-grid">
          <div className="metric-card">
            <div className="metric-head">
              <Gauge size={16} className="text-emerald" />
              <span>Pace</span>
              <span className="metric-score mono" style={{ color: scoreColor(session.scores.pace) }}>
                {session.scores.pace}
              </span>
            </div>
            <div className="metric-val mono">
              {session.avgWpm} <small>WPM</small>
            </div>
            <div className="metric-sub">
              Range {session.minWpm}–{session.maxWpm} · Target {settings.targetWpmMin}–{settings.targetWpmMax}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-head">
              <MessageSquareWarning size={16} className="text-amber" />
              <span>Filler Words</span>
              <span className="metric-score mono" style={{ color: scoreColor(session.scores.fillers) }}>
                {session.scores.fillers}
              </span>
            </div>
            <div className="metric-val mono">
              {session.fillerCount} <small>total</small>
            </div>
            <div className="metric-sub">{session.fillersPerMinute}/min average</div>
          </div>

          <div className="metric-card">
            <div className="metric-head">
              <PauseCircle size={16} className="text-sky" />
              <span>Pauses</span>
              <span className="metric-score mono" style={{ color: scoreColor(session.scores.pauses) }}>
                {session.scores.pauses}
              </span>
            </div>
            <div className="metric-val mono">
              {session.longPauseCount} <small>long</small>
            </div>
            <div className="metric-sub">
              {session.pauseCount} total · longest {session.longestPauseSec}s
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-head">
              <Eye size={16} className="text-violet" />
              <span>Eye Contact</span>
              <span className="metric-score mono" style={{ color: scoreColor(session.scores.eyeContact) }}>
                {session.scores.eyeContact}
              </span>
            </div>
            <div className="metric-val mono">
              {session.eyeContactPct}% <small>on lens</small>
            </div>
            <div className="metric-sub">
              {session.screenLookCount ?? 0} sustained &gt;1.2s · longest {(session.longestLookAwaySec ?? 0).toFixed(1)}s
              {session.scriptReadingDetected ? ' · Script?' : ''}
            </div>
          </div>
        </div>
      </div>

      {/* Charts Row */}
      <div className="report-two-col">
        <div className="panel-card">
          <h3>Pace &amp; Eye Contact Over Time</h3>
          <TimelineChart
            session={session}
            targetMin={settings.targetWpmMin}
            targetMax={settings.targetWpmMax}
          />
        </div>

        <div className="panel-card">
          <h3>Filler Word Breakdown</h3>
          {fillerEntries.length === 0 ? (
            <div className="clean-win">
              <CheckCircle2 size={24} className="text-emerald" />
              <p>Zero filler words detected—crisp delivery!</p>
            </div>
          ) : (
            <div className="bar-list">
              {fillerEntries.map(([phrase, count]) => (
                <div key={phrase} className="bar-row">
                  <span className="bar-label">&ldquo;{phrase}&rdquo;</span>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ width: `${(count / maxFillerCount) * 100}%` }}
                    />
                  </div>
                  <span className="bar-count mono">{count}×</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Instant Rule-Based Coaching Feedback */}
      <div className="panel-card">
        <div className="flex items-center justify-between mb-3">
          <h3>Coaching Feedback</h3>
          <span className="badge badge-behavioral">Instant Local Analysis</span>
        </div>

        <div className="insights-grid">
          {session.insights.map((ins) => (
            <div key={ins.id} className={`insight-card insight-${ins.severity}`}>
              <div className="insight-head">
                {ins.severity === 'strength' && <CheckCircle2 size={16} className="text-emerald" />}
                {ins.severity === 'improve' && <Lightbulb size={16} className="text-amber" />}
                {ins.severity === 'warning' && <AlertTriangle size={16} className="text-rose" />}
                <span className="insight-area">{ins.area}</span>
              </div>
              <h4>{ins.title}</h4>
              <p>{ins.detail}</p>
              {ins.drill && (
                <div className="insight-drill">
                  <strong>Next drill:</strong> {ins.drill}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Optional Gemini AI Deep Review */}
      <div className="panel-card ai-panel">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Sparkles size={18} className="text-violet" />
            <h3>AI Content &amp; STAR Review</h3>
            <span className="badge badge-demo">Optional · Gemini</span>
          </div>
          {!session.aiFeedback && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={handleGenerateAi}
              disabled={aiLoading}
            >
              {aiLoading ? (
                <>
                  <Loader2 size={14} className="spin" /> Analyzing…
                </>
              ) : settings.geminiApiKey.trim() ? (
                <>
                  <Sparkles size={14} /> Generate AI Feedback
                </>
              ) : (
                <>
                  <KeyRound size={14} /> Add Gemini API Key
                </>
              )}
            </button>
          )}
        </div>

        {aiError && <div className="error-inline mb-2">{aiError}</div>}

        {session.aiFeedback ? (
          <div className="ai-feedback-body">
            <p className="ai-summary">{session.aiFeedback.summary}</p>
            <div className="report-two-col mt-3">
              <div>
                <h4 className="text-emerald mb-1">Key Strengths</h4>
                <ul className="ai-list">
                  {session.aiFeedback.strengths.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-amber mb-1">Top Improvements</h4>
                <ul className="ai-list">
                  {session.aiFeedback.improvements.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="ai-callout mt-3">
              <strong>STAR / Structure Check:</strong> {session.aiFeedback.starAssessment}
            </div>
            <div className="ai-callout mt-2">
              <strong>Suggested Opening Line:</strong> &ldquo;{session.aiFeedback.suggestedOpening}&rdquo;
            </div>
          </div>
        ) : (
          <p className="field-hint">
            Want feedback on your storytelling, STAR structure, and a punchier opening line? Add your own Gemini API key in Settings to run an AI critique directly from your browser.
          </p>
        )}
      </div>

      {/* Annotated Transcript */}
      <div className="panel-card">
        <div className="flex items-center justify-between mb-3">
          <h3>Annotated Transcript</h3>
          <div className="flex items-center gap-3 text-xs">
            <span><mark className="filler-mark">um</mark> filler word</span>
            <span><span className="pause-badge">2.4s pause</span> extended pause</span>
          </div>
        </div>
        {session.transcript.length === 0 ? (
          <p className="field-hint">No speech transcript was captured for this session.</p>
        ) : (
          <div className="transcript-flow">
            {session.transcript.map((seg) => {
              const tokens = tokenizeWithFillers(seg.text);
              const isLongPause =
                seg.pauseBeforeMs !== undefined &&
                seg.pauseBeforeMs >= settings.pauseThresholdMs;
              return (
                <React.Fragment key={seg.id}>
                  {seg.pauseBeforeMs !== undefined && seg.pauseBeforeMs >= 800 && (
                    <span
                      className={`pause-badge ${isLongPause ? 'pause-badge-long' : ''}`}
                    >
                      {(seg.pauseBeforeMs / 1000).toFixed(1)}s pause
                    </span>
                  )}
                  <span className="transcript-seg">
                    {tokens.map((tok, i) =>
                      tok.isFiller ? (
                        <mark key={i} className="filler-mark">
                          {tok.text}
                        </mark>
                      ) : (
                        <span key={i}>{tok.text}</span>
                      )
                    )}{' '}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
