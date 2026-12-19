import type React from 'react';
import { useState } from 'react';
import { api, findAnswer, priorityPersonas } from '../api';
import type { Answer, Discovery, Module, Question, FocusOffer, Persona } from '../api';
import { renderPrompt } from '@shared/narrative';
import { moduleSteps, OffersEditor, GroupsEditor, PersonasEditor, LinksEditor } from '../client/ModulePage';
import { DiscoveryCtx } from '../client/ProjectRoutes';

// Rishari's editor for one chapter's answers. Each answer saves on its own, with the same checks as the
// client's save, and is recorded in the answer history and audit log as an admin edit.

type Item = { q: Question; offer: FocusOffer | null; persona: Persona | null };
type Status = Answer['status'];

const EDITABLE = new Set(['short_text', 'long_text', 'url', 'single_select', 'multi_select', 'labeled_examples']);
// Products and services, customer company types, personas, and connections are lists with their own forms.
// The admin editor reuses the client's forms, pointed at the admin routes.
const LISTS = new Set(['offer_list', 'customer_groups', 'personas', 'solution_links']);

function itemsFor(d: Discovery, m: Module): Item[] {
  const personas = priorityPersonas(d);
  const out: Item[] = [];
  for (const s of moduleSteps(m, d.focusOffers, personas)) {
    if (s.kind === 'website') { out.push({ q: s.question, offer: null, persona: null }); continue; }
    if (s.kind === 'fields') { s.questions.forEach((q) => out.push({ q, offer: null, persona: null })); continue; }
    if (s.question.kind === 'persona_fields') {
      personas.forEach((p) => out.push({ q: { ...s.question, prompt: `${s.question.prompt} (${p.role_title})`, input_type: 'long_text' }, offer: null, persona: p }));
      continue;
    }
    for (const g of [{ question: s.question, probes: s.probes }, ...s.group]) {
      out.push({ q: g.question, offer: s.offer, persona: s.persona });
      g.probes.forEach((pq) => out.push({ q: pq, offer: s.offer, persona: s.persona }));
    }
  }
  return out.filter((i) => LISTS.has(i.q.kind) || EDITABLE.has(i.q.input_type));
}

export function EditAnswers({ d, m, pid, onDone, reload }: { d: Discovery; m: Module; pid: string; onDone: () => void; reload: () => Promise<void> }) {
  const items = itemsFor(d, m);
  const ctx = { d, reload, patchAnswer: () => undefined, listBase: `/api/admin/projects/${pid}` };
  return (
    <DiscoveryCtx.Provider value={ctx}>
      <div className="admin-edit">
        <p className="small muted">Answers save one at a time, and list items save with their own Save button. Changes show up for the client the next time they load the page, and each one is recorded as made by Rishari.</p>
        {items.length === 0 && <p className="muted">Nothing to edit in this chapter yet.</p>}
        {items.map((i) => {
          const key = `${i.q.id}-${i.offer?.id ?? ''}-${i.persona?.id ?? ''}`;
          if (!LISTS.has(i.q.kind)) return <EditField key={key} d={d} pid={pid} item={i} />;
          const scope = i.persona?.role_title;
          return (
            <div className="answer-block" key={key}>
              {scope && <p className="small"><span className="tag">{scope}</span></p>}
              {i.q.kind === 'offer_list' ? <OffersEditor q={i.q} />
                : i.q.kind === 'customer_groups' ? <GroupsEditor q={i.q} />
                : i.q.kind === 'personas' ? <PersonasEditor q={i.q} />
                : <LinksEditor q={i.q} persona={i.persona} />}
            </div>
          );
        })}
        <p><button type="button" className="secondary" onClick={onDone}>Done editing</button></p>
      </div>
    </DiscoveryCtx.Provider>
  );
}

