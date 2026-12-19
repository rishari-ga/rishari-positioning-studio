// Intake review, Dec 2026: question order and wording, repeat questions retired without losing coverage,
// website drafts (reading only the client's own public site), and the follow-up wording rules.
// Fictional data only. The "website" is a local test server; no real network calls.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import type { Express } from 'express';
import { pool } from '../server/db/pool.js';
import { migrate } from '../server/db/migrate.js';
import { seedContent } from '../server/seed/seed.js';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';
import { ACK } from '../shared/content.js';
import { thePersona, fill } from '../shared/narrative.js';
import { setProviderForTests, type AiProvider, type AiRequest } from '../server/ai/provider.js';
import { allowPrivateHostsForTests, isPublicAddress, normalizeSiteUrl, extractPage, pickKeyPages } from '../server/ai/site.js';
import { FOLLOWUP } from '../server/ai/prompts.js';

let app: Express;
const ADMIN = 'review-admin@fictional-rishari.test';
const CLIENT = 'review-client@fictional-lantern.test';
let pid = '';
let site: http.Server;
let siteUrl = '';
const served: string[] = [];

const calls: AiRequest[] = [];
let draft: unknown = {};
const fake: AiProvider = {
  name: 'fake',
  async generate(r) {
    calls.push(r);
    if (r.schemaName.startsWith('website_draft')) return { text: JSON.stringify(draft), model: r.model, inputTokens: 1000, outputTokens: 500 };
    if (r.schemaName.startsWith('followup')) return { text: JSON.stringify({ needed: false, kind: 'example', question: '' }), model: r.model, inputTokens: 100, outputTokens: 10 };
    if (r.schemaName.startsWith('summary')) return { text: JSON.stringify({ summary: 'You help small clinics.', interpretations: [], openQuestions: [] }), model: r.model, inputTokens: 100, outputTokens: 10 };
    throw new Error(`No script for ${r.schemaName}`);
  },
};

const PAGES: Record<string, string> = {
  '/': `<html><head><title>Lantern Vet Software (fictional)</title><meta name="description" content="Scheduling for small clinics"></head>
    <body><nav><a href="/about">About us</a> <a href="/services">Services</a> <a href="/pricing">Pricing</a> <a href="/login">Log in</a>
    <a href="https://elsewhere.example/partner">Partner</a></nav><script>var secret = "do not read";</script>
    <h1>Booking that runs itself</h1><p>We build scheduling software for independent veterinary clinics, so front desks spend less time on the phone.</p>
    <p>Fewer no-shows. Happier mornings.</p><p>${'Clinic teams use Lantern every day. '.repeat(10)}</p></body></html>`,
  '/about': '<html><body><h1>About</h1><p>Founded by a former practice manager who spent years juggling paper calendars.</p></body></html>',
  '/services': '<html><body><h1>Services</h1><p>Lantern Scheduler and Lantern Reminders.</p></body></html>',
  '/pricing': '<html><body><h1>Pricing</h1><p>Flat monthly price per clinic.</p></body></html>',
  '/login': '<html><body>Sign in</body></html>',
};

