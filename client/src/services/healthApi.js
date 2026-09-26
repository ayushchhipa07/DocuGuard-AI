import { apiRequest } from './apiClient.js';

export function getApiHealth({ signal } = {}) {
  return apiRequest('/api/health', { signal });
}

