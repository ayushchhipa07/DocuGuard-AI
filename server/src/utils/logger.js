import { appendFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loggingConfig } from '../config/env.js';

const LEVEL_PRIORITY = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /^(?:apiKey|authorization|cookie|content|documentText|generatedAnswer|message|password|prompt|qdrantApiKey|secret|token)$/iu;
const MAX_STRING_LENGTH = 1_000;
const LOG_FILE_PATTERN = /^docuguard-\d{4}-\d{2}-\d{2}(?:-[\w-]+)?\.log$/u;

function safeValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.length > MAX_STRING_LENGTH
    ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  if (typeof value === 'bigint') return value.toString();
  if (depth >= 5) return '[MaxDepth]';
  if (value instanceof Error) return {
    name: value.name || 'Error',
    code: value.code || null,
    status: value.status || null,
  };
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 100)
    .map((item) => safeValue(item, depth + 1, seen));
  return Object.fromEntries(Object.entries(value).slice(0, 100).map(([key, item]) => [
    key,
    SENSITIVE_KEY.test(key) ? '[REDACTED]' : safeValue(item, depth + 1, seen),
  ]));
}

function dateStamp(date) {
  return date.toISOString().slice(0, 10);
}

function resolveLogDirectory(directory) {
  return isAbsolute(directory) ? directory : resolve(directory);
}

export function createLogger({
  config = loggingConfig,
  consoleTarget = console,
  now = () => new Date(),
} = {}) {
  const logDirectory = resolveLogDirectory(config.directory);
  const minimumPriority = LEVEL_PRIORITY[config.level] ?? LEVEL_PRIORITY.info;
  let writeQueue = Promise.resolve();
  let activeFile = null;
  let activeSize = 0;
  let lastPrunedDate = null;

  async function pruneExpiredFiles(currentDate) {
    const currentStamp = dateStamp(currentDate);
    if (lastPrunedDate === currentStamp) return;
    lastPrunedDate = currentStamp;
    const cutoff = currentDate.getTime() - config.retentionDays * 86_400_000;
    const entries = await readdir(logDirectory, { withFileTypes: true });
    await Promise.all(entries.filter((entry) => entry.isFile() && LOG_FILE_PATTERN.test(entry.name))
      .map(async (entry) => {
        const filePath = join(logDirectory, entry.name);
        const details = await stat(filePath);
        if (details.mtimeMs < cutoff) await unlink(filePath);
      }));
  }

  async function append(record) {
    const currentDate = new Date(record.timestamp);
    await mkdir(logDirectory, { recursive: true });
    const targetFile = join(logDirectory, `docuguard-${dateStamp(currentDate)}.log`);
    if (activeFile !== targetFile) {
      activeFile = targetFile;
      activeSize = await stat(activeFile).then((details) => details.size).catch(() => 0);
    }
    const line = `${JSON.stringify(record)}\n`;
    const lineSize = Buffer.byteLength(line);
    if (activeSize > 0 && activeSize + lineSize > config.maxFileSizeBytes) {
      const rotated = join(logDirectory,
        `docuguard-${dateStamp(currentDate)}-${currentDate.toISOString().replace(/[:.]/gu, '-')}-${randomUUID().slice(0, 8)}.log`);
      await rename(activeFile, rotated);
      activeSize = 0;
    }
    await appendFile(activeFile, line, { encoding: 'utf8', mode: 0o600 });
    activeSize += lineSize;
    await pruneExpiredFiles(currentDate);
  }

  function write(level, event, details = {}, bindings = {}) {
    if ((LEVEL_PRIORITY[level] ?? 0) < minimumPriority) return;
    const record = {
      timestamp: now().toISOString(),
      level,
      event: String(event || 'application.event'),
      ...safeValue(bindings),
      ...safeValue(details),
    };
    if (config.consoleEnabled) {
      const method = level === 'debug' ? 'debug' : level === 'info' ? 'info' : level;
      consoleTarget[method]?.(JSON.stringify(record));
    }
    if (config.fileEnabled) {
      writeQueue = writeQueue.then(() => append(record)).catch((error) => {
        consoleTarget.error?.(JSON.stringify({
          timestamp: new Date().toISOString(), level: 'error', event: 'logger.file_write_failed',
          errorName: error?.name || 'Error', errorCode: error?.code || null,
        }));
      });
    }
  }

  function scoped(bindings = {}) {
    const safeBindings = safeValue(bindings);
    return {
      debug: (event, details) => write('debug', event, details, safeBindings),
      info: (event, details) => write('info', event, details, safeBindings),
      warn: (event, details) => write('warn', event, details, safeBindings),
      error: (event, details) => write('error', event, details, safeBindings),
      child: (additional) => scoped({ ...safeBindings, ...safeValue(additional) }),
      flush: () => writeQueue,
    };
  }

  return scoped();
}

export const logger = createLogger();
export const flushLogs = () => logger.flush();