async function as(email: string) { const a = request.agent(app); await a.post('/api/dev/login').send({ email }).expect(200); return a; }
const put = (a: request.Agent, key: string, body: object, scope = '') => a.put(`/api/projects/${pid}/answers/${key}${scope}`).send(body);
const answer = async (key: string, personaId: string | null = null) => (await pool.query(
  `SELECT a.value, a.status, a.reused_from_key FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.project_id=$1 AND q.key=$2 AND a.persona_id IS NOT DISTINCT FROM $3`, [pid, key, personaId])).rows[0];

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await seedContent();
  await pool.query('INSERT INTO users(email, is_admin) VALUES ($1, true)', [ADMIN]);
  app = createApp();
  const admin = await as(ADMIN);
  pid = (await admin.post('/api/admin/projects').send({ name: 'Lantern Fictional', isFictional: true }).expect(200)).body.id;
  const tok = (await admin.post(`/api/admin/projects/${pid}/invitations`).send({ email: CLIENT }).expect(200)).body.token;
  const c = await as(CLIENT);
  await c.post('/api/invitations/accept').send({ token: tok }).expect(200);
  await c.post(`/api/projects/${pid}/acknowledgment`).send({ version: ACK.version }).expect(200);
  site = http.createServer((req, res) => {
    served.push(req.url ?? '');
    const body = PAGES[(req.url ?? '/').split('?')[0]];
    if (!body) { res.statusCode = 404; res.end('missing'); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(body);
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
});
afterAll(async () => { allowPrivateHostsForTests(false); await new Promise<void>((r) => site.close(() => r())); });

beforeEach(() => {
  calls.length = 0; served.length = 0;
  config.ai.enabled = true; config.ai.projectMonthlyCapCents = 1500; config.ai.totalMonthlyCapCents = 15000;
  setProviderForTests(fake);
  allowPrivateHostsForTests(false);
  draft = {
    companyName: 'Lantern Vet Software (fictional)',
    whatWeDo: 'We build scheduling and reminder software for independent veterinary clinics, so front desks spend less time on the phone.',
    markets: 'Independent veterinary clinics, United States',
    businessModel: ['Software'],
    offers: [
      { name: 'Lantern Scheduler', description: 'Online booking for clinic appointments.', intendedCustomer: 'Clinic front desks', availability: 'available', pricingApproach: 'Flat monthly price per clinic' },
      { name: 'Lantern Reminders', description: 'Text reminders before visits.', intendedCustomer: '', availability: 'unknown', pricingApproach: '' },
    ],
    customerType: 'Independent veterinary clinics',
    howItWorks: 'Book a demo. We import your client list. Your front desk is live in a week.',
    support: 'Phone and chat support during clinic hours.',
    proof: 'Used by 40 clinics in Ohio. Founded by a former practice manager.',
    proofTypes: ['Founder experience', 'Testimonials'],
    nextStep: 'Book a 20-minute demo',
    quotes: ['Fewer no-shows. Happier mornings.', 'We are the best clinic software in the galaxy.'],
    notes: ['The site lists a flat price but no amounts.'],
  };
});

describe('question order and wording', () => {
  it('opens "How you compare" with what customers would use instead, and asks where it falls short in the same breath', async () => {
    const qs = (await pool.query(`SELECT q.key, qv.prompt FROM questions q JOIN question_modules m ON m.id=q.module_id
      JOIN question_versions qv ON qv.question_id=q.id AND qv.version=q.current_version
      WHERE m.key='alternatives' AND q.active AND qv.kind <> 'probe' ORDER BY q.position`)).rows;
    expect(qs[0].key).toBe('n_alt_offer');
    expect(qs[0].prompt).toBe('If a customer did not choose {offer}, what would they use or do instead, and where does that fall short?');
    expect(qs.map((q) => q.key)).toEqual(['n_alt_offer', 'm7_misunderstand', 'm8_differently', 'm8_today', 'm8_better_choice']);
  });

  it('says "product or service" instead of "offer" in the products chapter', async () => {
    const p = (await pool.query(`SELECT qv.prompt FROM questions q JOIN question_versions qv ON qv.question_id=q.id AND qv.version=q.current_version WHERE q.key='m3_most'`)).rows[0].prompt;
    expect(p).toBe('Which product or service matters most right now?');
  });

  it('writes persona roles the way they read mid-sentence', () => {
    expect(thePersona('Managing partner')).toBe('the managing partner');
    expect(thePersona('CFO')).toBe('the CFO');
    expect(thePersona('VP of Sales')).toBe('the VP of sales'); // Chicago: job titles lowercase mid-sentence
    expect(thePersona('First-time homebuyer')).toBe('the first-time homebuyer');
    expect(fill('What success looks like for {the_persona}', null, { role_title: 'Office manager' })).toBe('What success looks like for the office manager');
  });
});

describe('repeat questions retired', () => {
  it('stops asking the retired repeats but keeps their coverage from the earlier question', async () => {
    const c = await as(CLIENT);
    for (const k of ['nc_keep', 'np_keep', 'np_support', 'np_exaggerate']) {
      expect((await pool.query('SELECT active FROM questions WHERE key=$1', [k])).rows[0].active).toBe(false);
    }
    await put(c, 'nc_keep', { value: 'x', status: 'answered' }).expect(404);
    await put(c, 'cc_effect', { value: 'Staff lose two days a week to phone calls.', status: 'answered' }).expect(200);
    const ops = (await c.post(`/api/projects/${pid}/personas`).send({ roleTitle: 'Front desk lead', purchaseRoles: ['uses'], goal: 'Calm mornings', problem: 'Phones ring nonstop' }).expect(200)).body.id;
    await put(c, 'p_work', { value: 'Constant interruptions while checking pets in.', status: 'answered' }, `?personaId=${ops}`).expect(200);
    const conns = (await c.get(`/api/projects/${pid}/connections`).expect(200)).body;
    const company = conns.find((s: { scope: string }) => s.scope === 'company');
    const persona = conns.find((s: { personaId: string | null }) => s.personaId === ops);
    expect(company.consequences[0].value).toBe('Staff lose two days a week to phone calls.');
    expect(persona.consequences[0].value).toBe('Constant interruptions while checking pets in.');
    expect(company.missing).not.toContain('Consequences if nothing changes');
    await c.delete(`/api/projects/${pid}/personas/${ops}`).expect(200);
  });
});

describe('website drafts', () => {
  it('only reads public addresses', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isPublicAddress(ip)).toBe(false);
    }
    expect(normalizeSiteUrl('lanternvet.example.com')?.toString()).toBe('https://lanternvet.example.com/');
    for (const bad of ['http://127.0.0.1/', 'http://localhost/', 'http://10.0.0.5/admin', 'ftp://example.com', 'http://user:pw@example.com', 'http://example.com:8080/', 'http://intranet/', 'http://printer.local/']) {
      expect(normalizeSiteUrl(bad)).toBeNull();
    }
  });

  it('picks key pages on the same site and skips sign-in pages', () => {
    const home = extractPage(PAGES['/'], 'https://lantern.example/');
    expect(home.text).not.toContain('do not read');
    const picked = pickKeyPages(home);
    expect(picked).toEqual(expect.arrayContaining(['https://lantern.example/about', 'https://lantern.example/services', 'https://lantern.example/pricing']));
    expect(picked.some((u) => u.includes('login') || u.includes('elsewhere'))).toBe(false);
  });

  it('refuses a private address even when the client enters one', async () => {
    const c = await as(CLIENT);
    await put(c, 'm1_website', { value: siteUrl, status: 'answered' }).expect(200);
    const r = await c.post(`/api/projects/${pid}/website-prefill`).expect(400);
    expect(r.body.message).toMatch(/website address/i);
    expect(served).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('drafts only empty answers, marks every draft, and keeps only word-for-word quotes', async () => {
    allowPrivateHostsForTests(true);
    const c = await as(CLIENT);
    await put(c, 'm1_website', { value: siteUrl, status: 'answered' }).expect(200);
    await put(c, 'm1_markets', { value: 'Vet clinics in Ohio', status: 'answered' }).expect(200); // the client's own words win
    const r = await c.post(`/api/projects/${pid}/website-prefill`).expect(200);
    expect(r.body.status).toBe('done');
    expect(r.body.pages).toHaveLength(4);
    expect(served).not.toContain('/login');
    // The model saw the site text inside the client-material wrapper, not the script.
    const input = calls.find((x) => x.schemaName.startsWith('website_draft'))!.input;
    expect(input).toContain('<client_material>');
    expect(input).toContain('former practice manager');
    expect(input).not.toContain('do not read');

    expect((await answer('m1_what')).reused_from_key).toBe('website');
    expect((await answer('m1_company')).value).toBe('Lantern Vet Software (fictional)');
    expect((await answer('m1_model')).value).toEqual(['Software']);
    expect((await answer('m1_markets')).value).toBe('Vet clinics in Ohio');
    expect((await answer('m1_markets')).reused_from_key).toBeNull();
    const voice = (await answer('m10_right')).value as string;
    expect(voice).toContain('"Fewer no-shows. Happier mornings."');
    expect(voice).not.toContain('galaxy');
    // Judgment questions are never drafted.
    expect(await answer('m2_necessary')).toBeUndefined();
    // How it works, support, proof, and the next step are drafted too.
    expect((await answer('pl_steps')).value).toBe('Book a demo. We import your client list. Your front desk is live in a week.');
    expect((await answer('pl_confidence')).reused_from_key).toBe('website');
    expect((await answer('n_guide_credibility')).value).toContain('40 clinics');
    expect((await answer('m9_categories')).value).toEqual(['Founder experience', 'Testimonials']);
    const ready = (await pool.query(`SELECT a.value, a.offer_id FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.project_id=$1 AND q.key='n_action_ready'`, [pid])).rows;
    expect(ready.length).toBeGreaterThan(0); // once for each focus product
    expect(ready.every((x) => x.value === 'Book a 20-minute demo' && x.offer_id)).toBe(true);

    const offers = (await pool.query('SELECT name, availability, source FROM offers WHERE project_id=$1 AND deleted_at IS NULL ORDER BY sort_order', [pid])).rows;
    expect(offers.map((o) => o.name)).toEqual(['Lantern Scheduler', 'Lantern Reminders']);
    expect(offers[1].availability).toBeNull();
    expect(offers.every((o) => o.source === 'website')).toBe(true);
    const group = (await pool.query('SELECT name, is_priority, source FROM customer_groups WHERE project_id=$1', [pid])).rows[0];
    expect(group).toMatchObject({ name: 'Independent veterinary clinics', is_priority: true, source: 'website' });

    const d = (await c.get(`/api/projects/${pid}/discovery`).expect(200)).body;
    expect(d.prefill.drafted).toEqual(expect.arrayContaining(['What your company does', '2 products or services', 'Type of customer company']));
    expect(d.prefill.drafted).not.toContain('Markets you serve');
    // What the client had already written is kept, and the website's version is offered next to it.
    expect(d.prefill.kept).toEqual(['Markets you serve']);
    expect(d.prefill.suggestions.values.m1_markets).toBe('Independent veterinary clinics, United States');
    expect(d.prefill).not.toHaveProperty('draft');
  });

  it('never overwrites on a second run, and saving a drafted product clears its draft mark', async () => {
    allowPrivateHostsForTests(true);
    const c = await as(CLIENT);
    await put(c, 'm1_what', { value: 'We make clinic mornings calmer.', status: 'answered', reusedFromKey: 'website' }).expect(200);
    await c.post(`/api/projects/${pid}/website-prefill`).expect(200);
    expect((await answer('m1_what')).value).toBe('We make clinic mornings calmer.');
    const d = (await c.get(`/api/projects/${pid}/discovery`).expect(200)).body;
    expect(d.prefill.drafted).toEqual([]);
    // Only what the client changed counts as kept; untouched drafts and products already listed aren't mentioned again.
    expect(d.prefill.kept).toEqual(expect.arrayContaining(['What your company does', 'Markets you serve']));
    expect(d.prefill.kept).not.toContain('Products and services');
    expect(d.prefill.kept).not.toContain('How working with you goes');
    expect(d.prefill.suggestions.values.m1_what).toBe((draft as { whatWeDo: string }).whatWeDo);
    expect(d.prefill.suggestions.offers.map((o: { name: string }) => o.name)).toEqual(['Lantern Scheduler', 'Lantern Reminders']);
    // Using the website's version is an ordinary save with the website mark.
    await put(c, 'm1_what', { value: (draft as { whatWeDo: string }).whatWeDo, status: 'answered', reusedFromKey: 'website' }).expect(200);
    expect((await answer('m1_what')).reused_from_key).toBe('website');
    // A product added from the website's suggestions keeps its draft mark until the client edits it.
    const added = (await c.post(`/api/projects/${pid}/offers`).send({ name: 'Lantern Boarding (fictional)', fromWebsite: true }).expect(200)).body;
    expect((await pool.query('SELECT source FROM offers WHERE id=$1', [added.id])).rows[0].source).toBe('website');
    await c.delete(`/api/projects/${pid}/offers/${added.id}`).expect(200);
    expect((await pool.query('SELECT count(*)::int AS n FROM offers WHERE project_id=$1 AND deleted_at IS NULL', [pid])).rows[0].n).toBe(2);
    const o = (await pool.query("SELECT id FROM offers WHERE project_id=$1 AND name='Lantern Scheduler'", [pid])).rows[0];
    await c.put(`/api/projects/${pid}/offers/${o.id}`).send({ name: 'Lantern Scheduler', availability: 'available', priority: 1 }).expect(200);
    expect((await pool.query('SELECT source FROM offers WHERE id=$1', [o.id])).rows[0].source).toBeNull();
  });

  it('only lets the website mark sit on the answers a draft may fill', async () => {
    const c = await as(CLIENT);
    await put(c, 'm2_necessary', { value: 'x', status: 'answered', reusedFromKey: 'website' }).expect(400);
  });

  it('lets the client carry on when AI is off', async () => {
    allowPrivateHostsForTests(true);
    config.ai.enabled = false;
    const c = await as(CLIENT);
    const r = await c.post(`/api/projects/${pid}/website-prefill`).expect(503);
    expect(r.body.message).toMatch(/type your answers/i);
  });
});

