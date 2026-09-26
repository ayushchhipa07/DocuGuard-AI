import { API_BASE_URL, ApiError, apiRequest } from './apiClient.js';

export async function askDocumentQuestion(
  { prompt, documentIds, history },
  { signal } = {},
) {
  const data = await apiRequest('/api/ai/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({ prompt, documentIds, history }),
    signal,
  });

  return {
    answer: data.answer,
    sources: data.sources || [],
    grounded: Boolean(data.grounded),
  };
}

function parseEventBlock(block) {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');

  if (!data) return null;

  try {
    return JSON.parse(data);
  } catch {
    throw new ApiError('The server returned an invalid stream event.', 200);
  }
}

export async function streamDocumentQuestion(
  { prompt, documentIds, history },
  { signal, onEvent } = {},
) {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}/api/ai/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, documentIds, history }),
      signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('Cannot reach the server. Make sure the backend is running.', 0);
  }

  if (!response.ok) {
    let errorBody = {};
    try {
      errorBody = await response.json();
    } catch {
      // A safe fallback is used when an upstream proxy returns a non-JSON error.
    }
    throw new ApiError(
      errorBody.message || 'The request could not be completed.',
      response.status,
      errorBody.code,
    );
  }

  if (!response.body) {
    throw new ApiError('The server did not provide a readable response stream.', 200);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;

  async function dispatch(block) {
    const event = parseEventBlock(block);
    if (!event) return;
    if (event.type === 'error') {
      throw new ApiError(event.message || 'The answer stream was interrupted.', 200, event.code);
    }
    if (event.type === 'done') completed = true;
    await onEvent?.(event);
  }

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || '';
    for (const block of blocks) await dispatch(block);

    if (done) break;
  }

  if (buffer.trim()) await dispatch(buffer);

  if (!completed) {
    throw new ApiError('The answer stream ended before it completed.', 200, 'STREAM_INCOMPLETE');
  }
}
