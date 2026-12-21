import type { CoachSettings, SessionSummary } from '../types';

const SESSIONS_KEY = 'speaking_coach_sessions_v1';
const SETTINGS_KEY = 'speaking_coach_settings_v1';

export const DEFAULT_SETTINGS: CoachSettings = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  targetWpmMin: 120,
  targetWpmMax: 160,
  showLiveTranscript: true,
  pauseThresholdMs: 1800,
};

const LEGACY_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-pro']);

export function loadSettings(): CoachSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    if (LEGACY_MODELS.has(merged.geminiModel)) {
      merged.geminiModel = DEFAULT_SETTINGS.geminiModel;
    }
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: CoachSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSessions(): SessionSummary[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSession(session: SessionSummary): SessionSummary[] {
  const existing = loadSessions().filter((s) => s.id !== session.id);
  const updated = [session, ...existing].slice(0, 25);
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

export function deleteSession(id: string): SessionSummary[] {
  const updated = loadSessions().filter((s) => s.id !== id);
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}
