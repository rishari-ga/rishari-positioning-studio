// Website drafts (intake review, Dec 2026). The client asks us to read their own website; we draft a few factual
// answers they then check: what the company does, the basics, products and services, the customer company type,
// and a few lines that show how they sound. Drafts only fill answers that are still empty, never overwrite the
// client's own words, and are marked so the client and Rishari both know where the wording started.
import { pool, tx } from '../db/pool.js';
import type { CurrentUser } from '../auth/identity.js';
import { HttpError } from '../http.js';
import { audit } from './audit.js';
import { requireClientMember } from './permissions.js';
import { runAi, aiStatus } from '../ai/run.js';
import { clientMaterial } from '../ai/standard.js';
import { normalizeSiteUrl, readSite, SiteError } from '../ai/site.js';
import { WEBSITE_SOURCE } from '../../shared/content.js';
import * as P from '../ai/prompts.js';
import type { z } from 'zod';

type Draft = z.infer<typeof P.websiteDraftSchema>;

async function assertAiAllowed(projectId: string) {
  if (!aiStatus().enabled) throw new HttpError(503, 'ai_unavailable', "Drafting from your website isn't available right now. You can type your answers instead.");
  const p = (await pool.query('SELECT is_fictional FROM projects WHERE id=$1', [projectId])).rows[0];
  if (p?.is_fictional) return;
  const du = (await pool.query("SELECT value FROM site_settings WHERE key='data_use'")).rows[0]?.value;
  if (!du?.reviewed) throw new HttpError(409, 'data_use_not_reviewed', "Drafting from your website isn't turned on yet. You can type your answers instead.");
}

async function savedWebsite(projectId: string): Promise<string | null> {
  const r = (await pool.query(
    `SELECT a.value FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.project_id=$1 AND q.key='m1_website' AND a.offer_id IS NULL AND a.persona_id IS NULL`,
    [projectId])).rows[0];
  return typeof r?.value === 'string' ? r.value : null;
}

export async function draftFromWebsite(user: CurrentUser, projectId: string) {
  await requireClientMember(user, projectId);
  const ack = (await pool.query('SELECT 1 FROM acknowledgments WHERE project_id=$1 AND user_id=$2', [projectId, user.id])).rowCount;
  if (!ack) throw new HttpError(409, 'ack_required', 'Please review and accept the welcome information first.');
  const raw = await savedWebsite(projectId);
  const url = raw ? normalizeSiteUrl(raw) : null;
  if (!url) throw new HttpError(400, 'invalid_website', 'Enter your website address first, like yourcompany.com.');
  await assertAiAllowed(projectId);

  // One run at a time per project.
  const started = await pool.query(
    `INSERT INTO website_prefills(project_id, url, status, requested_by) VALUES ($1,$2,'running',$3)
     ON CONFLICT (project_id) DO UPDATE SET url=EXCLUDED.url, status='running', requested_by=EXCLUDED.requested_by, message=NULL, updated_at=now()
     WHERE website_prefills.status <> 'running' OR website_prefills.updated_at < now() - interval '3 minutes'
     RETURNING project_id`, [projectId, url.toString(), user.id]);
  if (!started.rowCount) throw new HttpError(409, 'already_running', "We're already reading your website. Give it a minute.");

  try {
    let site;
    try { site = await readSite(url); }
    catch (e) {
      const msg = e instanceof SiteError ? e.message : "We couldn't reach that website.";
      throw new HttpError(422, 'site_unreadable', `${msg} You can type your answers instead.`);
    }
    const r = await runAi({
      projectId, task: 'website_draft', prompt: P.WEBSITE_DRAFT, schema: P.websiteDraftSchema, userId: user.id,
      input: `Website: ${url.toString()}\n\n${clientMaterial(site.material)}`, source: site.material, quoteSource: site.material,
    });
    // Voice lines must appear on the site word for word; anything the model reworded is dropped.
    const draft: Draft = { ...r.output, quotes: r.output.quotes.filter((q) => !r.unverifiedQuotes.includes(q)) };
    const drafted = await applyDraft(user, projectId, draft, url);
    await pool.query(
      `UPDATE website_prefills SET status='done', pages=$2, draft=$3, drafted=$4, generation_job_id=$5, applied_at=now(), message=NULL, updated_at=now() WHERE project_id=$1`,
      [projectId, JSON.stringify(site.pages), JSON.stringify(draft), JSON.stringify(drafted), r.jobId]);
    await audit({ projectId, actorId: user.id, action: 'website.drafted', detail: { pages: site.pages.length, drafted } });
  } catch (e) {
    const message = e instanceof HttpError ? e.message : "Drafting from your website didn't work this time. You can type your answers instead.";
    await pool.query(`UPDATE website_prefills SET status='failed', message=$2, updated_at=now() WHERE project_id=$1`, [projectId, message]);
    throw e instanceof HttpError ? e : new HttpError(502, 'website_failed', message);
  }
  return (await pool.query('SELECT url, status, applied_at, drafted, pages, message FROM website_prefills WHERE project_id=$1', [projectId])).rows[0];
}

