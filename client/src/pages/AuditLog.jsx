import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import Badge from '../components/Badge.jsx';

const ACTION_COLOR = {
  CREATE_CLIENT: 'blue',
  UPLOAD_TEMPLATE: 'blue',
  UPLOAD_DOCUMENT: 'blue',
  RUN_OCR: 'slate',
  RUN_COMPARISON: 'amber',
  DISPATCH_ESIGN: 'green',
  SIGN: 'green',
  OVERRIDE: 'red',
  VIEW: 'slate',
};

export default function AuditLog() {
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.getAuditLog().then(setEntries).catch((e) => setError(e.message));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900 mb-1">Immutable Audit Ledger</h1>
      <p className="text-slate-500 text-sm mb-6">
        Every RM and Compliance action — override, bypass, approve, view, export — with actor, timestamp,
        and before/after state (section 6 non-functional requirements).
      </p>

      {error && <p className="text-red-600 text-sm">{error}</p>}
      {!entries && !error && <p className="text-slate-500 text-sm">Loading…</p>}

      {entries && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Timestamp</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">User</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Action</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Entity</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50 align-top">
                  <td className="px-4 py-2 whitespace-nowrap text-slate-500">{e.ts}</td>
                  <td className="px-4 py-2 text-slate-700">{e.user_id}</td>
                  <td className="px-4 py-2">
                    <Badge color={ACTION_COLOR[e.action] || 'slate'}>{e.action}</Badge>
                  </td>
                  <td className="px-4 py-2 text-slate-600">
                    {e.entity_type}
                    <span className="text-slate-400"> #{e.entity_id.slice(0, 8)}</span>
                  </td>
                  <td className="px-4 py-2 text-slate-400">{e.ip_address || '—'}</td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No audit entries yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
