import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLogger } from '../src/utils/logger.js';

test('writes privacy-safe structured JSON logs with bound request context', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'docuguard-logs-'));
  try {
    const logger = createLogger({
      config: {
        level: 'debug', directory, fileEnabled: true, consoleEnabled: false,
        maxFileSizeBytes: 1_000_000, retentionDays: 7,
      },
      now: () => new Date('2026-10-01T12:00:00.000Z'),
    });
    logger.child({ requestId: 'request-123' }).warn('ai.answer_validation_failed', {
      prompt: 'private question',
      generatedAnswer: 'private answer',
      apiKey: 'secret-key',
      reasonCodes: ['GROUNDING_FAILED'],
    });
    await logger.flush();

    const files = await readdir(directory);
    assert.deepEqual(files, ['docuguard-2026-10-01.log']);
    const record = JSON.parse(await readFile(join(directory, files[0]), 'utf8'));
    assert.equal(record.event, 'ai.answer_validation_failed');
    assert.equal(record.requestId, 'request-123');
    assert.equal(record.prompt, '[REDACTED]');
    assert.equal(record.generatedAnswer, '[REDACTED]');
    assert.equal(record.apiKey, '[REDACTED]');
    assert.deepEqual(record.reasonCodes, ['GROUNDING_FAILED']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
