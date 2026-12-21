import React, { useState } from 'react';
import {
  Camera,
  Clock,
  Eye,
  Gauge,
  MessageSquareWarning,
  PauseCircle,
  Play,
  Sparkles,
  PenLine,
} from 'lucide-react';
import type { InterviewQuestion, QuestionCategory } from '../types';
import { INTERVIEW_QUESTIONS } from '../data/questions';

interface SetupViewProps {
  selectedQuestion: InterviewQuestion;
  onSelectQuestion: (q: InterviewQuestion) => void;
  onStartLive: () => void;
  onTryDemo: () => void;
  targetWpmMin: number;
  targetWpmMax: number;
}

const CATEGORIES: Array<QuestionCategory | 'All'> = [
  'All',
  'Behavioral',
  'Technical',
  'Leadership',
  'Product',
];

export const SetupView: React.FC<SetupViewProps> = ({
  selectedQuestion,
  onSelectQuestion,
  onStartLive,
  onTryDemo,
  targetWpmMin,
  targetWpmMax,
}) => {
  const [filter, setFilter] = useState<QuestionCategory | 'All'>('All');
  const [customMode, setCustomMode] = useState(selectedQuestion.category === 'Custom');
  const [customPrompt, setCustomPrompt] = useState(
    selectedQuestion.category === 'Custom' ? selectedQuestion.prompt : ''
  );

  const visibleQuestions =
    filter === 'All'
      ? INTERVIEW_QUESTIONS
      : INTERVIEW_QUESTIONS.filter((q) => q.category === filter);

  const handleUseCustom = (text: string) => {
    setCustomPrompt(text);
    onSelectQuestion({
      id: 'custom-prompt',
      category: 'Custom',
      prompt: text.trim() || 'Introduce yourself and share a project you are most proud of.',
      tip: 'Aim for a clear opening headline, 1–2 concrete actions, and a measurable result.',
      recommendedSeconds: 90,
    });
  };

  return (
    <div className="setup-layout">
      <section className="hero-panel">
        <div className="eyebrow">
          <Sparkles size={13} />
          <span>Real-Time Mock Interview Coach</span>
        </div>
        <h1 className="hero-title">
          Master your pace, clarity, pauses &amp; eye contact.
        </h1>
        <p className="hero-subtitle">
          Practice with a live studio HUD overlay powered by browser speech recognition,
          audio silence detection, and iris-gaze tracking—then get instant coaching feedback.
        </p>

        <div className="feature-pills">
          <div className="feature-pill">
            <Gauge size={15} className="text-emerald" />
            <span>{targetWpmMin}–{targetWpmMax} WPM Pace</span>
          </div>
          <div className="feature-pill">
            <MessageSquareWarning size={15} className="text-amber" />
            <span>Filler Word Alerts</span>
          </div>
          <div className="feature-pill">
            <PauseCircle size={15} className="text-sky" />
            <span>Pause Detection</span>
          </div>
          <div className="feature-pill">
            <Eye size={15} className="text-violet" />
            <span>Eye Contact Gaze</span>
          </div>
        </div>

        <div className="selected-prompt-card">
          <div className="flex items-center justify-between mb-2">
            <span className={`badge badge-${selectedQuestion.category.toLowerCase()}`}>
              {selectedQuestion.category}
            </span>
            <span className="meta-inline">
              <Clock size={13} />
              Target ~{selectedQuestion.recommendedSeconds}s
            </span>
          </div>
          <p className="selected-prompt-text">{selectedQuestion.prompt}</p>
          <p className="selected-prompt-tip">
            <strong>Coach tip:</strong> {selectedQuestion.tip}
          </p>
        </div>

        <div className="hero-actions">
          <button className="btn btn-primary btn-lg" onClick={onStartLive}>
            <Camera size={18} />
            Start Live Mock Interview
          </button>
          <button className="btn btn-secondary btn-lg" onClick={onTryDemo}>
            <Play size={16} />
            Preview Demo Report
          </button>
        </div>

        <p className="privacy-note">
          Video and audio are processed locally in your browser—nothing is uploaded unless you explicitly request optional Gemini AI feedback.
        </p>
      </section>

      <section className="questions-panel">
        <div className="panel-head">
          <h2>Choose a Prompt</h2>
          <button
            className={`chip ${customMode ? 'chip-active' : ''}`}
            onClick={() => {
              const next = !customMode;
              setCustomMode(next);
              if (next) handleUseCustom(customPrompt);
            }}
          >
            <PenLine size={13} />
            Custom
          </button>
        </div>

        {customMode ? (
          <div className="custom-prompt-box">
            <label className="field-label">Write your own interview question</label>
            <textarea
              rows={4}
              className="text-input"
              placeholder="e.g., Why do you want to work on our AI infrastructure team?"
              value={customPrompt}
              onChange={(e) => handleUseCustom(e.target.value)}
            />
            <p className="field-hint mt-2">
              Great for tailoring practice to an upcoming job description.
            </p>
          </div>
        ) : (
          <>
            <div className="filter-row">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  className={`chip ${filter === cat ? 'chip-active' : ''}`}
                  onClick={() => setFilter(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="question-list">
              {visibleQuestions.map((q) => {
                const active = selectedQuestion.id === q.id;
                return (
                  <button
                    key={q.id}
                    className={`question-card ${active ? 'question-card-active' : ''}`}
                    onClick={() => onSelectQuestion(q)}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className={`badge badge-${q.category.toLowerCase()}`}>
                        {q.category}
                      </span>
                      <span className="meta-inline">
                        <Clock size={12} /> {q.recommendedSeconds}s
                      </span>
                    </div>
                    <p className="question-text">{q.prompt}</p>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
};