describe('follow-up wording', () => {
  it('asks for examples as one illustration, and knows the products list comes later', async () => {
    expect(FOLLOWUP.version).toBe(2);
    expect(FOLLOWUP.body).toMatch(/for instance/);
    expect(FOLLOWUP.body).toMatch(/Never ask them to narrow down to a single offer/);
    const c = await as(CLIENT);
    await put(c, 'm1_what', { value: 'We build scheduling and reminder software for small veterinary clinics across the country.', status: 'answered' }).expect(200);
    await c.post(`/api/projects/${pid}/followups/next`).send({ questionKey: 'm1_what' }).expect(200);
    const input = calls.find((x) => x.schemaName.startsWith('followup'))!.input;
    expect(input).toContain('A later chapter asks them to list every product or service they offer');
  });
});

describe('intake trim', () => {
  it('asks 11 chapters, and retired questions keep their answers but are no longer asked', async () => {
    const order = (await pool.query('SELECT key, title FROM question_modules WHERE active ORDER BY position')).rows;
    expect(order).toHaveLength(11);
    expect(order.find((m) => m.key === 'alternatives').title).toBe('How you compare');
    for (const k of ['m2_name', 'm3_different', 'pr_affected', 'sc_signal', 'sp_know', 'm7_short', 'm8_changes', 'n_guide_service', 'm9_learned', 'm9_avoid', 'm10_careful', 'm11_first', 'm11_working', 'n_action_after', 'n_action_smaller']) {
      expect((await pool.query('SELECT active FROM questions WHERE key=$1', [k])).rows[0].active).toBe(false);
    }
    const inChapter = async (key: string) => (await pool.query('SELECT m.key FROM questions q JOIN question_modules m ON m.id=q.module_id WHERE q.key=$1', [key])).rows[0].key;
    expect(await inChapter('nc_harder')).toBe('problems');
    expect(await inChapter('np_prevent')).toBe('problems');
    expect(await inChapter('m8_differently')).toBe('alternatives');
    expect(await inChapter('n_action_ready')).toBe('solution');
  });

  it('fills the merged coverage fields from the merged answers', async () => {
    const c = await as(CLIENT);
    await put(c, 'sc_company', { value: 'Mornings run on time, and the front desk notices fewer calls.', status: 'answered' }).expect(200);
    await put(c, 'n_guide_empathy', { value: 'Front desks juggle phones and walk-ins at once, so we design for one hand free.', status: 'answered' }).expect(200);
    const admin = await as(ADMIN);
    const cov = (await admin.get(`/api/admin/projects/${pid}/narrative`).expect(200)).body.coverage as { key: string; scopes: { fields: { key: string; status: string }[] }[] }[];
    const field = (sec: string, key: string) => cov.find((x) => x.key === sec)!.scopes[0].fields.find((f) => f.key === key)!;
    expect(field('customer_company', 'company.success_signals').status).not.toBe('not_asked');
  });

  it('puts the questions that moved to the kickoff call on the call agenda once, and never re-adds what a reviewer removed', async () => {
    const c = await as(CLIENT);
    await c.post(`/api/projects/${pid}/submit`).send({ confirmed: true, idempotencyKey: 'trim-submit-1' }).expect(200);
    const admin = await as(ADMIN);
    let items = (await admin.get(`/api/admin/projects/${pid}/agenda`).expect(200)).body.items as { id: string; title: string; source_key: string; client_question: string; status: string }[];
    const call = items.filter((i) => /Asked on the call/.test((i as { detail?: string }).detail ?? ''));
    expect(call.map((i) => i.title)).toEqual(expect.arrayContaining(['What happens after someone says yes', 'Where the messaging is used first', 'How we will know it is working']));
    expect(call.some((i) => i.source_key.startsWith('action.transitional|') && i.title.startsWith('Not-ready-yet step ('))).toBe(true);
    expect(call.find((i) => i.title === 'Where the messaging is used first')!.client_question).toBe('Where will you use this messaging first?');
    const gone = call.find((i) => i.title === 'Where the messaging is used first')!;
    await admin.patch(`/api/admin/projects/${pid}/agenda/${gone.id}`).send({ status: 'removed' }).expect(200);
    await c.post(`/api/projects/${pid}/submit`).send({ confirmed: true, idempotencyKey: 'trim-submit-2' }).expect(200);
    items = (await admin.get(`/api/admin/projects/${pid}/agenda`).expect(200)).body.items;
    expect(items.filter((i) => i.title === 'Where the messaging is used first')).toHaveLength(0);
    expect(items.filter((i) => i.title === 'What happens after someone says yes')).toHaveLength(1);
  });
});

