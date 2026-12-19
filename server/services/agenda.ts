// The call agenda and the shared "what happens to this item" actions (spec Sections 12 and 13).
// Coverage gaps and flags use the same four choices, so a reviewer always knows where an item goes:
//   Discuss on the call -> an agenda item, shown at the top of the briefing with no AI step.
//   Ask the client      -> a client request, shown at the top of the client's discovery.
//   Accept as assumption-> carried into source approval and strategy as an assumption.
//   Not needed          -> set aside.
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import type { Db } from '../db/pool.js';
import type { CurrentUser } from '../auth/identity.js';
import { notFound } from '../http.js';
import { audit } from './audit.js';
import { requireAdmin } from './permissions.js';
import { fill } from '../../shared/narrative.js';
import { CALL_QUESTIONS } from '../seed/questions.js';

export type AgendaSource = 'coverage' | 'flag' | 'note' | 'manual';
export const coverageKey = (fieldKey: string, offerId: string | null | undefined, personaId: string | null | undefined) =>
  `${fieldKey}|${offerId ?? ''}|${personaId ?? ''}`;

export async function listAgenda(projectId: string, db: Db = pool) {
  return (await db.query(
    `SELECT id, source_type, source_key, title, detail, client_question, position, status, created_at, updated_at
     FROM agenda_items WHERE project_id=$1 AND status <> 'removed' ORDER BY (status='done'), position, created_at`, [projectId])).rows;
}

