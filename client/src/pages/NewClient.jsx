import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';

export default function NewClient() {
  const navigate = useNavigate();
  const [accountTypes, setAccountTypes] = useState([]);
  const [name, setName] = useState('');
  const [relationshipManager, setRelationshipManager] = useState('');
  const [accountTypeId, setAccountTypeId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.getAccountTypes().then((types) => {
      setAccountTypes(types);
      if (types.length) setAccountTypeId(types[0].id);
    });
  }, []);

  const selected = accountTypes.find((t) => t.id === accountTypeId);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const client = await api.createClient({ name, accountTypeId, relationshipManager });
      navigate(`/clients/${client.id}`);
    } catch (err) {
      setError(err.message);
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold text-slate-900 mb-6">New Client Onboarding</h1>

      <form onSubmit={handleSubmit} className="space-y-5 rounded-lg border border-slate-200 bg-white p-6">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Client / Entity Name</label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="e.g. Acme Holdings SA"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Relationship Manager</label>
          <input
            required
            value={relationshipManager}
            onChange={(e) => setRelationshipManager(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="e.g. J. Muller"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Account Type</label>
          <select
            value={accountTypeId}
            onChange={(e) => setAccountTypeId(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {accountTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        {selected && (
          <div className="rounded-md bg-slate-50 border border-slate-200 p-4 text-sm">
            <p className="font-medium text-slate-700 mb-2">
              Auto-generated checklist (CDB&nbsp;20) for {selected.label}:
            </p>
            <ul className="list-disc list-inside space-y-1 text-slate-600">
              {selected.mandatoryForms.map((f) => (
                <li key={f}>{f.replaceAll('_', ' ')}</li>
              ))}
              {selected.requiredFiles.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}

        {error && <p className="text-red-600 text-sm">{error}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-blue-900 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
        >
          {submitting ? 'Creating…' : 'Create Onboarding Case'}
        </button>
      </form>
    </div>
  );
}
