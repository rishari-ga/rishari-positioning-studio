// Review after submission: one set of choices for coverage gaps and flags, the call agenda,
// client requests, and what carries into the briefing and strategy. Real Postgres, fictional data, scripted AI.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { pool } from '../server/db/pool.js';
import { migrate } from '../server/db/migrate.js';
import { seedContent } from '../server/seed/seed.js';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';
import { ACK } from '../shared/content.js';
import { setProviderForTests, type AiProvider, type AiRequest } from '../server/ai/provider.js';

let app: Express;
const ADMIN = 'review-admin@fictional-rishari.test';
const CLIENT = 'review-client@fictional-harbor.test';
let pid = '';
let owner = '';
const calls: AiRequest[] = [];
const fake: AiProvider = {
  name: 'fake',
  async generate(r) {
    calls.push(r);
    const out = r.schemaName.startsWith('call_briefing') || r.schemaName.startsWith('briefing') ? {
      businessSnapshot: 'A fictional firm.', offers: [], audience: 'Owners.', usefulLanguage: [], evidence: 'None.', limitations: 'None.',
      contradictions: [], openDecisions: [], priorities: [{ title: 'Define growth', why: 'Vague.', questionKeys: [] }],
    } : r.schemaName.startsWith('positioning_options') ? {
      options: [1, 2].map((n) => ({ name: `Option ${n}`, summary: 'Bet.', primaryCustomer: 'Owners', problemFraming: 'Late files', alternative: 'Email', differentiation: 'Checklist', valueProposition: 'On time.', whyItCouldWork: 'Pain.', risks: 'Unproven.', evidenceStrength: 'founder_reported', sourceRefs: ['cc_problem'] })),
      unresolvedDecisions: [],
    } : { flags: [] };
    return { text: JSON.stringify(out), model: r.model, inputTokens: 100, outputTokens: 50 };
  },
};

async function as(email: string) { const a = request.agent(app); await a.post('/api/dev/login').send({ email }).expect(200); return a; }
type Field = { key: string; label: string; status: string; questionKey: string | null; decision: string | null };
type Cov = { coverage: { key: string; scopes: { persona: { id: string } | null; offer: { id: string } | null; fields: Field[] }[] }[]; clarifications: { question: string; status: string; source_key: string | null }[] };
const coverage = async (a: request.Agent): Promise<Cov> => (await a.get(`/api/admin/projects/${pid}/narrative`).expect(200)).body;
const companyField = (c: Cov, key: string) => c.coverage.flatMap((s) => s.scopes).filter((s) => !s.persona && !s.offer).flatMap((s) => s.fields).find((f) => f.key === key)!;
const act = (a: request.Agent, fieldKey: string, action: string) => a.post(`/api/admin/projects/${pid}/coverage/action`).send({ fieldKey, offerId: null, personaId: null, action });
const agenda = async (a: request.Agent) => (await a.get(`/api/admin/projects/${pid}/agenda`).expect(200)).body.items as { id: string; source_type: string; source_key: string; title: string; status: string }[];

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await seedContent();
  await pool.query('INSERT INTO users(email, is_admin) VALUES ($1, true)', [ADMIN]);
  app = createApp();
  const admin = await as(ADMIN);
  pid = (await admin.post('/api/admin/projects').send({ name: 'Review fictional', isFictional: true }).expect(200)).body.id;
  const tok = (await admin.post(`/api/admin/projects/${pid}/invitations`).send({ email: CLIENT }).expect(200)).body.token;
  const c = await as(CLIENT);
  await c.post('/api/invitations/accept').send({ token: tok }).expect(200);
  await c.post(`/api/projects/${pid}/acknowledgment`).send({ version: ACK.version }).expect(200);
  await c.post(`/api/projects/${pid}/offers`).send({ name: 'Records Audit', availability: 'available', priority: 1 }).expect(200);
  owner = (await c.post(`/api/projects/${pid}/personas`).send({ roleTitle: 'Owner', purchaseRoles: ['approves'], goal: 'Sell well', problem: 'Unclear numbers' }).expect(200)).body.id;
  await c.put(`/api/projects/${pid}/answers/cc_problem`).send({ value: 'Clients send files late.', status: 'answered' }).expect(200);
  await c.put(`/api/projects/${pid}/answers/cc_goal`).send({ value: 'Grow the firm.', status: 'answered' }).expect(200);
  await c.post(`/api/projects/${pid}/submit`).send({ confirmed: true, idempotencyKey: 'review-submit-0001' }).expect(200);
  await admin.post(`/api/admin/projects/${pid}/checks`).expect(200);
});

