// Shared pieces for the review screens after the client submits: one set of choices for every open item,
// the client request list, the call agenda, and the "what's still open" summary.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';

// ---------------------------------------------------------------- One set of choices

export type ItemAction = 'agenda' | 'ask' | 'assumption' | 'not_needed';
export type ItemDecision = ItemAction | 'covered' | 'resolved' | 'reviewed' | 'set' | null;

export const ACTIONS: { key: ItemAction; label: string; help: string }[] = [
  { key: 'agenda', label: 'Discuss on the call', help: 'Adds it to the call agenda at the top of the Briefing.' },
  { key: 'ask', label: 'Ask the client', help: 'Adds the question to the top of the client\u2019s discovery. You let them know.' },
  { key: 'assumption', label: 'Accept as assumption', help: 'Carries it into source approval and strategy as an assumption.' },
  { key: 'not_needed', label: 'Not needed', help: 'Sets it aside. Nothing else happens.' },
];

const CHIP: Record<string, string> = {
  agenda: 'On the call agenda', ask: 'Asked the client', assumption: 'Accepted as assumption', not_needed: 'Not needed',
  covered: 'Marked covered', resolved: 'Resolved', reviewed: 'Reviewed', set: 'Status set by reviewer',
};

// What each choice did, in one line, with a link to where the item now lives.
export function Outcome({ decision, pid }: { decision: ItemDecision; pid: string }) {
  if (decision === 'agenda') return <>Added to the call agenda. <Link to={`/admin/p/${pid}/briefing`}>See the agenda</Link></>;
  if (decision === 'ask') return <>Added to the client's discovery. <Link to={`/admin/p/${pid}`}>Copy a message to send them</Link></>;
  if (decision === 'assumption') return <>Will be listed as an assumption when you approve the source.</>;
  if (decision === 'not_needed') return <>Set aside.</>;
  if (decision === 'covered') return <>Marked as covered.</>;
  if (decision === 'resolved') return <>Resolved.</>;
  return null;
}

