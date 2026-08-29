const COLORS = {
  slate: 'bg-slate-100 text-slate-700',
  blue: 'bg-blue-100 text-blue-800',
  green: 'bg-green-100 text-green-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-800',
};

export default function Badge({ children, color = 'slate' }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${COLORS[color]}`}>
      {children}
    </span>
  );
}

const CHECKLIST_STATUS_COLOR = {
  PENDING: 'slate',
  DISPATCHED: 'blue',
  RECEIVED: 'amber',
  VERIFIED: 'green',
};

const DOCUMENT_STATUS_COLOR = {
  UPLOADED: 'slate',
  OCR_DONE: 'blue',
  COMPARED: 'amber',
  DISPATCHED: 'blue',
  SIGNED: 'green',
};

export function StatusBadge({ status, kind = 'checklist' }) {
  const map = kind === 'document' ? DOCUMENT_STATUS_COLOR : CHECKLIST_STATUS_COLOR;
  return <Badge color={map[status] || 'slate'}>{status}</Badge>;
}

export function MatchBadge({ pct, status }) {
  if (status === 'MATCH') return <Badge color="green">{pct}% match</Badge>;
  if (status === 'MISSING') return <Badge color="red">Missing</Badge>;
  if (status === 'UNEXPECTED_ADDITION') return <Badge color="red">Unexpected text</Badge>;
  return <Badge color="amber">{pct}% match — review</Badge>;
}