beforeEach(() => { calls.length = 0; config.ai.enabled = true; setProviderForTests(fake); });

// Submitting adds the questions that moved to the kickoff call; these tests are about what a reviewer adds.
const reviewerItems = <T,>(items: T[]) => items.filter((i) => (i as { detail?: string | null }).detail !== 'Asked on the call instead of in the intake.');

describe('coverage choices', () => {
  it('puts a gap on the call agenda, and shows that on the coverage row', async () => {
    const a = await as(ADMIN);
    expect(companyField(await coverage(a), 'company.consequence').decision).toBeNull();
    await act(a, 'company.consequence', 'agenda').expect(200);
    const c = await coverage(a);
    expect(companyField(c, 'company.consequence').decision).toBe('agenda');
    const items = reviewerItems(await agenda(a));
    expect(items).toEqual([expect.objectContaining({ source_type: 'coverage', status: 'open', source_key: 'company.consequence||' })]);
    // Choosing it twice never creates a second agenda item.
    await act(a, 'company.consequence', 'agenda').expect(200);
    expect(reviewerItems(await agenda(a)).length).toBe(1);
  });

  it('asks the client with the question as the client reads it, and replaces the earlier choice', async () => {
    const a = await as(ADMIN);
    await act(a, 'company.consequence', 'ask').expect(200);
    const c = await coverage(a);
    expect(companyField(c, 'company.consequence').decision).toBe('ask');
    expect(reviewerItems(await agenda(a)).filter((i) => i.status === 'open')).toHaveLength(0); // moved off the agenda
    const req = c.clarifications.find((r) => r.source_key === 'company.consequence||')!;
    expect(req.status).toBe('open');
    expect(req.question).not.toMatch(/^[a-z]+_[a-z_]+$/); // a real question, not an internal key
    // The client sees it at the top of their discovery.
    const client = await as(CLIENT);
    const d = (await client.get(`/api/projects/${pid}/discovery`).expect(200)).body;
    expect(d.clarifications.length).toBe(1);
  });

  it('accepts as an assumption, marks not needed, and undoes back to undecided', async () => {
    const a = await as(ADMIN);
    await act(a, 'company.consequence', 'assumption').expect(200);
    let f = companyField(await coverage(a), 'company.consequence');
    expect(f).toMatchObject({ decision: 'assumption', status: 'hypothesis' });
    expect((await coverage(a)).clarifications.filter((r) => r.status === 'open')).toHaveLength(0); // request withdrawn
    await act(a, 'company.consequence', 'not_needed').expect(200);
    expect(companyField(await coverage(a), 'company.consequence')).toMatchObject({ decision: 'not_needed', status: 'not_applicable' });
    await act(a, 'company.consequence', 'undo').expect(200);
    f = companyField(await coverage(a), 'company.consequence');
    expect(f.decision).toBeNull();
    expect(f.status).not.toBe('not_applicable');
  });

  it('refuses to ask the client when there is no single question, and explains what to do instead', async () => {
    const a = await as(ADMIN);
    const r = await act(a, 'company.solution', 'ask').expect(400);
    expect(r.body.message).toMatch(/Discuss it on the call/);
  });
});