export async function addAgendaItem(
  admin: CurrentUser, projectId: string,
  input: { sourceType: AgendaSource; sourceKey?: string | null; title: string; detail?: string | null; clientQuestion?: string | null },
  db: Db = pool,
) {
  if (input.sourceKey) {
    const existing = (await db.query(
      `SELECT id FROM agenda_items WHERE project_id=$1 AND source_type=$2 AND source_key=$3 AND status <> 'removed'`,
      [projectId, input.sourceType, input.sourceKey])).rows[0];
    if (existing) {
      await db.query(`UPDATE agenda_items SET status='open', updated_at=now() WHERE id=$1`, [existing.id]);
      return existing;
    }
  }
  const pos = (await db.query(`SELECT COALESCE(max(position), 0) + 1 AS p FROM agenda_items WHERE project_id=$1 AND status <> 'removed'`, [projectId])).rows[0].p;
  const r = (await db.query(
    `INSERT INTO agenda_items(project_id, source_type, source_key, title, detail, client_question, position, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [projectId, input.sourceType, input.sourceKey ?? null, input.title.slice(0, 300), input.detail ?? null, input.clientQuestion ?? null, pos, admin.id])).rows[0];
  await audit({ projectId, actorId: admin.id, action: 'agenda.added', targetType: 'agenda_item', targetId: r.id, detail: { source: input.sourceType } }, db);
  return r;
}

export async function removeAgendaBySource(projectId: string, sourceType: AgendaSource, sourceKey: string, db: Db = pool) {
  await db.query(`UPDATE agenda_items SET status='removed', updated_at=now() WHERE project_id=$1 AND source_type=$2 AND source_key=$3 AND status <> 'removed'`,
    [projectId, sourceType, sourceKey]);
}

export const manualAgendaInput = z.object({ title: z.string().trim().min(1).max(300), detail: z.string().trim().max(2000).nullable().optional() });
export async function addManual(admin: CurrentUser, projectId: string, input: z.infer<typeof manualAgendaInput>) {
  requireAdmin(admin);
  return addAgendaItem(admin, projectId, { sourceType: 'manual', title: input.title, detail: input.detail ?? null });
}

export async function addNoteToAgenda(admin: CurrentUser, projectId: string, noteId: string) {
  requireAdmin(admin);
  const n = (await pool.query('SELECT id, body FROM review_notes WHERE id=$1 AND project_id=$2', [noteId, projectId])).rows[0];
  if (!n) throw notFound();
  const first = String(n.body).split('\n')[0];
  return addAgendaItem(admin, projectId, { sourceType: 'note', sourceKey: n.id, title: first.length > 140 ? `${first.slice(0, 137)}...` : first, detail: n.body });
}

export const agendaUpdateInput = z.object({
  title: z.string().trim().min(1).max(300).optional(), detail: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(['open', 'done', 'removed']).optional(), move: z.enum(['up', 'down']).optional(),
});
export async function updateAgendaItem(admin: CurrentUser, projectId: string, id: string, input: z.infer<typeof agendaUpdateInput>) {
  requireAdmin(admin);
  return tx(async (db) => {
    const item = (await db.query('SELECT * FROM agenda_items WHERE id=$1 AND project_id=$2 FOR UPDATE', [id, projectId])).rows[0];
    if (!item) throw notFound();
    if (input.move) {
      const open = (await db.query(`SELECT id FROM agenda_items WHERE project_id=$1 AND status='open' ORDER BY position, created_at`, [projectId])).rows.map((r) => r.id as string);
      const i = open.indexOf(id);
      const j = input.move === 'up' ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < open.length) [open[i], open[j]] = [open[j], open[i]];
      for (const [k, rid] of open.entries()) await db.query('UPDATE agenda_items SET position=$2 WHERE id=$1', [rid, k + 1]);
    }
    await db.query(
      `UPDATE agenda_items SET title=COALESCE($3,title), detail=CASE WHEN $4::boolean THEN $5 ELSE detail END, status=COALESCE($6,status), updated_at=now()
       WHERE id=$1 AND project_id=$2`,
      [id, projectId, input.title ?? null, input.detail !== undefined, input.detail ?? null, input.status ?? null]);
    // Taking a flag off the agenda puts the flag back in the "needs a decision" list.
    if (input.status === 'removed' && item.source_type === 'flag') {
      await db.query(`UPDATE flags SET decision=NULL, decided_by=NULL, decided_at=NULL WHERE id=$1 AND project_id=$2 AND decision='agenda'`, [item.source_key, projectId]);
    }
    await audit({ projectId, actorId: admin.id, action: 'agenda.updated', targetType: 'agenda_item', targetId: id, detail: { status: input.status ?? null, move: input.move ?? null } }, db);
    return { ok: true };
  });
}

// Client requests with the question as the client will read it, not the internal key.
export async function listClientRequests(projectId: string, db: Db = pool) {
  const rows = (await db.query(
    `SELECT c.id, c.question_key, c.offer_id, c.persona_id, c.note, c.status, c.flag_id, c.source_key, c.created_at, c.answered_at,
            qv.prompt, o.name AS offer_name, p.role_title AS persona_name
     FROM clarification_requests c
     LEFT JOIN questions q ON q.key=c.question_key
     LEFT JOIN LATERAL (SELECT prompt FROM question_versions v WHERE v.question_id=q.id ORDER BY v.version DESC LIMIT 1) qv ON true
     LEFT JOIN offers o ON o.id=c.offer_id
     LEFT JOIN personas p ON p.id=c.persona_id
     WHERE c.project_id=$1 AND c.status <> 'withdrawn' ORDER BY c.created_at DESC`, [projectId])).rows;
  return rows.map((r) => ({
    ...r,
    question: r.prompt ? fill(r.prompt, r.offer_name ? ({ name: r.offer_name } as never) : null, r.persona_name ? { role_title: r.persona_name } : null) : r.question_key,
  }));
}

export async function withdrawRequests(projectId: string, where: { flagId?: string; sourceKey?: string }, db: Db = pool) {
  if (where.flagId) await db.query(`UPDATE clarification_requests SET status='withdrawn' WHERE project_id=$1 AND flag_id=$2 AND status='open'`, [projectId, where.flagId]);
  if (where.sourceKey) await db.query(`UPDATE clarification_requests SET status='withdrawn' WHERE project_id=$1 AND source_key=$2 AND status='open'`, [projectId, where.sourceKey]);
}

// A one-glance count of what still needs the reviewer, used by Overview and Source approval.
export async function openItems(projectId: string, db: Db = pool) {
  const [flags, agenda, requests] = await Promise.all([
    db.query(`SELECT count(*)::int AS n FROM flags WHERE project_id=$1 AND decision IS NULL`, [projectId]),
    db.query(`SELECT count(*)::int AS n FROM agenda_items WHERE project_id=$1 AND status='open'`, [projectId]),
    db.query(`SELECT count(*)::int AS n FROM clarification_requests WHERE project_id=$1 AND status='open'`, [projectId]),
  ]);
  return { undecidedFlags: flags.rows[0].n as number, agendaOpen: agenda.rows[0].n as number, requestsOpen: requests.rows[0].n as number };
}

export async function agendaView(admin: CurrentUser, projectId: string) {
  requireAdmin(admin);
  return { items: await listAgenda(projectId) };
}

// Intake trim, Dec 2026: a few questions moved from the client intake to the kickoff call. When the client submits,
// they go on the call agenda so nothing the strategy needs is lost. An item the reviewer already removed or finished
// is never added back on a later submission.
export async function addCallQuestions(user: CurrentUser, projectId: string, offers: { id: string; name: string }[], db: Db = pool) {
  for (const q of CALL_QUESTIONS) {
    const scopes = q.perOffer ? offers.map((o) => ({ key: coverageKey(q.field!, o.id, null), title: `${q.title} (${o.name})` })) : [{ key: q.field ? coverageKey(q.field, null, null) : `call:${q.key}`, title: q.title }];
    for (const sc of scopes) {
      const sourceType: AgendaSource = q.field ? 'coverage' : 'manual';
      const seen = (await db.query('SELECT 1 FROM agenda_items WHERE project_id=$1 AND source_type=$2 AND source_key=$3', [projectId, sourceType, sc.key])).rowCount;
      if (seen) continue;
      await addAgendaItem(user, projectId, { sourceType, sourceKey: sc.key, title: sc.title, detail: 'Asked on the call instead of in the intake.', clientQuestion: q.question }, db);
    }
  }
}
