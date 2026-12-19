import { saveTracker, useSaveState } from './saveTracker';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { api } from '../api';
import type { Discovery } from '../api';
import { useSession } from '../session';
import { Welcome } from './Welcome';
import { ModulePage } from './ModulePage';
import { ReviewPage, DonePage } from './ReviewPage';
import { ConnectionsPage } from './Connections';
import { RecapPage } from './Recap';

type Patch = { questionId: string; offerId: string | null; personaId: string | null; revision: number; value: unknown; status: string; contextNote: string | null; evidenceStatus: string | null; evidenceSources?: string[]; reusedFromKey: string | null };
// listBase: where list editors (products, personas, customer types, connections) save. Clients use the
// project route; the admin answers editor points it at the admin route.
type Ctx = { d: Discovery; reload: () => Promise<void>; patchAnswer: (p: Patch) => void; listBase?: string };
export const DiscoveryCtx = createContext<Ctx | null>(null);
export const useDiscovery = () => {
  const c = useContext(DiscoveryCtx);
  if (!c) throw new Error('DiscoveryCtx missing');
  return c;
};

export function ProjectRoutes() {
  const { pid } = useParams();
  const { user } = useSession();
  const [d, setD] = useState<Discovery | null>(null);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try { setD(await api<Discovery>(`/api/projects/${pid}/discovery`)); }
    catch (e) { setError((e as Error).message); }
  }, [pid]);
  useEffect(() => { reload(); }, [reload]);

  const patchAnswer = useCallback((p: Patch) => {
    setD((cur) => {
      if (!cur) return cur;
      const others = cur.answers.filter((a) => !(a.question_id === p.questionId && (a.offer_id ?? null) === p.offerId && (a.persona_id ?? null) === p.personaId));
      return {
        ...cur,
        answers: [...others, { question_id: p.questionId, offer_id: p.offerId, persona_id: p.personaId, value: p.value, status: p.status as never, context_note: p.contextNote,
          evidence_status: p.evidenceStatus, evidence_sources: p.evidenceSources ?? [], reused_from_key: p.reusedFromKey, revision: p.revision }],
        clarifications: p.status === 'empty' ? cur.clarifications : cur.clarifications.filter((c) => !(c.question_key === cur.modules.flatMap((m) => m.questions).find((q) => q.id === p.questionId)?.key && (c.offer_id ?? null) === p.offerId && (c.persona_id ?? null) === p.personaId)),
      };
    });
  }, []);

  if (user?.isAdmin) return <Navigate to={`/admin/p/${pid}`} replace />;
  if (error) return <main className="page" id="main"><h1>Not available</h1><p>{error}</p></main>;
  if (!d) return <p className="page muted">Loading...</p>;
  if (!d.acknowledged) return <DiscoveryCtx.Provider value={{ d, reload, patchAnswer }}><Welcome /></DiscoveryCtx.Provider>;

  return (
    <DiscoveryCtx.Provider value={{ d, reload, patchAnswer }}>
      <SaveBanner />
      <Routes>
        <Route index element={<Navigate to={`m/${firstOpenModule(d)}/0`} replace />} />
        <Route path="m/:moduleKey/recap" element={<RecapPage />} />
        <Route path="m/:moduleKey/:step" element={<ModulePage />} />
        <Route path="connections" element={<ConnectionsPage />} />
        <Route path="review" element={<ReviewPage />} />
        <Route path="done" element={<DonePage />} />
      </Routes>
    </DiscoveryCtx.Provider>
  );
}

function firstOpenModule(d: Discovery): string {
  const answered = new Set(d.answers.filter((a) => a.status !== 'empty').map((a) => a.question_id));
  const m = d.modules.find((mod) => mod.questions.some((q) => q.kind === 'core' && !q.per_offer && !q.per_persona && !answered.has(q.id)));
  return (m ?? d.modules[0]).key;
}

// Stays on screen, whatever page the client is on, until every answer has saved.
function SaveBanner() {
  const st = useSaveState();
  const [busy, setBusy] = useState(false);
  if (!st.failed.length) return null;
  const n = st.failed.length;
  return (
    <div className="save-banner" role="alert">
      {st.failed.every((f) => f.invalid)
        ? <span><strong>{n === 1 ? 'One answer needs a fix.' : `${n} answers need a fix.`}</strong> {st.failed[0].message}</span>
        : <span><strong>{n === 1 ? "One answer didn't save." : `${n} answers didn't save.`}</strong> Keep this tab open. We'll keep your typing here until it saves.</span>}
      <button type="button" disabled={busy} onClick={async () => { setBusy(true); await saveTracker.retryAll(); setBusy(false); }}>{busy ? 'Trying...' : 'Try again'}</button>
    </div>
  );
}
