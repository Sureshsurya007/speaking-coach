import type { InterviewQuestion } from '../types';

export const INTERVIEW_QUESTIONS: InterviewQuestion[] = [
  {
    id: 'beh-conflict',
    category: 'Behavioral',
    prompt: 'Tell me about a time you disagreed with a teammate or stakeholder. How did you handle it and what was the outcome?',
    tip: 'Use STAR: Situation, Task, Action, Result. Focus on empathy, evidence, and measurable resolution.',
    recommendedSeconds: 90,
  },
  {
    id: 'beh-failure',
    category: 'Behavioral',
    prompt: 'Describe a project or decision that did not go as planned. What did you learn from it?',
    tip: 'Own your part early, explain the concrete corrective action, and show how your process changed afterwards.',
    recommendedSeconds: 90,
  },
  {
    id: 'beh-intro',
    category: 'Behavioral',
    prompt: 'Walk me through your background and tell me why you are excited about this role.',
    tip: 'Structure as Present → Past → Future in 60–90 seconds. End with why this specific team fits your trajectory.',
    recommendedSeconds: 75,
  },
  {
    id: 'tech-tradeoff',
    category: 'Technical',
    prompt: 'Explain a complex technical tradeoff you made recently to a non-technical stakeholder.',
    tip: 'Anchor on user impact, latency/cost/risk, and avoid jargon. Keep a steady, measured pace.',
    recommendedSeconds: 90,
  },
  {
    id: 'tech-debug',
    category: 'Technical',
    prompt: 'Tell me about the hardest bug or outage you diagnosed. How did you narrow down the root cause?',
    tip: 'Show your hypothesis-driven approach: observability, isolation, fix, and post-mortem prevention.',
    recommendedSeconds: 120,
  },
  {
    id: 'lead-ambiguity',
    category: 'Leadership',
    prompt: 'Tell me about a time you had to lead a team through ambiguity with incomplete information.',
    tip: 'Highlight how you created clarity, broke work into reversible steps, and kept communication crisp.',
    recommendedSeconds: 90,
  },
  {
    id: 'prod-prioritize',
    category: 'Product',
    prompt: 'How do you decide what to build next when every stakeholder says their request is urgent?',
    tip: 'Share a clear framework (impact, confidence, effort, strategic alignment) and give one brief example.',
    recommendedSeconds: 90,
  },
];
