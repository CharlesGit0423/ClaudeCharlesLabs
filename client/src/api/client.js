const BASE = '/api';
const CURRENT_USER = 'rm.demo@bank.ch';

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'x-user-id': CURRENT_USER,
      ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed: ${res.status}`);
  }
  return data;
}

export const api = {
  getAccountTypes: () => request('/account-types'),

  getClients: () => request('/clients'),
  getClient: (id) => request(`/clients/${id}`),
  createClient: (payload) =>
    request('/clients', { method: 'POST', body: JSON.stringify(payload) }),
  updateChecklistItem: (clientId, itemId, status) =>
    request(`/clients/${clientId}/checklist/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  getTemplates: () => request('/templates'),
  uploadTemplate: (formData) => request('/templates', { method: 'POST', body: formData }),

  getDocuments: (clientId) => request(`/documents?clientId=${clientId}`),
  uploadDocument: (formData) => request('/documents', { method: 'POST', body: formData }),
  runOcr: (docId) => request(`/documents/${docId}/ocr`, { method: 'POST' }),
  runComparison: (docId) => request(`/documents/${docId}/compare`, { method: 'POST' }),
  getComparisons: (docId) => request(`/documents/${docId}/comparisons`),
  dispatchEsign: (docId, provider) =>
    request(`/documents/${docId}/esign/dispatch`, {
      method: 'POST',
      body: JSON.stringify({ provider }),
    }),
  signEsign: (docId) => request(`/documents/${docId}/esign/sign`, { method: 'POST' }),

  getAuditLog: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/audit-log${qs ? `?${qs}` : ''}`);
  },
};

export { CURRENT_USER };
