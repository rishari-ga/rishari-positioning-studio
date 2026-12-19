import { useEffect, useRef } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useDiscovery } from './ProjectRoutes';
import { ProgressStrip, afterChapter, moduleSteps } from './ModulePage';
import { ChapterSummary } from './Followups';
import { ModuleAnswers, ModuleControls } from './ReviewPage';
import { priorityPersonas } from '../api';

// End of a chapter: a short "here's what we heard" before the next one, so the work visibly adds up.
// The summary is AI-assisted and labeled as such; the client's own answers sit right under it.
export function RecapPage() {
  const { moduleKey } = useParams();
  const { d, reload } = useDiscovery();
  const nav = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); window.scrollTo(0, 0); }, [moduleKey]);
  const mi = d.modules.findIndex((m) => m.key === moduleKey);
  const m = d.modules[mi];
  if (!m) return <Navigate to={`/p/${d.project.id}`} replace />;
  const lastStep = Math.max(0, moduleSteps(m, d.focusOffers, priorityPersonas(d)).length - 1);
  const next = d.modules[mi + 1];
  const prog = d.progress.find((p) => p.module_id === m.id);
  return (
    <div className="focus">
      <ProgressStrip current={m.key} chapter={mi + 1} title={m.title} />
      <main id="main" className="focus-main">
        <p className="eyebrow">Chapter {mi + 1} recap</p>
        <h1 ref={heading} tabIndex={-1} className="question-prompt" style={{ marginTop: 0 }}>Here's what we heard about {m.title.charAt(0).toLowerCase() + m.title.slice(1)}</h1>
        <p className="help">Take a quick look. If something is off, fix it now or tell us below. If it looks right, keep going.</p>
        <ChapterSummary pid={d.project.id} moduleKey={m.key} />
        <details className="card" style={{ marginTop: '1rem' }}>
          <summary>Your answers in this chapter</summary>
          <div style={{ marginTop: '0.75rem' }}><ModuleAnswers d={d} m={m} linkBase={`/p/${d.project.id}`} /></div>
        </details>
        <ModuleControls moduleKey={m.key} marked={prog?.marked_for_discussion ?? false} correction={prog?.client_correction ?? ''} onChange={reload} />
        <div className="nav-row sticky">
          <Link className="button secondary" to={`/p/${d.project.id}/m/${m.key}/${lastStep}`}>Back</Link>
          <span className="small muted nav-hint">{next ? `Next: ${next.title}` : 'Next: check how it connects'}</span>
          <button onClick={() => nav(afterChapter(d, mi))}>{next ? 'Continue' : 'Check how it connects'}</button>
        </div>
      </main>
    </div>
  );
}