export function ItemActions({ decision, canAsk, pid, onAction, extra, compact, label }: {
  decision: ItemDecision; canAsk: boolean; pid: string;
  onAction: (a: ItemAction | 'undo' | 'covered' | 'resolved') => Promise<void>;
  extra?: 'covered' | 'resolved';
  compact?: boolean; label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [changing, setChanging] = useState(false);
  const act = async (a: ItemAction | 'undo' | 'covered' | 'resolved') => {
    setBusy(true); setErr('');
    try { await onAction(a); setChanging(false); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  if (decision && !changing) {
    return (
      <div className="item-actions">
        <span className="decision-chip">{CHIP[decision] ?? decision}</span>
        <p className="small muted" role="status" style={{ margin: '0.35rem 0' }}><Outcome decision={decision} pid={pid} /></p>
        <div className="item-links small">
          <button className="link" disabled={busy} onClick={() => setChanging(true)}>Change</button>
          {extra === 'resolved' && decision !== 'resolved' && <button className="link" disabled={busy} onClick={() => act('resolved')}>Mark resolved</button>}
          <button className="link" disabled={busy} onClick={() => act('undo')}>Undo</button>
        </div>
        {err && <p className="notice small" role="alert">{err}</p>}
      </div>
    );
  }
  if (compact) {
    // A labelled menu for long tables, so each row stays one line tall. Same choices as the buttons.
    return (
      <div className="item-actions">
        <select aria-label={`What happens next${label ? ` for ${label}` : ''}`} value="" disabled={busy} onChange={(e) => { if (e.target.value) act(e.target.value as ItemAction); }}>
          <option value="">Choose what happens next...</option>
          {ACTIONS.map((a) => <option key={a.key} value={a.key} disabled={a.key === 'ask' && !canAsk}>{a.label}{a.key === 'ask' && !canAsk ? ' (no single question to send)' : ''}</option>)}
          {extra === 'covered' && <option value="covered">Mark as covered</option>}
        </select>
        {changing && <div className="item-links small"><button className="link" onClick={() => setChanging(false)}>Cancel</button></div>}
        {err && <p className="notice small" role="alert">{err}</p>}
      </div>
    );
  }
  return (
    <div className="item-actions">
      <div className="choice-row" role="group" aria-label="What should happen to this item?">
        {ACTIONS.map((a) => {
          const off = a.key === 'ask' && !canAsk;
          return (
            <button key={a.key} type="button" className="quiet" disabled={busy || off} aria-pressed={decision === a.key} onClick={() => act(a.key)}
              title={off ? 'There is no single question to send for this item. Discuss it on the call instead.' : a.help}>{a.label}</button>
          );
        })}
      </div>
      {!canAsk && <p className="small muted" style={{ margin: '0.35rem 0 0' }}>No single question to send for this one, so it can't go to the client.</p>}
      <div className="item-links small">
        {extra === 'covered' && <button className="link" disabled={busy} onClick={() => act('covered')}>Mark as covered</button>}
        {changing && <button className="link" onClick={() => setChanging(false)}>Cancel</button>}
      </div>
      {err && <p className="notice small" role="alert">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Client requests

export type ClientRequest = { id: string; question: string; note: string | null; status: string; offer_name: string | null; persona_name: string | null; created_at: string; answered_at: string | null };

export function messageForClient(requests: ClientRequest[]) {
  const open = requests.filter((r) => r.status === 'open');
  const lines = open.map((r, i) => `${i + 1}. ${r.question}${r.persona_name ? ` (about the ${r.persona_name})` : r.offer_name ? ` (about ${r.offer_name})` : ''}`);
  return `Hi,\n\nThanks for completing discovery. I have ${open.length === 1 ? 'one follow-up question' : `${open.length} follow-up questions`} before our call. They're at the top of your discovery when you sign in:\n\n${lines.join('\n')}\n\n${window.location.origin}\n\nThank you,`;
}

export function ClientRequests({ pid, requests, onChange, compact }: { pid: string; requests: ClientRequest[]; onChange: () => void; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const open = requests.filter((r) => r.status === 'open');
  const answered = requests.filter((r) => r.status === 'answered');
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Waiting on the client ({open.length})</h2>
      {open.length === 0 ? <p className="muted small" style={{ marginBottom: 0 }}>Nothing asked yet. Use "Ask the client" on a Coverage gap or a flag to add a question here.</p> : (
        <>
          <p className="small muted">These show at the top of the client's discovery. The app doesn't email them, so send a quick note.</p>
          <ul className="squares">{open.map((r) => (
            <li key={r.id}>{r.question}{r.persona_name ? <span className="muted small"> &middot; {r.persona_name}</span> : r.offer_name ? <span className="muted small"> &middot; {r.offer_name}</span> : null}{' '}
              <button className="link small" onClick={async () => { await api(`/api/admin/projects/${pid}/clarifications/${(r as { id: string }).id}/withdraw`, { method: 'POST' }); onChange(); }}>Withdraw</button>
            </li>
          ))}</ul>
          <button className="secondary" onClick={async () => { await navigator.clipboard?.writeText(messageForClient(requests)).catch(() => undefined); setCopied(true); setTimeout(() => setCopied(false), 2500); }}>Copy message for the client</button>
          <span className="small" role="status" style={{ marginLeft: '0.6rem' }}>{copied ? 'Copied. Paste it into an email.' : ''}</span>
        </>
      )}
      {!compact && answered.length > 0 && <p className="small muted" style={{ margin: '0.75rem 0 0' }}>{answered.length} answered. The answers are in Answers, and show up in a new submitted version.</p>}
    </section>
  );
}

export function useClientRequests(pid: string) {
  const [rows, setRows] = useState<ClientRequest[] | null>(null);
  const load = useCallback(() => api<{ clarifications: ClientRequest[] }>(`/api/admin/projects/${pid}/narrative`).then((r) => setRows(r.clarifications)), [pid]);
  useEffect(() => { load(); }, [load]);
  return { rows, load };
}

// ---------------------------------------------------------------- Call agenda

export type AgendaItem = { id: string; source_type: 'coverage' | 'flag' | 'note' | 'manual'; source_key: string | null; title: string; detail: string | null; client_question: string | null; status: 'open' | 'done'; created_at: string };
const FROM: Record<string, [string, string]> = { coverage: ['From Coverage', 'narrative'], flag: ['From Flags', 'flags'], note: ['From a note', 'notes'], manual: ['Added here', ''] };

export function AgendaPanel({ pid, onChange }: { pid: string; onChange?: () => void }) {
  const [items, setItems] = useState<AgendaItem[] | null>(null);
  const [title, setTitle] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => api<{ items: AgendaItem[] }>(`/api/admin/projects/${pid}/agenda`).then((r) => setItems(r.items)), [pid]);
  useEffect(() => { load(); }, [load]);
  if (!items) return <p className="muted">Loading...</p>;
  const patch = async (id: string, json: object) => { await api(`/api/admin/projects/${pid}/agenda/${id}`, { method: 'PATCH', json }); await load(); onChange?.(); };
  const open = items.filter((i) => i.status === 'open');
  const done = items.filter((i) => i.status === 'done');
  return (
    <section className="card agenda">
      <h2 style={{ marginTop: 0 }}>Call agenda ({open.length})</h2>
      <p className="small muted">Everything you chose to discuss on the call, from Coverage, Flags, and Notes. It updates as you work. No AI step.</p>
      {open.length === 0 && <p className="muted">Nothing on the agenda yet. Choose "Discuss on the call" on a Coverage gap or a flag, or add a topic below.</p>}
      <ol className="agenda-list">{open.map((it, i) => (
        <li key={it.id}>
          <div className="agenda-main">
            <p className="agenda-title">{it.title}</p>
            {it.detail && it.detail !== it.title && <p className="small muted" style={{ margin: '0.15rem 0 0' }}>{it.detail}</p>}
            {it.client_question && <p className="small" style={{ margin: '0.3rem 0 0' }}>Ask: "{it.client_question}"</p>}
            <p className="small muted" style={{ margin: '0.3rem 0 0' }}>{FROM[it.source_type][1] ? <Link to={`/admin/p/${pid}/${FROM[it.source_type][1]}`}>{FROM[it.source_type][0]}</Link> : FROM[it.source_type][0]}</p>
          </div>
          <div className="agenda-tools small">
            <button className="link" disabled={i === 0} onClick={() => patch(it.id, { move: 'up' })} aria-label={`Move "${it.title}" up`}>Up</button>
            <button className="link" disabled={i === open.length - 1} onClick={() => patch(it.id, { move: 'down' })} aria-label={`Move "${it.title}" down`}>Down</button>
            <button className="link" onClick={() => patch(it.id, { status: 'done' })}>Covered on the call</button>
            <button className="link" onClick={() => patch(it.id, { status: 'removed' })}>Remove</button>
          </div>
        </li>
      ))}</ol>
      <form className="agenda-add" onSubmit={async (e) => {
        e.preventDefault(); setErr('');
        try { await api(`/api/admin/projects/${pid}/agenda`, { method: 'POST', json: { title } }); setTitle(''); await load(); onChange?.(); }
        catch (x) { setErr((x as Error).message); }
      }}>
        <label className="sr-only" htmlFor="agenda-new">Add a topic to the agenda</label>
        <input id="agenda-new" type="text" placeholder="Add a topic to discuss" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="secondary" disabled={!title.trim()}>Add topic</button>
      </form>
      {err && <p className="notice small" role="alert">{err}</p>}
      {done.length > 0 && (
        <details style={{ marginTop: '1rem' }}>
          <summary className="small">Covered on the call ({done.length})</summary>
          <ul className="squares small">{done.map((it) => <li key={it.id}>{it.title} <button className="link small" onClick={() => patch(it.id, { status: 'open' })}>Reopen</button></li>)}</ul>
        </details>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- What's still open

export type OpenItems = { undecidedFlags: number; agendaOpen: number; requestsOpen: number };
export function OpenItemsList({ pid, open }: { pid: string; open: OpenItems }) {
  const rows: [number, string, string, string][] = [
    [open.undecidedFlags, 'flag', 'flags', 'still need a decision'],
    [open.agendaOpen, 'agenda item', 'briefing', 'not yet covered on the call'],
    [open.requestsOpen, 'client question', 'narrative', 'not yet answered'],
  ];
  return (
    <ul className="open-items">
      {rows.map(([n, noun, to, what]) => (
        <li key={noun} className={n ? '' : 'clear'}>
          <span className="open-num">{n}</span>
          <span>{n === 1 ? noun : `${noun}s`} {what}</span>
          {n > 0 && <Link className="small" to={`/admin/p/${pid}/${to}`}>Open</Link>}
        </li>
      ))}
    </ul>
  );
}
