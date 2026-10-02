import { Fragment } from 'react';
import { extractLabeledFacts } from '../utils/messageFormatting.js';

function InlineText({ text }) {
  const parts = String(text).split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*') && part.endsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return <Fragment key={index}>{part}</Fragment>;
  });
}

function isDivider(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function cells(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

export function SafeMessageContent({ content, enhanceStructuredContent = false }) {
  const lines = String(content).split('\n'); const blocks = [];
  let list = null; let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length) {
      const text = paragraph.join(' ');
      const labeledFacts = enhanceStructuredContent ? extractLabeledFacts(text) : null;
      blocks.push(labeledFacts ? { type: 'facts', ...labeledFacts } : { type: 'p', text });
    }
    paragraph = [];
  };
  const flushList = () => { if (list) blocks.push(list); list = null; };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().startsWith('```')) {
      flushParagraph(); flushList(); const language = line.trim().slice(3).trim(); const code = [];
      while (++index < lines.length && !lines[index].trim().startsWith('```')) code.push(lines[index]);
      blocks.push({ type: 'code', language, text: code.join('\n') }); continue;
    }
    if (index + 1 < lines.length && line.includes('|') && isDivider(lines[index + 1])) {
      flushParagraph(); flushList(); const headers = cells(line); const rows = []; index += 1;
      while (index + 1 < lines.length && lines[index + 1].includes('|') && lines[index + 1].trim()) rows.push(cells(lines[++index]));
      blocks.push({ type: 'table', headers, rows }); continue;
    }
    const heading = line.match(/^\s*(#{1,4})\s+(.+)/); const unordered = line.match(/^\s*[-*]\s+(.+)/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)/); const quote = line.match(/^\s*>\s?(.*)/);
    if (heading) { flushParagraph(); flushList(); blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] }); continue; }
    if (quote) { flushParagraph(); flushList(); blocks.push({ type: 'quote', text: quote[1] }); continue; }
    if (unordered || ordered) {
      flushParagraph(); const type = ordered ? 'ol' : 'ul';
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push((unordered || ordered)[1]); continue;
    }
    flushList(); if (!line.trim()) flushParagraph(); else paragraph.push(line.trim());
  }
  flushParagraph(); flushList();

  return <div className="safe-message-content">{blocks.map((block, index) => {
    if (block.type === 'p') return <p key={index}><InlineText text={block.text} /></p>;
    if (block.type === 'heading') { const Tag = `h${block.level}`; return <Tag key={index}><InlineText text={block.text} /></Tag>; }
    if (block.type === 'quote') return <blockquote key={index}><InlineText text={block.text} /></blockquote>;
    if (block.type === 'code') return <pre key={index}><code data-language={block.language || undefined}>{block.text}</code></pre>;
    if (block.type === 'table') return <div className="message-table-wrap" key={index}><table><thead><tr>{block.headers.map((value, i) => <th key={i}><InlineText text={value} /></th>)}</tr></thead><tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((value, c) => <td key={c}><InlineText text={value} /></td>)}</tr>)}</tbody></table></div>;
    if (block.type === 'facts') return <div className="message-facts" key={index}>{block.intro ? <p className="message-facts__intro"><InlineText text={block.intro} /></p> : null}<dl>{block.facts.map((fact, factIndex) => <div className="message-facts__row" key={`${fact.label}-${factIndex}`}><dt><InlineText text={fact.label} /></dt><dd><InlineText text={fact.value} /></dd></div>)}</dl></div>;
    const Tag = block.type; return <Tag key={index}>{block.items.map((item, i) => <li key={i}><InlineText text={item} /></li>)}</Tag>;
  })}</div>;
}
