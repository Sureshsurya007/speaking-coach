// Ordered multi-word phrases first so they match before single words
export const FILLER_PHRASES: string[] = [
  'you know what i mean',
  'if that makes sense',
  'at the end of the day',
  'to be honest',
  'you know',
  'i mean',
  'kind of',
  'sort of',
  'i guess',
  'you see',
  'actually',
  'basically',
  'literally',
  'honestly',
  'obviously',
  'definitely',
  'umm',
  'uhh',
  'um',
  'uh',
  'er',
  'ah',
  'hmm',
  'like',
];

// Single words that are only flagged if they appear as standalone filler markers
const CONTEXTUAL_FILLERS = new Set(['so', 'well', 'right', 'okay']);

export interface FillerToken {
  text: string;
  isFiller: boolean;
  canonical?: string;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const FILLER_REGEX = new RegExp(
  `\\b(${FILLER_PHRASES.map(escapeRegex).join('|')})\\b`,
  'gi'
);

/**
 * Counts filler words/phrases in text and returns per-phrase breakdown.
 */
export function detectFillers(text: string): {
  total: number;
  breakdown: Record<string, number>;
} {
  if (!text.trim()) {
    return { total: 0, breakdown: {} };
  }

  const breakdown: Record<string, number> = {};
  let total = 0;

  // Replace matched phrases with placeholders so overlapping words don't double-count
  const matches = text.matchAll(FILLER_REGEX);
  for (const match of matches) {
    const canonical = match[0].toLowerCase().trim();
    breakdown[canonical] = (breakdown[canonical] || 0) + 1;
    total += 1;
  }

  // Flag leading contextual fillers at sentence start (e.g., "So, I built..." or "Well, actually...")
  const sentences = text.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    const leadingMatch = sentence.trim().match(/^([a-zA-Z]+)[,\s]/);
    if (leadingMatch) {
      const word = leadingMatch[1].toLowerCase();
      if (CONTEXTUAL_FILLERS.has(word)) {
        breakdown[word] = (breakdown[word] || 0) + 1;
        total += 1;
      }
    }
  }

  return { total, breakdown };
}

/**
 * Tokenizes text into segments with filler words marked for inline highlighting.
 */
export function tokenizeWithFillers(text: string): FillerToken[] {
  if (!text) return [];

  const tokens: FillerToken[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(FILLER_REGEX)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({
        text: text.slice(lastIndex, index),
        isFiller: false,
      });
    }
    const matched = match[0];
    tokens.push({
      text: matched,
      isFiller: true,
      canonical: matched.toLowerCase(),
    });
    lastIndex = index + matched.length;
  }

  if (lastIndex < text.length) {
    tokens.push({
      text: text.slice(lastIndex),
      isFiller: false,
    });
  }

  return tokens;
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}
