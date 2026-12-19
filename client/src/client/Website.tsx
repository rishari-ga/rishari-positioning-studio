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
            <p style={{ fontWeight: 600, marginBottom: '0.4rem' }}>{p.drafted.length ? `We drafted ${p.drafted.length === 1 ? 'one answer' : `${p.drafted.length} answers`} from ${hostOf(p.url)}` : `We read ${hostOf(p.url)}, but your answers were already filled in, so we left them alone.`}</p>
            {p.drafted.length > 0 && <ul className="squares small" style={{ marginBottom: '0.5rem' }}>{p.drafted.map((x) => <li key={x}>{x}</li>)}</ul>}
            <p className="small" style={{ margin: 0 }}>You'll see each draft as you go, marked "Drafted from your website." Change anything that's off. We read {p.pages.length === 1 ? 'your homepage' : `${p.pages.length} pages`}.</p>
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
