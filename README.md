# Cadence — Speaking Coach

A real-time mock interview speaking coach that runs right in your browser. It tracks your **pace (WPM)**, **filler words**, **pauses**, and **eye contact**, then generates actionable coaching feedback.

## Features

- **Mock Interview Setup** — Curated prompts across `Behavioral`, `Technical`, `Leadership`, and `Product` categories, plus a `Custom` prompt mode and a zero-hardware **Preview Demo Report**.
- **Live Recording Studio with HUD Overlay**
  - **Pace (WPM):** Rolling speed meter with a configurable target zone (`120–160 WPM` default).
  - **Filler Word Detection:** Real-time alerts and inline caption highlighting for fillers like *um, uh, like, you know, basically, actually, literally*.
  - **Pause Tracking:** Web Audio API silence/VAD detection distinguishing natural pauses from extended silences (`>1.8s` default).
  - **Eye Contact Gaze Tracking:** Powered by `@mediapipe/tasks-vision` `FaceLandmarker` (iris gaze ratio + head pose) with a radial gauge and live gaze reticle.
- **Post-Interview Coaching Report**
  - Overall readiness score (0–100) + category breakdown.
  - Pace & Eye Contact timeline chart and filler word breakdown bar chart.
  - **Instant Rule-Based Feedback** — works 100% offline with no API key required.
  - **Optional Gemini AI Review** — bring your own Gemini API key in Settings to unlock STAR structure review and suggested opening lines.
  - **Annotated Transcript** with highlighted filler words and inline pause badges.
- **Local Session History** — automatically stores recent sessions in `localStorage`.

## Local Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Browser Notes

- Use **Chrome**, **Edge**, or **Safari** for Web Speech API live transcription.
- MediaPipe `FaceLandmarker` loads from CDN on first launch and falls back gracefully if unavailable.
- Video and audio are processed locally in your browser; nothing is uploaded unless you explicitly request optional Gemini AI feedback.
