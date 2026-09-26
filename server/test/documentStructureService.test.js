import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  contextualizeBlock,
  detectDocumentStructure,
} from '../src/services/documentStructureService.js';

test('detects content-derived headings, lists, tables, and page metadata', () => {
  const blocks = detectDocumentStructure([{
    page: 3,
    text: 'Installation Guide\n1. Disconnect power\nVoltage  24 V\nConnect the terminal block.',
  }], { title: 'controller-manual' });

  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'list');
  assert.equal(blocks[2].type, 'tableRow');
  assert.equal(blocks[3].type, 'paragraph');
  assert.equal(blocks[3].heading, 'Installation Guide');
  assert.equal(blocks[3].page, 3);
});

test('prepends discovered structural context without domain rules', () => {
  const text = contextualizeBlock({
    documentTitle: 'controller-manual',
    section: 'Installation Guide',
    subsection: null,
    text: 'Disconnect power before wiring.',
  });

  assert.match(text, /Document: controller-manual/u);
  assert.match(text, /Section: Installation Guide/u);
  assert.match(text, /Disconnect power before wiring/u);
});
