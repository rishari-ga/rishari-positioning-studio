import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import type { Summary } from '../api';
import { SummaryCard } from '../client/Connections';
import { EVIDENCE_OPTIONS } from '@shared/narrative';
import { ItemActions, ClientRequests, OpenItemsList } from './Review';
import type { ItemDecision, ClientRequest, OpenItems } from './Review';

type Field = { key: string; label: string; important: boolean; optional: boolean; status: string; reason: string; overridden: boolean; questionKey: string | null; prompt: string | null; value: unknown; evidenceStatus: string | null; itemKey?: string; decision?: string | null };
type Scope = { offer: { id: string; name: string; availability: string | null } | null; persona: { id: string; name: string } | null; fields: Field[] };
type Section = { key: string; title: string; scope: 'company' | 'persona' | 'offer'; scopes: Scope[] };
const scopeKey = (sc: Scope) => sc.persona?.id ?? sc.offer?.id ?? 'company';
const ScopeLabel = ({ sc }: { sc: Scope }) => (sc.persona ? <p className="eyebrow" style={{ marginBottom: '0.4rem' }}>Persona: {sc.persona.name}</p> : sc.offer ? <p className="eyebrow" style={{ marginBottom: '0.4rem' }}>{sc.offer.name}{sc.offer.availability === 'planned' ? ' (planned)' : ''}</p> : null);

const STATUS: Record<string, string> = {
  not_asked: 'Not asked', captured: 'Captured', needs_clarification: 'Needs clarification', hypothesis: 'Hypothesis to test', not_applicable: 'Not applicable',
};
const evidence = (v: string | null) => EVIDENCE_OPTIONS.find((o) => o.value === v)?.label ?? null;
const excerpt = (v: unknown) => {
  const t = typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : (x as { text?: string }).text ?? '')).join('; ') : '';
  return t.length > 160 ? `${t.slice(0, 160)}...` : t;
};

