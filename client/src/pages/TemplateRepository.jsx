import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

const FORM_CODES = ['FORM_A', 'FORM_K', 'FORM_T', 'FORM_R', 'FORM_S'];
const FORM_LABELS = {
  FORM_A: 'Form A (Beneficial Ownership)',
  FORM_K: 'Form K (Controlling Persons)',
  FORM_T: 'Form T (Trust Structure Declaration)',
  FORM_R: 'Form R (Fiduciary Accounts)',
  FORM_S: 'Form S (Foundation Declaration)',
};

export default function TemplateRepository() {
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState({ formCode: FORM_CODES[0], name: '', uploadedBy: 'compliance-admin' });
  const [file, setFile] = useState(null);

  function reload() {
    api.getTemplates().then(setTemplates).catch((e) => setError(e.message));
  }

  useEffect(reload, []);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!file) return setError('Choose a master PDF file first.');
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('formCode', form.formCode);
      fd.append('name', form.name || FORM_LABELS[form.formCode]);
      fd.append('uploadedBy', form.uploadedBy);
      await api.uploadTemplate(fd);
      setFile(null);
      setForm((f) => ({ ...f, name: '' }));
      reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900 mb-1">Master Document Template Repository</h1>
      <p className="text-slate-500 text-sm mb-6">
        Versioned master PDFs used as the baseline for the redline comparison engine (F-411 to F-413).
      </p>

      <form onSubmit={handleSubmit} className="rounded-lg border border-slate-200 bg-white p-4 mb-6 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <select
            value={form.formCode}
            onChange={(e) => setForm((f) => ({ ...f, formCode: e.target.value }))}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {FORM_CODES.map((code) => (
              <option key={code} value={code}>
                {FORM_LABELS[code]}
              </option>
            ))}
          </select>
          <input
            placeholder="Template name (optional)"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            placeholder="Uploaded by"
            value={form.uploadedBy}
            onChange={(e) => setForm((f) => ({ ...f, uploadedBy: e.target.value }))}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="flex items-center gap-3">
          <input
            type="file"
            accept="application/pdf,image/png,image/jpeg,image/tiff"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="text-sm"
          />
          <button
            type="submit"
            disabled={uploading}
            className="rounded-md bg-blue-900 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {uploading ? 'Uploading…' : 'Upload master template'}
          </button>
        </div>
        {error && <p className="text-red-600 text-sm">{error}</p>}
      </form>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Form</th>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Name</th>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Version</th>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Clauses</th>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Uploaded by</th>
              <th className="px-4 py-2 text-left font-medium text-slate-500">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {templates.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50">
                <td className="px-4 py-3 text-slate-600">{t.form_code.replaceAll('_', ' ')}</td>
                <td className="px-4 py-3">
                  <a href={t.fileUrl} target="_blank" rel="noreferrer" className="text-blue-900 hover:underline">
                    {t.name}
                  </a>
                </td>
                <td className="px-4 py-3 text-slate-600">v{t.version}</td>
                <td className="px-4 py-3 text-slate-600">{t.clauses.length}</td>
                <td className="px-4 py-3 text-slate-600">{t.uploaded_by}</td>
                <td className="px-4 py-3 text-slate-500">{t.created_at}</td>
              </tr>
            ))}
            {templates.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                  No master templates uploaded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
