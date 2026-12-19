// Website drafts (intake review, Dec 2026). The client asks us to read their own website; we draft a few factual
// answers they then check: what the company does, the basics, products and services, the customer company type,
// how working with them goes, the support and proof they offer, their next step, and a few lines that show how they sound. Drafts only fill answers that are still empty, never overwrite the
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
import { focusOffers } from './intake.js';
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
    const { drafted, kept } = await applyDraft(user, projectId, draft, url);
    await pool.query(
      `UPDATE website_prefills SET status='done', pages=$2, draft=$3, drafted=$4, kept=$5, generation_job_id=$6, applied_at=now(), message=NULL, updated_at=now() WHERE project_id=$1`,
      [projectId, JSON.stringify(site.pages), JSON.stringify(draft), JSON.stringify(drafted), JSON.stringify(kept), r.jobId]);
    await audit({ projectId, actorId: user.id, action: 'website.drafted', detail: { pages: site.pages.length, drafted, kept } });
  } catch (e) {
    const message = e instanceof HttpError ? e.message : "Drafting from your website didn't work this time. You can type your answers instead.";
    await pool.query(`UPDATE website_prefills SET status='failed', message=$2, updated_at=now() WHERE project_id=$1`, [projectId, message]);
    throw e instanceof HttpError ? e : new HttpError(502, 'website_failed', message);
  }
  return (await pool.query('SELECT url, status, applied_at, drafted, kept, pages, message FROM website_prefills WHERE project_id=$1', [projectId])).rows[0];
}

// One place that says which answer each part of the draft goes to. Used to fill empty answers and, where the client
// already answered, to show the website's version next to their answer so they can use it or copy from it.
export function draftAnswers(d: Partial<Draft>, host: string): { key: string; value: unknown; label: string }[] {
  const quotes = d.quotes ?? [];
  const voice = quotes.length ? `A few lines from ${host} that show how we sound today:\n${quotes.map((q) => `"${q.trim()}"`).join('\n')}\n\nDoes this sound like you? Keep it, change it, or tell us how you want to sound instead.` : '';
  const t = (v: string | undefined) => (v ?? '').trim();
  return [
    { key: 'm1_company', value: t(d.companyName), label: 'Company name' },
    { key: 'm1_markets', value: t(d.markets), label: 'Markets you serve' },
    { key: 'm1_model', value: d.businessModel ?? [], label: 'Business model' },
    { key: 'm1_what', value: t(d.whatWeDo), label: 'What your company does' },
    { key: 'pl_steps', value: t(d.howItWorks), label: 'How working with you goes' },
    { key: 'pl_confidence', value: t(d.support), label: 'Support you offer' },
    { key: 'n_action_ready', value: t(d.nextStep), label: 'What someone does when they are ready' },
    { key: 'n_guide_credibility', value: t(d.proof), label: 'Proof you can show' },
    { key: 'm9_categories', value: d.proofTypes ?? [], label: 'What you have today' },
    { key: 'm10_right', value: voice, label: 'Examples of how you sound' },
  ].filter((x) => (Array.isArray(x.value) ? x.value.length : x.value));
}

// What the discovery screens need to offer the website's version next to an answer the client already wrote.
export function websiteSuggestions(row: { url: string; draft: Partial<Draft> | null } | null | undefined) {
  if (!row?.draft) return null;
  const host = new URL(row.url).hostname.replace(/^www\./, '');
  return {
    values: Object.fromEntries(draftAnswers(row.draft, host).map((x) => [x.key, x.value])),
    offers: (row.draft.offers ?? []).filter((o) => o.name.trim()).map((o) => ({ name: o.name.trim(), description: o.description.trim(), intendedCustomer: o.intendedCustomer.trim(), availability: o.availability === 'unknown' ? null : o.availability, pricingApproach: o.pricingApproach.trim() })),
    customerType: (row.draft.customerType ?? '').trim() || null,
  };
}