// Fills only what is still empty. Returns plain labels of what was drafted, for the client's confirmation screen.
async function applyDraft(user: CurrentUser, projectId: string, d: Draft, url: URL): Promise<string[]> {
  const drafted: string[] = [];
  const host = url.hostname.replace(/^www\./, '');
  const voice = d.quotes.length ? `A few lines from ${host} that show how we sound today:\n${d.quotes.map((q) => `"${q.trim()}"`).join('\n')}\n\nDoes this sound like you? Keep it, change it, or tell us how you want to sound instead.` : '';
  const answers: [string, unknown, string][] = [
    ['m1_company', d.companyName.trim(), 'Company name'],
    ['m1_markets', d.markets.trim(), 'Markets you serve'],
    ['m1_model', d.businessModel, 'Business model'],
    ['m1_what', d.whatWeDo.trim(), 'What your company does'],
    ['m10_right', voice, 'Examples of how you sound'],
  ];
  await tx(async (c) => {
    for (const [key, value, label] of answers) {
      if (Array.isArray(value) ? !value.length : !value) continue;
      const q = (await c.query(`SELECT q.id, q.current_version FROM questions q JOIN question_modules m ON m.id=q.module_id WHERE q.key=$1 AND q.active AND m.active`, [key])).rows[0];
      if (!q) continue;
      const existing = (await c.query(`SELECT id, status FROM answers WHERE project_id=$1 AND question_id=$2 AND offer_id IS NULL AND persona_id IS NULL FOR UPDATE`, [projectId, q.id])).rows[0];
      if (existing && existing.status !== 'empty') continue; // never overwrite the client's own answer
      const params = [JSON.stringify(value), 'answered', WEBSITE_SOURCE];
      const saved = existing
        ? (await c.query(`UPDATE answers SET value=$2, status=$3, reused_from_key=$4, revision=revision+1, question_version=$5, updated_by=$6, updated_at=now() WHERE id=$1 RETURNING id, revision`,
            [existing.id, ...params, q.current_version, user.id])).rows[0]
        : (await c.query(`INSERT INTO answers(project_id, question_id, offer_id, persona_id, question_version, value, status, reused_from_key, revision, updated_by)
             VALUES ($1,$2,NULL,NULL,$3,$4,$5,$6,1,$7) RETURNING id, revision`, [projectId, q.id, q.current_version, ...params, user.id])).rows[0];
      await c.query(`INSERT INTO answer_revisions(answer_id, project_id, offer_id, persona_id, revision, value, status, reused_from_key, created_by) VALUES ($1,$2,NULL,NULL,$3,$4,$5,$6,$7)`,
        [saved.id, projectId, saved.revision, ...params, user.id]);
      drafted.push(label);
    }
    // Products and services: only when the client hasn't listed any yet.
    const offerCount = (await c.query('SELECT count(*)::int AS n FROM offers WHERE project_id=$1 AND deleted_at IS NULL', [projectId])).rows[0].n;
    const offers = d.offers.filter((o) => o.name.trim());
    if (!offerCount && offers.length) {
      for (const [i, o] of offers.entries()) {
        await c.query(`INSERT INTO offers(project_id, name, description, intended_customer, availability, pricing_approach, sort_order, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [projectId, o.name.trim(), o.description.trim() || null, o.intendedCustomer.trim() || null, o.availability === 'unknown' ? null : o.availability, o.pricingApproach.trim() || null, i, WEBSITE_SOURCE]);
      }
      drafted.push(`${offers.length} product${offers.length === 1 ? '' : 's'} or service${offers.length === 1 ? '' : 's'}`);
    }
    const groupCount = (await c.query('SELECT count(*)::int AS n FROM customer_groups WHERE project_id=$1 AND deleted_at IS NULL', [projectId])).rows[0].n;
    if (!groupCount && d.customerType.trim()) {
      await c.query(`INSERT INTO customer_groups(project_id, name, is_priority, sort_order, created_by, source) VALUES ($1,$2,true,0,$3,$4)`, [projectId, d.customerType.trim(), user.id, WEBSITE_SOURCE]);
      drafted.push('Type of customer company');
    }
  });
  return drafted;
}