describe('flag choices', () => {
  it('adds a flag to the agenda, takes it off when the decision changes, and resets the flag when removed from the agenda', async () => {
    const a = await as(ADMIN);
    const flags = (await a.get(`/api/admin/projects/${pid}/flags`).expect(200)).body as { id: string; decision: string | null; issue: string }[];
    expect(flags.length).toBeGreaterThan(0);
    const f = flags[0];
    await a.patch(`/api/admin/projects/${pid}/flags/${f.id}`).send({ decision: 'agenda' }).expect(200);
    expect((await agenda(a)).find((i) => i.source_key === f.id)).toMatchObject({ title: f.issue, status: 'open' });
    await a.patch(`/api/admin/projects/${pid}/flags/${f.id}`).send({ decision: 'dismissed' }).expect(200);
    expect((await agenda(a)).find((i) => i.source_key === f.id)).toBeUndefined();
    await a.patch(`/api/admin/projects/${pid}/flags/${f.id}`).send({ decision: 'agenda' }).expect(200);
    const item = (await agenda(a)).find((i) => i.source_key === f.id)!;
    await a.patch(`/api/admin/projects/${pid}/agenda/${item.id}`).send({ status: 'removed' }).expect(200);
    const after = ((await a.get(`/api/admin/projects/${pid}/flags`).expect(200)).body as { id: string; decision: string | null }[]).find((x) => x.id === f.id)!;
    expect(after.decision).toBeNull();
    // Undo with a null decision is allowed.
    await a.patch(`/api/admin/projects/${pid}/flags/${f.id}`).send({ decision: null }).expect(200);
  });
});

describe('agenda, briefing, and strategy', () => {
  it('adds notes and typed topics, reorders, and marks items covered on the call', async () => {
    const a = await as(ADMIN);
    const n = (await a.post(`/api/admin/projects/${pid}/notes`).send({ topicType: 'project', topicId: null, noteType: 'assumption', body: 'Owner is the first audience.\nConfirm on the call.' }).expect(200)).body;
    await a.post(`/api/admin/projects/${pid}/notes/${n.id}/agenda`).expect(200);
    await a.post(`/api/admin/projects/${pid}/agenda`).send({ title: 'Pricing for the audit' }).expect(200);
    let items = reviewerItems(await agenda(a)).filter((i) => i.status === 'open');
    expect(items.map((i) => i.title)).toEqual(['Owner is the first audience.', 'Pricing for the audit']);
    await a.patch(`/api/admin/projects/${pid}/agenda/${items[1].id}`).send({ move: 'up' }).expect(200);
    items = reviewerItems(await agenda(a)).filter((i) => i.status === 'open');
    expect(items.map((i) => i.title)).toEqual(['Pricing for the audit', 'Owner is the first audience.']);
    await a.patch(`/api/admin/projects/${pid}/agenda/${items[0].id}`).send({ status: 'done' }).expect(200);
    expect((await agenda(a)).find((i) => i.id === items[0].id)!.status).toBe('done');
  });

  it('gives the briefing the agenda and says when the briefing is out of date', async () => {
    const a = await as(ADMIN);
    await a.post(`/api/admin/projects/${pid}/briefing`).expect(200);
    expect(calls.at(-1)!.input).toContain('Owner is the first audience.');
    expect((await a.get(`/api/admin/projects/${pid}/briefing`).expect(200)).body.changed_since).toBe(false);
    await a.post(`/api/admin/projects/${pid}/agenda`).send({ title: 'Who signs the contract' }).expect(200);
    expect((await a.get(`/api/admin/projects/${pid}/briefing`).expect(200)).body.changed_since).toBe(true);
  });

  it('counts what is still open, and carries open items into strategy as unresolved', async () => {
    const a = await as(ADMIN);
    await act(a, 'company.consequence', 'ask').expect(200);
    const open = (await a.get(`/api/admin/projects/${pid}/dashboard`).expect(200)).body.open;
    expect(open.agendaOpen).toBeGreaterThan(0);
    expect(open.requestsOpen).toBe(1);
    const sa = (await a.get(`/api/admin/projects/${pid}/source-approval`).expect(200)).body;
    expect(sa.open).toEqual(open);
    await a.post(`/api/admin/projects/${pid}/source-approval`).send({ snapshotVersion: sa.basis.snapshot.version, acceptedAssumptions: sa.basis.assumptions.map((x: { id: string }) => x.id) }).expect(200);
    const st = (await a.get(`/api/admin/projects/${pid}/strategy`).expect(200)).body;
    expect(st.carried.open).toEqual(expect.arrayContaining([expect.stringMatching(/^Call agenda: Who signs the contract/), expect.stringMatching(/^Asked the client: /)]));
    await a.post(`/api/admin/projects/${pid}/strategy/options`).expect(200);
    const input = calls.at(-1)!.input;
    expect(input).toContain('Treat these as unresolved');
    expect(input).toContain('Who signs the contract');
    void owner;
  });
});