// Fills only what is still empty. Returns plain labels of what was drafted, and of what the client had already
// answered (kept as they wrote it), for the confirmation on the website screen.
async function applyDraft(user: CurrentUser, projectId: string, d: Draft, url: URL): Promise<{ drafted: string[]; kept: string[] }> {
  const drafted: string[] = [], kept: string[] = [];
  const host = url.hostname.replace(/^www\./, '');
  await tx(async (c) => {
    // Products and services first: the ready-now step is asked for each focus product, so they need to exist.
    const offerNames: string[] = (await c.query('SELECT lower(trim(name)) AS n FROM offers WHERE project_id=$1 AND deleted_at IS NULL', [projectId])).rows.map((r) => r.n);
    const offerCount = offerNames.length;
    const offers = d.offers.filter((o) => o.name.trim());
    if (!offerCount && offers.length) {
      for (const [i, o] of offers.entries()) {
        await c.query(`INSERT INTO offers(project_id, name, description, intended_customer, availability, pricing_approach, sort_order, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [projectId, o.name.trim(), o.description.trim() || null, o.intendedCustomer.trim() || null, o.availability === 'unknown' ? null : o.availability, o.pricingApproach.trim() || null, i, WEBSITE_SOURCE]);
      }
      drafted.push(`${offers.length} product${offers.length === 1 ? '' : 's'} or service${offers.length === 1 ? '' : 's'}`);
    } else if (offers.some((o) => !offerNames.includes(o.name.trim().toLowerCase()))) kept.push('Products and services'); // the rest show as suggestions
    const groupNames: string[] = (await c.query('SELECT lower(trim(name)) AS n FROM customer_groups WHERE project_id=$1 AND deleted_at IS NULL', [projectId])).rows.map((r) => r.n);
    const groupCount = groupNames.length;
    if (!groupCount && d.customerType.trim()) {
      await c.query(`INSERT INTO customer_groups(project_id, name, is_priority, sort_order, created_by, source) VALUES ($1,$2,true,0,$3,$4)`, [projectId, d.customerType.trim(), user.id, WEBSITE_SOURCE]);
      drafted.push('Type of customer company');
    } else if (d.customerType.trim() && !groupNames.includes(d.customerType.trim().toLowerCase())) kept.push('Type of customer company');
    const focus = await focusOffers(projectId, c);
    for (const { key, value, label } of draftAnswers(d, host)) {
      const q = (await c.query(`SELECT q.id, q.current_version, qv.per_offer FROM questions q JOIN question_modules m ON m.id=q.module_id
        JOIN question_versions qv ON qv.question_id=q.id AND qv.version=q.current_version WHERE q.key=$1 AND q.active AND m.active`, [key])).rows[0];
      if (!q) continue;
      let filled = false, skipped = false;
      for (const offerId of q.per_offer && focus.length ? focus.map((o) => o.id) : [null]) {
        const existing = (await c.query(`SELECT id, status, value, reused_from_key FROM answers WHERE project_id=$1 AND question_id=$2 AND offer_id IS NOT DISTINCT FROM $3 AND persona_id IS NULL FOR UPDATE`, [projectId, q.id, offerId])).rows[0];
        if (existing && existing.status !== 'empty') {
          // A draft from an earlier run that nobody changed is simply still there; anything else is the client's answer, kept as is.
          const unchangedDraft = existing.reused_from_key === WEBSITE_SOURCE && JSON.stringify(existing.value) === JSON.stringify(value);
          if (!unchangedDraft) skipped = true;
          continue; // never overwrite the client's own answer
        }
        const params = [JSON.stringify(value), 'answered', WEBSITE_SOURCE];
        const saved = existing
          ? (await c.query(`UPDATE answers SET value=$2, status=$3, reused_from_key=$4, revision=revision+1, question_version=$5, updated_by=$6, updated_at=now() WHERE id=$1 RETURNING id, revision`,
              [existing.id, ...params, q.current_version, user.id])).rows[0]
          : (await c.query(`INSERT INTO answers(project_id, question_id, offer_id, persona_id, question_version, value, status, reused_from_key, revision, updated_by)
               VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,1,$8) RETURNING id, revision`, [projectId, q.id, offerId, q.current_version, ...params, user.id])).rows[0];
        await c.query(`INSERT INTO answer_revisions(answer_id, project_id, offer_id, persona_id, revision, value, status, reused_from_key, created_by) VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8)`,
          [saved.id, projectId, offerId, saved.revision, ...params, user.id]);
        filled = true;
      }
      if (filled) drafted.push(label); else if (skipped) kept.push(label);
    }
  });
  return { drafted, kept };
}