describe('"How do you know this?" takes several answers', () => {
  it('keeps every choice, uses the strongest for coverage, and lets "I don\'t know yet" stand alone', async () => {
    const c = await as(CLIENT);
    await put(c, 'cc_goal', { value: 'Fill every appointment slot.', status: 'answered', evidenceSources: ['founder_belief', 'customer_reported', 'unknown'] }).expect(200);
    const row = (await pool.query(`SELECT evidence_status, evidence_sources FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.project_id=$1 AND q.key='cc_goal'`, [pid])).rows[0];
    expect(row).toEqual({ evidence_status: 'customer_reported', evidence_sources: ['customer_reported', 'founder_belief'] });
    const d = (await c.get(`/api/projects/${pid}/discovery`).expect(200)).body;
    const q = d.modules.flatMap((m: { questions: { key: string; id: string }[] }) => m.questions).find((x: { key: string }) => x.key === 'cc_goal');
    expect(d.answers.find((a: { question_id: string }) => a.question_id === q.id).evidence_sources).toEqual(['customer_reported', 'founder_belief']);
    // An older single choice still saves.
    await put(c, 'cc_goal', { value: 'Fill every appointment slot.', status: 'answered', evidenceStatus: 'observed' }).expect(200);
    expect((await pool.query(`SELECT evidence_sources FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.project_id=$1 AND q.key='cc_goal'`, [pid])).rows[0].evidence_sources).toEqual(['observed']);
  });
});