function EditField({ d, pid, item }: { d: Discovery; pid: string; item: Item }) {
  const { q, offer, persona } = item;
  const existing = findAnswer(d, q.id, offer?.id ?? null, persona?.id ?? null);
  const [value, setValue] = useState<unknown>(existing?.value ?? null);
  const [status, setStatus] = useState<Status>(existing?.status ?? 'empty');
  const [rev, setRev] = useState<number | undefined>(existing?.revision);
  const [state, setState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'failed'>('idle');
  const [err, setErr] = useState('');
  const id = `ae-${q.id}-${offer?.id ?? 'c'}-${persona?.id ?? 'c'}`;
  const prompt = renderPrompt(q, offer, persona);
  const scope = [offer?.name, persona?.role_title].filter(Boolean).join(' · ');

  const change = (v: unknown) => {
    setValue(v);
    const filled = Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' : v != null;
    setStatus(filled ? 'answered' : status === 'answered' ? 'empty' : status);
    setState('dirty');
  };

  const save = async () => {
    setState('saving'); setErr('');
    const qs = new URLSearchParams([...(offer ? [['offerId', offer.id]] : []), ...(persona ? [['personaId', persona.id]] : [])]).toString();
    try {
      const r = await api<{ revision: number }>(`/api/admin/projects/${pid}/answers/${q.key}${qs ? `?${qs}` : ''}`, {
        method: 'PUT',
        json: { value: status === 'not_applicable' ? null : value, status, contextNote: existing?.context_note ?? null, evidenceStatus: existing?.evidence_status ?? null, evidenceSources: existing?.evidence_sources ?? undefined, baseRevision: rev },
      });
      setRev(r.revision); setState('saved');
    } catch (x) { setState('failed'); setErr((x as Error).message); }
  };

  let input: React.ReactElement;
  switch (q.input_type) {
    case 'short_text': case 'url':
      input = <input id={id} type="text" value={(value as string) ?? ''} onChange={(e) => change(e.target.value)} />;
      break;
    case 'long_text':
      input = <textarea id={id} rows={4} value={(value as string) ?? ''} onChange={(e) => change(e.target.value)} />;
      break;
    case 'single_select':
      input = <select id={id} value={(value as string) ?? ''} onChange={(e) => change(e.target.value || null)}>
        <option value="">Choose one</option>{q.options.map((o) => <option key={o}>{o}</option>)}
      </select>;
      break;
    case 'multi_select': {
      const vals = (value as string[]) ?? [];
      input = <div className="choices">{q.options.map((o) => (
        <label key={o} className="choice"><input type="checkbox" checked={vals.includes(o)} onChange={(e) => change(e.target.checked ? [...vals, o] : vals.filter((v) => v !== o))} /><span>{o}</span></label>
      ))}</div>;
      break;
    }
    default: { // labeled_examples: one example per line keeps its label
      const rows = (value as { text: string; label: string }[]) ?? [];
      input = <>{(rows.length ? rows : [{ text: '', label: 'Observed' }]).map((r, n) => (
        <textarea key={n} id={n === 0 ? id : `${id}-${n}`} rows={3} value={r.text} style={{ marginBottom: '0.5rem' }}
          onChange={(e) => { const next = (rows.length ? rows : [{ text: '', label: 'Observed' }]).map((x, j) => (j === n ? { ...x, text: e.target.value } : x)).filter((x) => x.text.trim()); change(next.length ? next : null); }} />
      ))}</>;
    }
  }

  return (
    <div className="answer-block field">
      <label htmlFor={id} className="q">{prompt}{scope && <span className="tag">{scope}</span>}</label>
      {input}
      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', marginTop: '0.5rem' }}>
        <label className="small" htmlFor={`${id}-st`}>Status</label>
        <select id={`${id}-st`} value={status} style={{ maxWidth: '14rem' }} onChange={(e) => { setStatus(e.target.value as Status); setState('dirty'); }}>
          <option value="answered">Answered</option>
          <option value="empty">No answer</option>
          {q.allow_not_sure && <option value="not_sure">Not sure yet</option>}
          <option value="discuss">Discuss with Rishari</option>
          {q.allow_not_applicable && <option value="not_applicable">Not applicable</option>}
        </select>
        <button type="button" onClick={save} disabled={state !== 'dirty' && state !== 'failed'}>{state === 'saving' ? 'Saving...' : 'Save answer'}</button>
        <span role="status" className="small">{state === 'saved' ? 'Saved.' : state === 'dirty' ? 'Not saved yet.' : ''}</span>
      </div>
      {err && <p className="notice" role="alert">{err}</p>}
    </div>
  );
}
