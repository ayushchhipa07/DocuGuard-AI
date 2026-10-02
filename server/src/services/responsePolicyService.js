import { aiConfig } from '../config/env.js';

const normalized = (value) => String(value || '').trim().toLowerCase();

export function classifyAnswerRequest(question) {
  const text = normalized(question);
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const summary = /\b(summar(?:y|ize|ise)|overview|key points)\b/.test(text);
  const comparison = /\b(compare|comparison|difference|differences|versus|vs\.?|changed)\b/.test(text);
  const detailed = /\b(in detail|detailed|comprehensive|step[- ]by[- ]step|deep dive|explain fully)\b/.test(text);
  const list = /^(what|which|list|name)\b/.test(text) && /\b(types?|items?|requirements?|deliverables?|points?|steps?|fields?)\b/.test(text);
  const explanation = /^(why|how|explain)\b/.test(text);
  const factual = !summary && !comparison && !detailed && !explanation
    && (wordCount <= 14 || /^(what|when|where|who|which|is|are|does|do|can|how many|how much)\b/.test(text));

  let type = 'standard';
  if (summary) type = 'summary';
  else if (comparison) type = 'comparison';
  else if (detailed) type = 'detailed';
  else if (list) type = 'list';
  else if (explanation) type = 'explanation';
  else if (factual) type = 'factual';

  const budget = ['factual'].includes(type)
    ? aiConfig.simpleMaxOutputTokens
    : ['summary', 'comparison', 'detailed'].includes(type)
      ? aiConfig.detailedMaxOutputTokens
      : aiConfig.standardMaxOutputTokens;

  return { type, maxOutputTokens: budget };
}

export function responseStyleInstruction(type) {
  const instructions = {
    factual: 'Give the direct answer in 1-4 sentences. When multiple attributes are requested, use a short lead followed by one bold-labeled Markdown bullet per attribute instead of semicolon-separated prose. Add no heading unless it improves clarity.',
    list: 'Give a short descriptive heading followed by a concise list.',
    explanation: 'Start with the direct explanation, then add only the supporting details needed.',
    summary: 'Use a short Overview, Key Points, and Important Details only when the evidence supports each section.',
    comparison: 'Present comparable facts compactly; use a Markdown table only when it makes differences clearer.',
    detailed: 'Give a structured, thorough answer without repeating any conclusion or fact.',
    standard: 'Answer directly, using short paragraphs or bullets only when useful.',
  };
  return instructions[type] || instructions.standard;
}
