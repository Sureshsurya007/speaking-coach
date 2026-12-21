import React, { useState } from 'react';
import { X, KeyRound, SlidersHorizontal, Eye, EyeOff } from 'lucide-react';
import type { CoachSettings } from '../types';

interface SettingsModalProps {
  settings: CoachSettings;
  onSave: (next: CoachSettings) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<CoachSettings>(settings);
  const [showKey, setShowKey] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={18} className="text-emerald" />
            <h3>Studio & AI Settings</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body">
          <div className="field-group">
            <label className="field-label">
              Target Speaking Pace (WPM)
            </label>
            <div className="grid-2">
              <div>
                <span className="field-sub">Min WPM</span>
                <input
                  type="number"
                  min={80}
                  max={160}
                  value={draft.targetWpmMin}
                  onChange={(e) =>
                    setDraft({ ...draft, targetWpmMin: Number(e.target.value) || 120 })
                  }
                  className="text-input"
                />
              </div>
              <div>
                <span className="field-sub">Max WPM</span>
                <input
                  type="number"
                  min={130}
                  max={220}
                  value={draft.targetWpmMax}
                  onChange={(e) =>
                    setDraft({ ...draft, targetWpmMax: Number(e.target.value) || 160 })
                  }
                  className="text-input"
                />
              </div>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">
              Long Pause Threshold (seconds)
            </label>
            <input
              type="number"
              step={0.1}
              min={1.0}
              max={5.0}
              value={(draft.pauseThresholdMs / 1000).toFixed(1)}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  pauseThresholdMs: Math.round((Number(e.target.value) || 1.8) * 1000),
                })
              }
              className="text-input"
            />
            <p className="field-hint">
              Silences longer than this are flagged as extended pauses.
            </p>
          </div>

          <div className="field-group toggle-row">
            <div>
              <div className="field-label">Show live captions in HUD</div>
              <p className="field-hint">
                Displays real-time transcript with highlighted filler words.
              </p>
            </div>
            <input
              type="checkbox"
              checked={draft.showLiveTranscript}
              onChange={(e) =>
                setDraft({ ...draft, showLiveTranscript: e.target.checked })
              }
              className="toggle-input"
            />
          </div>

          <div className="divider" />

          <div className="field-group">
            <div className="flex items-center gap-2 mb-1">
              <KeyRound size={15} className="text-amber" />
              <label className="field-label" style={{ marginBottom: 0 }}>
                Optional Gemini API Key
              </label>
            </div>
            <p className="field-hint mb-2">
              Instant rule-based feedback always works offline. Add a Gemini API key to unlock AI-powered STAR structure review and rewritten openings. Stored only in your browser&apos;s localStorage.
            </p>
            <div className="input-with-btn">
              <input
                type={showKey ? 'text' : 'password'}
                placeholder="AIza..."
                value={draft.geminiApiKey}
                onChange={(e) => setDraft({ ...draft, geminiApiKey: e.target.value })}
                className="text-input"
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
              >
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">Gemini Model</label>
            <select
              className="text-input"
              value={draft.geminiModel}
              onChange={(e) => setDraft({ ...draft, geminiModel: e.target.value })}
            >
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Recommended · Fast)</option>
              <option value="gemini-3.6-flash">gemini-3.6-flash</option>
              <option value="gemini-3.8-flash">gemini-3.8-flash</option>
            </select>
            <p className="field-hint mt-1">
              If a model is unavailable for your key, Cadence automatically picks an available Flash model.
            </p>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save Preferences
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
