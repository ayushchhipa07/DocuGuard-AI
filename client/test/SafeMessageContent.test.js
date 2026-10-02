import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';
import { extractLabeledFacts } from '../src/utils/messageFormatting.js';

const componentUrl = new URL('../src/components/SafeMessageContent.jsx', import.meta.url);

test('safe Markdown renderer supports structured blocks through React elements', async () => {
  const source = await readFile(componentUrl, 'utf8');
  assert.match(source, /block\.type === 'heading'/);
  assert.match(source, /block\.type === 'quote'/);
  assert.match(source, /block\.type === 'table'/);
  assert.match(source, /block\.type === 'code'/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
});

test('safe Markdown renderer recognizes headings, tables, and fenced code', async () => {
  const source = await readFile(componentUrl, 'utf8');
  assert.match(source, /line\.trim\(\)\.startsWith\('```'\)/);
  assert.match(source, /isDivider\(lines\[index \+ 1\]\)/);
  assert.match(source, /<table>/);
});

test('formats multi-field assistant prose as a readable label-value group', () => {
  const formatted = extractLabeledFacts(
    'Dipanshu’s tag name is **Tag 1**. Device information: **Processor: Intel Core i5; Installed RAM: 32 GB; SSD: 477 GB; System type: 64-bit.**',
  );

  assert.equal(formatted.intro, 'Dipanshu’s tag name is **Tag 1**. Device information:');
  assert.deepEqual(formatted.facts, [
    { label: 'Processor', value: 'Intel Core i5' },
    { label: 'Installed RAM', value: '32 GB' },
    { label: 'SSD', value: '477 GB' },
    { label: 'System type', value: '64-bit.' },
  ]);
});

test('does not reinterpret ordinary semicolon-separated prose as structured facts', () => {
  assert.equal(
    extractLabeledFacts('The first statement is supported; the second adds context; the third concludes.'),
    null,
  );
});

test('chat shows source filenames only when multiple documents are ready', async () => {
  const chatSource = await readFile(new URL('../src/components/ChatPanel.jsx', import.meta.url), 'utf8');
  assert.match(chatSource, /message\.grounded && readyDocumentCount > 1/);
  assert.match(chatSource, /<SourceList sources=\{message\.sources\}/);
});

test('assistant answers expose a per-message copy action', async () => {
  const chatSource = await readFile(new URL('../src/components/ChatPanel.jsx', import.meta.url), 'utf8');
  assert.match(chatSource, /clipboard\.writeText\(message\.content\)/);
  assert.match(chatSource, /Copy answer/);
  assert.match(chatSource, /copiedMessageId === message\.id/);
});

test('workspace exposes Ask, Insights, Structured data, and Compare document tools', async () => {
  const pageSource = await readFile(new URL('../src/pages/DocumentAssistantPage.jsx', import.meta.url), 'utf8');
  assert.match(pageSource, />Ask<\/button>/);
  assert.match(pageSource, />Insights<\/button>/);
  assert.match(pageSource, />Structured data<\/button>/);
  assert.match(pageSource, />Compare<\/button>/);
  assert.match(pageSource, /DocumentComparisonPanel|StructuredDataPanel/);
});

test('insights uses explicit per-document selection with a visible time estimate', async () => {
  const panelSource = await readFile(new URL('../src/components/DocumentInsightsPanel.jsx', import.meta.url), 'utf8');
  assert.match(panelSource, /Document to analyze/);
  assert.match(panelSource, /onChange=\{\(event\) => onSelect\(event\.target\.value\)\}/);
  assert.match(panelSource, /Estimated time: 15–30 seconds/);
  assert.match(panelSource, /role="progressbar"/);
  assert.match(panelSource, /Insights ready/);
});

test('insights are generated on demand and temporary documents are not restored after expiry', async () => {
  const hookSource = await readFile(new URL('../src/hooks/useDocumentAssistant.js', import.meta.url), 'utf8');
  assert.match(hookSource, /LEGACY_WORKSPACE_STORAGE_KEYS/);
  assert.match(hookSource, /localStorage\.removeItem\(key\)/);
  assert.match(hookSource, /insightsStatus: 'idle'/);
  assert.match(hookSource, /error\.code === 'DOCUMENT_NOT_FOUND'/);
  assert.doesNotMatch(hookSource, /requestInsights\(processedDocument\.documentId\)/);
  assert.doesNotMatch(hookSource, /localStorage\.setItem/);
});
