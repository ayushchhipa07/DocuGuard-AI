import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';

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

test('workspace exposes only Ask and Insights document tools', async () => {
  const pageSource = await readFile(new URL('../src/pages/DocumentAssistantPage.jsx', import.meta.url), 'utf8');
  assert.match(pageSource, />Ask<\/button>/);
  assert.match(pageSource, />Insights<\/button>/);
  assert.doesNotMatch(pageSource, />Structured data<\/button>/);
  assert.doesNotMatch(pageSource, />Compare<\/button>/);
  assert.doesNotMatch(pageSource, /DocumentComparisonPanel|StructuredDataPanel/);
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
