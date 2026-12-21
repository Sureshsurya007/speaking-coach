import React from 'react';
import { Clock, Eye, Gauge, MessageSquareWarning, Trash2, ArrowRight } from 'lucide-react';
import type { SessionSummary } from '../types';

interface HistoryViewProps {
  sessions: SessionSummary[];
  onOpenSession: (session: SessionSummary) => void;
  onDeleteSession: (id: string) => void;
  onStartNew: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  sessions,
  onOpenSession,
  onDeleteSession,
  onStartNew,
}) => {
  if (!sessions.length) {
    return (
      <div className="empty-state">
        <h2>No saved sessions yet</h2>
        <p>Complete a mock interview or preview the demo report to start tracking your progress.</p>
        <button className="btn btn-primary mt-3" onClick={onStartNew}>
          Start Mock Interview
        </button>
      </div>
    );
  }

  return (
    <div className="history-container">
      <div className="section-head">
        <div>
          <h1>Session History</h1>
          <p className="field-hint">Stored locally in your browser.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={onStartNew}>
          New Session
        </button>
      </div>

      <div className="history-list">
        {sessions.map((s) => (
          <div key={s.id} className="history-card">
            <div className="history-score mono">{s.scores.overall}</div>
            <div className="history-info">
              <div className="flex items-center gap-2 mb-1">
                <span className={`badge badge-${s.question.category.toLowerCase()}`}>
                  {s.question.category}
                </span>
                {s.isDemo && <span className="badge badge-demo">Demo</span>}
                <span className="meta-inline">
                  {new Date(s.createdAt).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p className="history-prompt">{s.question.prompt}</p>
              <div className="history-metrics">
                <span>
                  <Clock size={12} /> {s.durationSec}s
                </span>
                <span>
                  <Gauge size={12} /> {s.avgWpm} WPM
                </span>
                <span>
                  <MessageSquareWarning size={12} /> {s.fillerCount} fillers
                </span>
                <span>
                  <Eye size={12} /> {s.eyeContactPct}% eye contact
                </span>
              </div>
            </div>
            <div className="history-actions">
              <button className="btn btn-secondary btn-sm" onClick={() => onOpenSession(s)}>
                Review <ArrowRight size={14} />
              </button>
              <button
                className="icon-btn text-rose"
                aria-label="Delete session"
                onClick={() => onDeleteSession(s.id)}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
