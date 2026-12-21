import type { AiFeedback, SessionSummary } from '../types';

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

async function callGeminiModel(
  model: string,
  apiKey: string,
  prompt: string
): Promise<Response> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  return fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json',
      },
    }),
  });
}

async function discoverFallbackModel(
  apiKey: string,
  excludeModel: string
): Promise<string | null> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const models: Array<{
      name?: string;
      supportedGenerationMethods?: string[];
    }> = Array.isArray(data?.models) ? data.models : [];

    const candidates = models
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => (m.name || '').replace(/^models\//, ''))
      .filter((name) => name && name !== excludeModel && name.startsWith('gemini-'));

    // Prefer flash-lite / flash models (avoid deprecated 1.x/2.0/2.5 unless nothing else exists)
    const preferred =
      candidates.find((n) => n.includes('3.5-flash-lite')) ||
      candidates.find((n) => n.includes('3.8-flash')) ||
      candidates.find((n) => n.includes('3.6-flash')) ||
      candidates.find((n) => n.includes('flash-lite') && !n.includes('2.0') && !n.includes('2.5')) ||
      candidates.find((n) => n.includes('flash') && !n.includes('1.5') && !n.includes('2.0') && !n.includes('2.5') && !n.includes('image') && !n.includes('audio')) ||
      candidates.find((n) => n.includes('flash'));

    return preferred ?? candidates[0] ?? null;
  } catch {
    return null;
  }
}

export async function generateGeminiFeedback(
  session: SessionSummary,
  apiKey: string,
  model = DEFAULT_MODEL
): Promise<AiFeedback> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Please add your Gemini API key in Settings first.');
  }

  const fullTranscript = session.transcript.map((s) => s.text).join(' ').trim();
  if (!fullTranscript) {
    throw new Error('No transcript was captured for this session.');
  }

  const prompt = `You are an expert executive interview and speaking coach.
Analyze this mock interview answer and return strictly valid JSON (no markdown fences) matching this shape:
{
  "summary": "2-sentence executive summary of delivery & content",
  "strengths": ["specific strength 1", "specific strength 2"],
  "improvements": ["specific actionable improvement 1", "specific actionable improvement 2"],
  "starAssessment": "Brief assessment of structure (Situation, Task, Action, Result) or clarity",
  "suggestedOpening": "A tighter, punchier 1-2 sentence opening line they could use instead"
}

Interview Question (${session.question.category}):
${session.question.prompt}

Measured Metrics:
- Duration: ${session.durationSec}s
- Words: ${session.wordCount}
- Average Pace: ${session.avgWpm} WPM
- Filler Words: ${session.fillerCount} (${session.fillersPerMinute}/min) — ${JSON.stringify(session.fillerBreakdown)}
- Long Pauses (>1.8s): ${session.longPauseCount} (longest: ${session.longestPauseSec}s)
- Camera Eye Contact: ${session.eyeContactPct}%

Transcript:
"""
${fullTranscript}
"""`;

  const initialModel = model.trim() || DEFAULT_MODEL;
  let response = await callGeminiModel(initialModel, cleanKey, prompt);

  // Auto-fallback if the configured model is deprecated / 404 for this API key
  if (response.status === 404) {
    const fallbackModel = await discoverFallbackModel(cleanKey, initialModel);
    if (fallbackModel) {
      response = await callGeminiModel(fallbackModel, cleanKey, prompt);
    }
  }

  if (!response.ok) {
    let errDetail = '';
    try {
      const errJson = await response.json();
      errDetail = errJson?.error?.message ?? JSON.stringify(errJson);
    } catch {
      errDetail = await response.text().catch(() => '');
    }
    throw new Error(`Gemini API error (${response.status}): ${errDetail}`);
  }

  const data = await response.json();
  const rawText: string =
    data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

  if (!rawText) {
    throw new Error('Gemini returned an empty response.');
  }

  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  const parsed = JSON.parse(cleaned);
  return {
    summary: String(parsed.summary || ''),
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [],
    improvements: Array.isArray(parsed.improvements)
      ? parsed.improvements.map(String)
      : [],
    starAssessment: String(parsed.starAssessment || ''),
    suggestedOpening: String(parsed.suggestedOpening || ''),
    generatedAt: new Date().toISOString(),
  };
}
