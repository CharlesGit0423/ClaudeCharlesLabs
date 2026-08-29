import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';

export default function Dashboard() {
  const [clients, setClients] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.getClients().then(setClients).catch((e) => setError(e.message));
  }, []);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Client Onboarding Cases</h1>
          <p className="text-slate-500 text-sm mt-1">
            Relationship Manager &amp; Compliance workspace
          </p>
        </div>
        <Link
          to="/clients/new"
          className="rounded-md bg-blue-900 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
        >
          + New Client
        </Link>
      </div>

      {error && <p className="text-red-600 text-sm mb-4">{error}</p>}
      {!clients && !error && <p className="text-slate-500 text-sm">Loading…</p>}

      {clients && clients.length === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-slate-500">
          No clients yet. Start a new onboarding case to generate its document checklist.
        </div>
      )}

      {clients && clients.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Client</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Account Type</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">RM</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Checklist</th>
                <th className="px-4 py-2 text-left font-medium text-slate-500">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {clients.map((c) => {
                const verified = c.checklist.filter((i) => i.status === 'VERIFIED').length;
                return (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link to={`/clients/${c.id}`} className="font-medium text-blue-900 hover:underline">
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{c.account_type_id.replaceAll('_', ' ')}</td>
                    <td className="px-4 py-3 text-slate-600">{c.relationship_manager}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {verified}/{c.checklist.length} verified
                    </td>
                    <td className="px-4 py-3 text-slate-500">{c.created_at}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
