export const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL || '';

export class ApiError extends Error {
  constructor(message, status, code = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest(path, options = {}) {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, options);
  } catch (error) {
    if (error.name === 'AbortError') {
      throw error;
    }

    throw new ApiError(
      'Cannot reach the server. Make sure the backend is running.',
      0,
    );
  }

  if (response.status === 204) {
    return null;
  }

  let data;

  try {
    data = await response.json();
  } catch {
    throw new ApiError(
      'The server returned an invalid response.',
      response.status,
    );
  }

  if (!response.ok) {
    throw new ApiError(
      data.message || 'The request could not be completed.',
      response.status,
      data.code,
    );
  }

  return data;
}