// Coverage (Section 14): what the discovery captured, and one clear choice for each gap. No scores.
const GAP = (f: Field) => f.status !== 'captured' && f.status !== 'not_applicable';
export function NarrativeTab() {
  const { pid } = useParams();
  const [data, setData] = useState<{ coverage: Section[]; clarifications: ClientRequest[] } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => api<{ coverage: Section[]; clarifications: ClientRequest[] }>(`/api/admin/projects/${pid}/narrative`).then(setData), [pid]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <p className="muted">Loading...</p>;
  const all = data.coverage.flatMap((s) => s.scopes.flatMap((sc) => sc.fields));
  const gaps = all.filter(GAP);
  const undecided = gaps.filter((f) => !f.decision).length;
  const visible = (f: Field) => showAll || GAP(f) || !!f.decision;
  return (
    <>
      <p className="muted small">The parts of the buyer story discovery is meant to capture. For each gap, choose what happens next: discuss it on the call, ask the client, accept it as an assumption, or mark it not needed. Missing customer proof is not an error.</p>
      <div className="summary-bar">
        <span><strong>{undecided}</strong> gap{undecided === 1 ? '' : 's'} need a decision</span>
        <span><strong>{all.filter((f) => f.decision === 'agenda').length}</strong> on the call agenda</span>
        <span><strong>{all.filter((f) => f.decision === 'ask').length}</strong> asked the client</span>
        <label className="toggle small"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show covered items too</label>
      </div>
      <ClientRequests pid={pid!} requests={data.clarifications} onChange={load} compact />
      {data.coverage.map((sec) => {
        const scopes = sec.scopes.filter((sc) => sc.fields.some(visible));
        if (!showAll && scopes.length === 0) return null;
        return (
          <section key={sec.key} className="card">
            <h2 style={{ marginTop: 0 }}>{sec.title}</h2>
            {sec.scopes.length === 0 && <p className="muted small">No priority personas yet.</p>}
            {scopes.map((sc) => (
              <div key={scopeKey(sc)} style={{ marginBottom: '1rem' }}>
                <ScopeLabel sc={sc} />
                <table className="stack coverage">
                  <thead><tr><th style={{ width: '22%' }}>Element</th><th style={{ width: '16%' }}>Status</th><th>What we have</th><th style={{ width: '34%' }}>What happens next</th></tr></thead>
                  <tbody>{sc.fields.filter(visible).map((f) => (
                    <tr key={f.key}>
                      <td data-label="Element" className="stack-head">{f.label}{f.important && <span className="tag">Key</span>}{f.optional && <span className="tag">Optional</span>}</td>
                      <td data-label="Status"><strong>{STATUS[f.status]}</strong><div className="small muted">{f.reason}</div></td>
                      <td data-label="What we have" className="small">{excerpt(f.value) || <span className="muted">Nothing yet.</span>}{f.evidenceStatus && <div><span className="tag">{evidence(f.evidenceStatus)}</span></div>}</td>
                      <td data-label="What happens next">
                        {GAP(f) || f.decision ? (
                          <ItemActions decision={(f.decision as ItemDecision) ?? null} canAsk={!!f.questionKey} pid={pid!} extra="covered" compact label={f.label}
                            onAction={async (a) => { await api(`/api/admin/projects/${pid}/coverage/action`, { method: 'POST', json: { fieldKey: f.key, offerId: sc.offer?.id ?? null, personaId: sc.persona?.id ?? null, action: a } }); await load(); }} />
                        ) : <span className="small muted">Nothing needed.</span>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ))}
          </section>
        );
      })}
      {!showAll && gaps.length === 0 && <p className="muted">No gaps. Every element is captured or not needed.</p>}
    </>
  );
}

type Flag = {
  id: string; issue: string; priority: string; source_refs: { questionKey: string; offerId: string | null; prompt: string }[]; noticed: string; suggested_action: string;
  example: string | null; why: string | null; client_question: string | null; decision: string | null; reviewer_note: string | null; offer_name: string | null; persona_name: string | null; check_key: string | null; origin?: 'rule' | 'ai';
};
// Flag decisions as stored, mapped to the same four choices Coverage uses.
const TO_ITEM: Record<string, ItemDecision> = { agenda: 'agenda', clarification_requested: 'ask', assumption: 'assumption', dismissed: 'not_needed', resolved: 'resolved', accepted: 'reviewed' };
const FROM_ITEM: Record<string, string | null> = { agenda: 'agenda', ask: 'clarification_requested', assumption: 'assumption', not_needed: 'dismissed', resolved: 'resolved', undo: null };

function FlagCard({ f, pid, onChange }: { f: Flag; pid: string; onChange: () => void }) {
  const decided = !!f.decision;
  return (
    <article className={`card flag${decided ? ' decided' : ''}`}>
      <p className="eyebrow" style={{ marginBottom: '0.3rem' }}>{f.origin === 'ai' ? 'AI review · ' : 'Rule check · '}{f.priority} priority{f.persona_name ? ` · Persona: ${f.persona_name}` : ''}{f.offer_name ? ` · ${f.offer_name}` : ''}</p>
      <h2 style={{ marginTop: 0 }}>{f.issue}</h2>
      <p><strong>What we noticed.</strong> {f.noticed}</p>
      <p><strong>Suggested action.</strong> {f.suggested_action}</p>
      {f.client_question && <p><strong>Question to ask.</strong> "{f.client_question}"</p>}
      {(f.example || f.why) && (
        <details className="small" style={{ marginBottom: '0.75rem' }}>
          <summary>Why it matters, with an example</summary>
          {f.why && <p style={{ marginTop: '0.5rem' }}>{f.why}</p>}
          {f.example && <p><em>Example.</em> {f.example}</p>}
        </details>
      )}
      {f.source_refs.length > 0 && <p className="small muted"><strong>From:</strong> {f.source_refs.map((r) => r.prompt).join(' | ')}</p>}
      {f.reviewer_note && <p className="small"><strong>Reviewer note:</strong> {f.reviewer_note}</p>}
      <ItemActions decision={f.decision ? TO_ITEM[f.decision] ?? 'set' : null} canAsk={f.source_refs.some((r) => r.questionKey)} pid={pid} extra="resolved"
        onAction={async (a) => { await api(`/api/admin/projects/${pid}/flags/${f.id}`, { method: 'PATCH', json: { decision: FROM_ITEM[a] ?? null } }); onChange(); }} />
    </article>
  );
}

export function FlagsTab() {
  const { pid } = useParams();
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api<Flag[]>(`/api/admin/projects/${pid}/flags`).then(setFlags), [pid]);
  useEffect(() => { load(); }, [load]);
  if (!flags) return <p className="muted">Loading...</p>;
  const todo = flags.filter((f) => !f.decision);
  const done = flags.filter((f) => f.decision);
  return (
    <>
      <p className="muted small">Answers worth a closer look. <strong>Rule checks</strong> follow fixed rules. <strong>AI review</strong> reads the latest submitted version for contradictions and vague or unsupported claims. For each flag, choose what happens next.</p>
      <p>
        <button onClick={async () => { setMsg('Running rule checks...'); const r = await api<{ found: number; created: number }>(`/api/admin/projects/${pid}/checks`, { method: 'POST' }); setMsg(`Rule checks found ${r.found} item${r.found === 1 ? '' : 's'}; ${r.created} new.`); load(); }}>Run rule checks</button>{' '}
        <button className="secondary" onClick={async () => {
          setMsg('AI review running. This can take up to a minute...');
          try { const r = await api<{ found: number; created: number }>(`/api/admin/projects/${pid}/ai-review`, { method: 'POST' }); setMsg(`AI review found ${r.found} item${r.found === 1 ? '' : 's'}; ${r.created} new.`); load(); }
          catch (x) { setMsg((x as Error).message); }
        }}>Run AI review</button>{' '}
        <span role="status" className="small">{msg}</span>
      </p>
      {flags.length === 0 && <p className="muted">Nothing flagged yet. Run the checks after the client submits.</p>}
      {flags.length > 0 && <h2 className="group-head">Needs a decision ({todo.length})</h2>}
      {flags.length > 0 && todo.length === 0 && <p className="muted">All flags have a decision.</p>}
      {todo.map((f) => <FlagCard key={f.id} f={f} pid={pid!} onChange={load} />)}
      {done.length > 0 && (
        <details className="decided-group">
          <summary><h2 className="group-head" style={{ display: 'inline' }}>Decided ({done.length})</h2></summary>
          {done.map((f) => <FlagCard key={f.id} f={f} pid={pid!} onChange={load} />)}
        </details>
      )}
    </>
  );
}

type Basis = {
  snapshot: { id: string; version: number; createdAt: string };
  coverage: Section[];
  connections: Summary[];
  assumptions: { id: string; kind: string; text: string; scopeName: string | null }[];
};
type Approval = { id: string; target_version: string; stale: boolean; created_at: string; actor_email: string; accepted_assumptions: { id: string; text: string }[] };

// Checkpoint C. Unknown fields don't block approval, but every important assumption must be accepted explicitly.
export function SourceApprovalTab() {
  const { pid } = useParams();
  const [data, setData] = useState<{ basis: Basis | null; approvals: Approval[]; open: OpenItems } | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api<{ basis: Basis | null; approvals: Approval[]; open: OpenItems }>(`/api/admin/projects/${pid}/source-approval`).then((r) => { setData(r); setAccepted(new Set()); }), [pid]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <p className="muted">Loading...</p>;
  const { basis, approvals } = data;
  if (!basis) return <p className="muted">The client hasn't submitted discovery yet.</p>;
  const current = approvals.find((a) => !a.stale && a.target_version === String(basis.snapshot.version));
  const all = basis.assumptions.every((a) => accepted.has(a.id));
  return (
    <>
      <p className="muted small">Approving confirms that submitted version {basis.snapshot.version} is the source for strategy work. Drafts will use exactly this version. A newer submission makes this approval stale.</p>
      {current && <p className="ok">Version {basis.snapshot.version} was approved by {current.actor_email} on {new Date(current.created_at).toLocaleString()}.</p>}
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Before you approve</h2>
        <p className="small muted">Approving doesn't need everything settled. Anything still open is carried into strategy as unresolved, so it is never treated as answered.</p>
        <OpenItemsList pid={pid!} open={data.open} />
      </section>
      <details className="card">
        <summary><strong>How it connects</strong> <span className="small muted">(the same summaries the client checked)</span></summary>
        <div style={{ marginTop: '1rem' }}>{basis.connections.map((s) => <SummaryCard key={s.personaId ?? 'company'} s={s} projectId={pid!} />)}</div>
      </details>
      <details className="card">
        <summary><strong>Full coverage list</strong> <span className="small muted">(read only; make changes on Coverage)</span></summary>
        {basis.coverage.map((sec) => (
          <div key={sec.key} style={{ marginTop: '1rem' }}>
            <h3 style={{ marginBottom: '0.4rem' }}>{sec.title}</h3>
            {sec.scopes.map((sc) => (
              <div key={scopeKey(sc)}>
                <ScopeLabel sc={sc} />
                {sc.fields.map((f) => (
                  <div className="answer-block" key={f.key}>
                    <p className="q">{f.label} <span className="tag">{STATUS[f.status]}</span>{f.evidenceStatus && <span className="tag">{evidence(f.evidenceStatus)}</span>}</p>
                    <p className="a small">{excerpt(f.value) || <span className="muted">{f.reason}</span>}</p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </details>
      <SourceBrief pid={pid!} />
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Open assumptions ({basis.assumptions.length})</h2>
        {basis.assumptions.length === 0 ? <p className="muted">None. Every key element is captured or marked not applicable.</p> : (
          <>
            <p className="small muted">Tick each one to approve with it as a stated assumption. To settle one first, go back to Coverage or Flags.</p>
            {basis.assumptions.map((a) => (
              <label key={a.id} className="choice" style={{ marginBottom: '0.6rem' }}>
                <input type="checkbox" checked={accepted.has(a.id)} onChange={(e) => { const n = new Set(accepted); if (e.target.checked) n.add(a.id); else n.delete(a.id); setAccepted(n); }} />
                <span>{a.scopeName ? <strong>{a.scopeName}: </strong> : null}{a.text}</span>
              </label>
            ))}
          </>
        )}
        <div className="field" style={{ marginTop: '1rem' }}>
          <label htmlFor="ap-note">Approval note (optional)</label>
          <textarea id="ap-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {msg && <p className="notice" role="alert">{msg}</p>}
        <button disabled={!all} onClick={async () => {
          try { await api(`/api/admin/projects/${pid}/source-approval`, { method: 'POST', json: { snapshotVersion: basis.snapshot.version, acceptedAssumptions: [...accepted], note: note || null } }); setMsg(''); load(); }
          catch (x) { setMsg((x as Error).message); }
        }}>Approve version {basis.snapshot.version} as the source</button>
      </section>
      {approvals.length > 0 && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Approval history</h2>
          <table><thead><tr><th>Version</th><th>By</th><th>When</th><th>Assumptions accepted</th><th>State</th></tr></thead>
            <tbody>{approvals.map((a) => <tr key={a.id}><td>v{a.target_version}</td><td>{a.actor_email}</td><td>{new Date(a.created_at).toLocaleString()}</td><td>{a.accepted_assumptions.length}</td><td>{a.stale ? 'Stale' : 'Current'}</td></tr>)}</tbody>
          </table>
        </section>
      )}
    </>
  );
}

// The connected source brief: what strategy work will use. Built by fixed rules from the approved version; blanks stay blank.
function SourceBrief({ pid }: { pid: string }) {
  const [b, setB] = useState<{ version: number; approved: boolean; markdown: string } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api<{ version: number; approved: boolean; markdown: string }>(`/api/admin/projects/${pid}/source-brief`).then(setB).catch(() => setB(null)); }, [pid]);
  if (!b) return null;
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Connected source brief</h2>
      <p className="small muted">Version {b.version}{b.approved ? ', approved' : ', not approved yet'}. This is the material strategy drafts will start from.</p>
      <button className="secondary" onClick={() => setOpen(!open)}>{open ? 'Hide brief' : 'Show brief'}</button>{' '}
      <button className="secondary" onClick={() => {
        const url = URL.createObjectURL(new Blob([b.markdown], { type: 'text/markdown' }));
        const el = document.createElement('a'); el.href = url; el.download = `source-brief-v${b.version}.md`; el.click(); URL.revokeObjectURL(url);
      }}>Download</button>
      {open && <pre className="brief">{b.markdown}</pre>}
    </section>
  );
}

// Section 9 in admin: the same connected summaries the client sees, read-only, with their corrections.
export function ConnectionsTab() {
  const { pid } = useParams();
  const [s, setS] = useState<Summary[] | null>(null);
  useEffect(() => { api<Summary[]>(`/api/projects/${pid}/connections`).then(setS); }, [pid]);
  if (!s) return <p className="muted">Loading...</p>;
  return (
    <>
      <p className="muted small">One summary for the customer company and one for each priority persona. Client corrections and discussion marks appear at the bottom of each.</p>
      {s.map((x) => <SummaryCard key={x.personaId ?? 'company'} s={x} projectId={pid!} />)}
    </>
  );
}

type Guidance = { key: string; issue: string; action: string; example: string; why: string; client_question: string };

export function GuidanceEditor() {
  const [rows, setRows] = useState<Guidance[] | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  useEffect(() => { api<Guidance[]>('/api/admin/guidance').then(setRows); }, []);
  if (!rows) return <p className="page muted">Loading...</p>;
  const set = (i: number, k: keyof Guidance, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <main className="page wide" id="main">
      <h1 className="admin-title">Guidance library</h1>
      <p className="muted">The explanations, examples, and client questions that flags use. Edits apply to new flags.</p>
      {rows.map((g, i) => (
        <form key={g.key} className="card" onSubmit={async (e) => {
          e.preventDefault();
          try { await api(`/api/admin/guidance/${g.key}`, { method: 'PUT', json: { issue: g.issue, action: g.action, example: g.example, why: g.why, clientQuestion: g.client_question } }); setMsg({ ...msg, [g.key]: 'Saved.' }); }
          catch (x) { setMsg({ ...msg, [g.key]: (x as Error).message }); }
        }}>
          <p className="eyebrow">{(k => k.charAt(0).toUpperCase() + k.slice(1))(g.key.replaceAll('_', ' '))}</p>
          {(['issue', 'action', 'example', 'why', 'client_question'] as const).map((k) => (
            <div className="field" key={k}>
              <label htmlFor={`g-${g.key}-${k}`}>{{ issue: 'Issue', action: 'Suggested action', example: 'Example', why: 'Why it matters', client_question: 'Suggested client question' }[k]}</label>
              <textarea id={`g-${g.key}-${k}`} rows={k === 'example' ? 3 : 2} value={g[k]} onChange={(e) => set(i, k, e.target.value)} />
            </div>
          ))}
          <button type="submit">Save</button> <span role="status" className="small">{msg[g.key]}</span>
        </form>
      ))}
    </main>
  );
}
