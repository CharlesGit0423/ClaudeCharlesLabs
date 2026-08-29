import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { StatusBadge, MatchBadge } from '../components/Badge.jsx';

const CHECKLIST_STATUSES = ['PENDING', 'DISPATCHED', 'RECEIVED', 'VERIFIED'];

export default function ClientDetail() {
  const { clientId } = useParams();
  const [client, setClient] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [error, setError] = useState(null);
  const [busyItemId, setBusyItemId] = useState(null);
  const [comparisons, setComparisons] = useState({}); // documentId -> comparison result

  const reload = useCallback(async () => {
    const [c, tpls, docs] = await Promise.all([
      api.getClient(clientId),
      api.getTemplates(),
      api.getDocuments(clientId),
    ]);
    setClient(c);
    setTemplates(tpls);
    setDocuments(docs);

    const comparedDocs = docs.filter((d) => d.status === 'COMPARED');
    const results = await Promise.all(
      comparedDocs.map((d) => api.getComparisons(d.id).then((list) => [d.id, list[0]]))
    );
    setComparisons((prev) => {
      const next = { ...prev };
      for (const [docId, result] of results) {
        if (result) next[docId] = result;
      }
      return next;
    });
  }, [clientId]);

  useEffect(() => {
    reload().catch((e) => setError(e.message));
  }, [reload]);

  if (error) return <p className="text-red-600 text-sm">{error}</p>;
  if (!client) return <p className="text-slate-500 text-sm">Loading…</p>;

  function templatesFor(formCode) {
    return templates.filter((t) => t.form_code === formCode);
  }

  function documentsFor(checklistItemId) {
    return documents.filter((d) => d.checklist_item_id === checklistItemId);
  }

  async function handleUpload(item, file, templateId) {
    setBusyItemId(item.id);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('clientId', clientId);
      form.append('checklistItemId', item.id);
      if (templateId) form.append('templateId', templateId);
      await api.uploadDocument(form);
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleStatusChange(item, status) {
    try {
      await api.updateChecklistItem(clientId, item.id, status);
      await reload();
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleRunOcr(doc) {
    setBusyItemId(doc.id);
    setError(null);
    try {
      await api.runOcr(doc.id);
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleCompare(doc) {
    setBusyItemId(doc.id);
    setError(null);
    try {
      const result = await api.runComparison(doc.id);
      setComparisons((prev) => ({ ...prev, [doc.id]: result }));
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleDispatch(doc) {
    setBusyItemId(doc.id);
    setError(null);
    try {
      await api.dispatchEsign(doc.id, 'Skribble');
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleSign(doc) {
    setBusyItemId(doc.id);
    setError(null);
    try {
      await api.signEsign(doc.id);
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyItemId(null);
    }
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-slate-900">{client.name}</h1>
        <p className="text-slate-500 text-sm mt-1">
          {client.account_type_id.replaceAll('_', ' ')} &middot; RM: {client.relationship_manager} &middot;
          Status: {client.status}
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-md bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="space-y-4">
        {client.checklist.map((item) => {
          const availableTemplates = item.form_code ? templatesFor(item.form_code) : [];
          const itemDocuments = documentsFor(item.id);
          return (
            <div key={item.id} className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <span className="text-xs uppercase tracking-wide text-slate-400">{item.item_type}</span>
                  <p className="font-medium text-slate-800">{item.label}</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={item.status} />
                  <select
                    value={item.status}
                    onChange={(e) => handleStatusChange(item, e.target.value)}
                    className="rounded-md border border-slate-300 text-xs px-2 py-1"
                  >
                    {CHECKLIST_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {item.item_type === 'FORM' && availableTemplates.length === 0 && (
                <p className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 inline-block">
                  No master template uploaded for {item.form_code.replaceAll('_', ' ')} yet — upload one in
                  the Template Repository before verification is possible.
                </p>
              )}

              <UploadRow
                item={item}
                templates={availableTemplates}
                busy={busyItemId === item.id}
                onUpload={handleUpload}
              />

              {itemDocuments.length > 0 && (
                <div className="mt-3 space-y-2">
                  {itemDocuments.map((doc) => (
                    <DocumentRow
                      key={doc.id}
                      doc={doc}
                      busy={busyItemId === doc.id}
                      comparison={comparisons[doc.id]}
                      onRunOcr={handleRunOcr}
                      onCompare={handleCompare}
                      onDispatch={handleDispatch}
                      onSign={handleSign}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function UploadRow({ item, templates, busy, onUpload }) {
  const [templateId, setTemplateId] = useState('');

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      {item.item_type === 'FORM' && templates.length > 0 && (
        <select
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs"
        >
          <option value="">Verify against: latest ({templates[0].name} v{templates[0].version})</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} v{t.version}
            </option>
          ))}
        </select>
      )}
      <label className="cursor-pointer rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
        {busy ? 'Uploading…' : 'Upload client-returned file'}
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg,image/tiff"
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const effectiveTemplateId = templateId || templates[0]?.id;
            onUpload(item, file, effectiveTemplateId);
            e.target.value = '';
          }}
        />
      </label>
    </div>
  );
}

function DocumentRow({ doc, busy, comparison, onRunOcr, onCompare, onDispatch, onSign }) {
  return (
    <div className="rounded-md bg-slate-50 border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <a
            href={doc.fileUrl}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-blue-900 hover:underline"
          >
            {doc.original_filename}
          </a>
          <span className="ml-2 text-slate-400 text-xs">{doc.uploaded_at}</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={doc.status} kind="document" />
          {doc.esign_status !== 'NOT_SENT' && (
            <span className="text-xs text-slate-500">e-sign: {doc.esign_status}</span>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        {doc.status === 'UPLOADED' && (
          <button
            disabled={busy}
            onClick={() => onRunOcr(doc)}
            className="rounded-md bg-slate-700 px-3 py-1 text-xs font-medium text-white hover:bg-slate-600 disabled:opacity-50"
          >
            {busy ? 'Running OCR…' : 'Run OCR extraction'}
          </button>
        )}
        {(doc.status === 'OCR_DONE' || doc.status === 'COMPARED') && doc.template_id && (
          <button
            disabled={busy}
            onClick={() => onCompare(doc)}
            className="rounded-md bg-blue-900 px-3 py-1 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {busy ? 'Comparing…' : 'Run redline comparison'}
          </button>
        )}
        {doc.status === 'COMPARED' && doc.esign_status === 'NOT_SENT' && (
          <button
            disabled={busy}
            onClick={() => onDispatch(doc)}
            className="rounded-md bg-emerald-700 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
          >
            {busy ? 'Dispatching…' : 'Dispatch for QES e-signature'}
          </button>
        )}
        {doc.esign_status === 'SENT' && (
          <button
            disabled={busy}
            onClick={() => onSign(doc)}
            className="rounded-md bg-emerald-700 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
          >
            {busy ? 'Signing…' : 'Simulate TSP signing callback'}
          </button>
        )}
      </div>

      {comparison && <RedlineView comparison={comparison} />}
    </div>
  );
}

function RedlineView({ comparison }) {
  const anomalies = comparison.clauses.filter((c) => c.status !== 'MATCH');
  const matches = comparison.clauses.filter((c) => c.status === 'MATCH');

  return (
    <div className="mt-3 border-t border-slate-200 pt-3">
      <div className="flex items-center justify-between mb-2">
        <p className="text-sm font-medium text-slate-700">
          Redline result — overall match {comparison.overallMatchPct ?? comparison.overall_match_pct}%
        </p>
        <p className="text-xs text-slate-500">
          {matches.length} clause(s) auto-collapsed (100% match), {anomalies.length} need review
        </p>
      </div>
      <div className="space-y-2">
        {anomalies.map((clause) => (
          <div key={clause.index} className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs">
            <MatchBadge pct={clause.matchPct} status={clause.status} />
            <div className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <p className="text-slate-500 font-medium">Master template</p>
                <p className="text-slate-700 whitespace-pre-wrap">{clause.master ?? '—'}</p>
              </div>
              <div>
                <p className="text-slate-500 font-medium">Client-returned</p>
                <p className="text-slate-700 whitespace-pre-wrap">{clause.uploaded ?? '—'}</p>
              </div>
            </div>
          </div>
        ))}
        {anomalies.length === 0 && (
          <p className="text-xs text-green-700">All clauses matched the master template exactly.</p>
        )}
      </div>
    </div>
  );
}
