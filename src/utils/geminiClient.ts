import type { AiFeedback, SessionSummary } from '../types';

export async function generateGeminiFeedback(
  session: SessionSummary,
  apiKey: string,
  model = 'gemini-2.5-flash'
): Promise<AiFeedback> {
  if (!apiKey.trim()) {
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

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

  const response = await fetch(endpoint, {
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

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Gemini API error (${response.status}). Check your API key or model name. ${errText.slice(0, 160)}`
    );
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
