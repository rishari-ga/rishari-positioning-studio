import { useState } from 'react';
import type { ReactNode } from 'react';
import { WEBSITE_COPY } from '@shared/content';
import { api } from '../api';
import type { WebsitePrefill } from '../api';
import { useDiscovery } from './ProjectRoutes';
import { saveTracker } from './saveTracker';

const hostOf = (url: string | undefined | null) => { try { return url ? new URL(url).hostname.replace(/^www\./, '') : 'your website'; } catch { return 'your website'; } };

// First screen of the first chapter: the website, and an offer to draft a few answers from it.
export function WebsiteStep({ editor }: { editor: ReactNode }) {
  const { d, reload } = useDiscovery();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const p = d.prefill;
  const run = async () => {
    setErr('');
    // The address has to be saved before the server can read it.
    if (!(await saveTracker.settle())) { setErr('Your website address did not save. Check it, then try again.'); return; }
    setBusy(true);
    try { await api<WebsitePrefill>(`/api/projects/${d.project.id}/website-prefill`, { method: 'POST' }); }
    catch (x) { setErr((x as Error).message); }
    await reload();
    setBusy(false);
  };
  return (
    <section aria-labelledby="site-h">
      <h2 id="site-h" className="question-prompt">{WEBSITE_COPY.heading}</h2>
      <p className="help">{WEBSITE_COPY.body}</p>
      {editor}
      <p style={{ marginTop: '0.5rem' }}>
        <button type="button" className="secondary" onClick={run} disabled={busy}>{busy ? 'Reading your website...' : p?.status === 'done' ? 'Draft again from my website' : WEBSITE_COPY.button}</button>
      </p>
      <div aria-live="polite">
        {busy && <p className="small muted">{WEBSITE_COPY.running}</p>}
        {!busy && err && <p className="notice" role="alert">{err}</p>}
        {!busy && !err && p?.status === 'failed' && p.message && <p className="notice">{p.message}</p>}
        {!busy && p?.status === 'done' && (
          <div className="card ok-card">
            {p.drafted.length > 0 && <>
              <p style={{ fontWeight: 600, marginBottom: '0.4rem' }}>We drafted {p.drafted.length === 1 ? 'one answer' : `${p.drafted.length} answers`} from {hostOf(p.url)}</p>
              <ul className="squares small" style={{ marginBottom: '0.5rem' }}>{p.drafted.map((x) => <li key={x}>{x}</li>)}</ul>
            </>}
            {(p.kept?.length ?? 0) > 0 && <>
              <p style={{ fontWeight: 600, marginBottom: '0.4rem' }}>{p.kept!.length === 1 ? "You'd already answered one of these, so we kept your answer" : `You'd already answered ${p.kept!.length} of these, so we kept your answers`}</p>
              <ul className="squares small" style={{ marginBottom: '0.5rem' }}>{p.kept!.map((x) => <li key={x}>{x}</li>)}</ul>
              <p className="small">Under each one, you'll see what your website says. Press "Use the website's version" to replace your answer, or copy the parts you like.</p>
            </>}
            {!p.drafted.length && !p.kept?.length && <p style={{ fontWeight: 600, marginBottom: '0.4rem' }}>We read {hostOf(p.url)}, but it didn't say enough to draft any answers. You can type them as you go.</p>}
            <p className="small" style={{ margin: 0 }}>{p.drafted.length > 0 ? 'Each draft is marked "Drafted from your website." Change anything that\'s off. ' : ''}We read {p.pages.length === 1 ? 'your homepage' : `${p.pages.length} pages`}.</p>
          </div>
        )}
      </div>
      <p className="small muted" style={{ marginTop: '1rem' }}>{WEBSITE_COPY.noSite}</p>
    </section>
  );
}

// Shown above an answer that started as a website draft.
export function WebsiteDraftNote() {
  const { d } = useDiscovery();
  return <p className="small draft-note"><span className="tag">Drafted from your website</span> {WEBSITE_COPY.note(hostOf(d.prefill?.url))}</p>;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(Array.isArray(a) ? [...a].sort() : typeof a === 'string' ? a.trim() : a ?? null)
  === JSON.stringify(Array.isArray(b) ? [...b].sort() : typeof b === 'string' ? b.trim() : b ?? null);

// The website's version of an answer the client already wrote: shown next to their answer, never applied on its own.
// They can replace their answer with it, or select and copy the parts they want.
export function WebsiteSuggestion({ qKey, current, fromWebsite, onUse }: { qKey: string; current: unknown; fromWebsite: boolean; onUse: (value: unknown) => void }) {
  const { d } = useDiscovery();
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const value = d.prefill?.suggestions?.values?.[qKey];
  const empty = current == null || (typeof current === 'string' && !current.trim()) || (Array.isArray(current) && !current.length);
  // Also shown under a draft the client has since edited, so the website's original wording is still at hand.
  void fromWebsite;
  if (hidden || value == null || empty || sameValue(value, current)) return null;
  const text = Array.isArray(value) ? value.join(', ') : String(value);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* the text is selectable, so they can copy it by hand */ }
  };
  return (
    <div className="card site-suggestion" aria-label="Your website's version">
      <p className="small" style={{ marginBottom: '0.4rem' }}><span className="tag">From your website</span> Here's what {hostOf(d.prefill?.url)} says. Your answer above is unchanged.</p>
      <p className="site-suggestion-text">{text}</p>
      <p style={{ margin: 0 }}>
        <button type="button" className="quiet" onClick={() => onUse(value)}>Use the website's version</button>{' '}
        {!Array.isArray(value) && <button type="button" className="quiet" onClick={copy}>{copied ? 'Copied' : 'Copy it'}</button>}{' '}
        <button type="button" className="quiet" onClick={() => setHidden(true)}>Hide</button>
      </p>
    </div>
  );
}
