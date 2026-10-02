import { randomUUID } from 'node:crypto';
import { logger as defaultLogger } from '../utils/logger.js';

export function createRequestContext({ logger = defaultLogger } = {}) {
  return function requestContext(request, response, next) {
    const requestId = randomUUID();
    const startedAt = performance.now();
    request.requestId = requestId;
    request.log = logger.child({ requestId });
    response.setHeader('X-Request-Id', requestId);
    let finished = false;
    response.once('finish', () => {
      finished = true;
      const details = {
        method: request.method,
        path: String(request.originalUrl || request.url || request.path || '').split('?')[0],
        status: response.statusCode,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      };
      const level = response.statusCode >= 500 ? 'error' : response.statusCode >= 400 ? 'warn' : 'info';
      request.log[level]('http.request_completed', details);
    });
    response.once('close', () => {
      if (!finished) {
        request.log.warn('http.request_aborted', {
          method: request.method,
          path: String(request.originalUrl || request.url || request.path || '').split('?')[0],
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        });
      }
    });
    next();
  };
}
