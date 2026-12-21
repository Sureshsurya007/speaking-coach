import { useState } from 'react';
import { History, Mic2, SlidersHorizontal } from 'lucide-react';
import type { AppView, CoachSettings, InterviewQuestion, SessionSummary } from './types';
import { INTERVIEW_QUESTIONS } from './data/questions';
import { createDemoSession } from './utils/coachingEngine';
import {
  deleteSession,
  loadSessions,
  loadSettings,
  saveSession,
  saveSettings,
} from './utils/storage';
import { SetupView } from './components/SetupView';
import { LiveStudioView } from './components/LiveStudioView';
import { ReportView } from './components/ReportView';
import { HistoryView } from './components/HistoryView';
import { SettingsModal } from './components/SettingsModal';

export function App() {
  const [view, setView] = useState<AppView>('setup');
  const [settings, setSettings] = useState<CoachSettings>(() => loadSettings());
  const [sessions, setSessions] = useState<SessionSummary[]>(() => loadSessions());
  const [selectedQuestion, setSelectedQuestion] = useState<InterviewQuestion>(
    INTERVIEW_QUESTIONS[0]
  );
  const [activeSession, setActiveSession] = useState<SessionSummary | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const handleSaveSettings = (next: CoachSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const handleCompleteSession = (summary: SessionSummary) => {
    const updated = saveSession(summary);
    setSessions(updated);
    setActiveSession(summary);
    setView('report');
  };

  const handleUpdateSession = (next: SessionSummary) => {
    const updated = saveSession(next);
    setSessions(updated);
    setActiveSession(next);
  };

  const handleTryDemo = () => {
    const demo = createDemoSession(selectedQuestion, settings);
    const updated = saveSession(demo);
    setSessions(updated);
    setActiveSession(demo);
    setView('report');
  };

  const handleDeleteSession = (id: string) => {
    const updated = deleteSession(id);
    setSessions(updated);
    if (activeSession?.id === id) {
      setActiveSession(null);
      setView('history');
    }
  };

  return (
    <div className={`app-shell ${view === 'live' ? 'app-shell-live' : ''}`}>
      {view !== 'live' && (
        <header className="top-nav">
          <button className="brand" onClick={() => setView('setup')}>
            <span className="brand-icon">
              <Mic2 size={18} />
            </span>
            <span className="brand-name">Cadence</span>
            <span className="brand-tag">Speaking Coach</span>
          </button>

          <nav className="nav-actions">
            <button
              className={`nav-btn ${view === 'history' ? 'nav-btn-active' : ''}`}
              onClick={() => setView('history')}
            >
              <History size={16} />
              <span>History</span>
              {sessions.length > 0 && (
                <span className="nav-count mono">{sessions.length}</span>
              )}
            </button>
            <button
              className="nav-btn"
              onClick={() => setShowSettings(true)}
            >
              <SlidersHorizontal size={16} />
              <span>Settings</span>
            </button>
          </nav>
        </header>
      )}

      <main className={view === 'live' ? 'main-live' : 'main-content'}>
        {view === 'setup' && (
          <SetupView
            selectedQuestion={selectedQuestion}
            onSelectQuestion={setSelectedQuestion}
            onStartLive={() => setView('live')}
            onTryDemo={handleTryDemo}
            targetWpmMin={settings.targetWpmMin}
            targetWpmMax={settings.targetWpmMax}
          />
        )}

        {view === 'live' && (
          <LiveStudioView
            question={selectedQuestion}
            settings={settings}
            onComplete={handleCompleteSession}
            onCancel={() => setView('setup')}
          />
        )}

        {view === 'report' && activeSession && (
          <ReportView
            session={activeSession}
            settings={settings}
            onUpdateSession={handleUpdateSession}
            onOpenSettings={() => setShowSettings(true)}
            onPracticeAgain={() => setView('live')}
            onBackHome={() => setView('setup')}
          />
        )}

        {view === 'history' && (
          <HistoryView
            sessions={sessions}
            onOpenSession={(s) => {
              setActiveSession(s);
              setView('report');
            }}
            onDeleteSession={handleDeleteSession}
            onStartNew={() => setView('setup')}
          />
        )}
      </main>

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}

export default App;
