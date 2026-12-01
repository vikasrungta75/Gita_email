/**
 * Learning from sent replies: Claude reads the replies Gita Press actually sent (from Gita Mail, or typed by staff in
 * Gmail) next to the emails they answered, and the changes staff made to Gita Mail's drafts before sending, and
 * improves Master data → Skills & Knowledge so the next replies are better.
 *
 * For each tab it keeps one learned skill ("How Gita Press answers: <tab>") and a few learned knowledge entries.
 * Learned entries are written straight away as new versions (they can be switched off, edited or restored like any
 * entry). Changes to entries Gita Mail pre-filled or staff wrote are only proposed, and a person approves or rejects
 * each. With "apply automatically" off, learned changes are proposed too.
 *
 * Runs weekly (day and hour in Master data → Skills & Knowledge, India time) over the past week, or on demand over any
 * period. Personal details (email addresses, phone numbers, order and tracking numbers, PIN codes) are kept out of
 * what is learned, and figures for prices, bank details and postage stay in Master data.
 */
import { one, q } from '../db';
import { aiPaused, aiProvider, extractJson } from '../ai/llm';
import { GROUPS } from '../email/config';
import { invalidateKb, lineDiff } from './kb';

export interface LearnSettings { enabled: boolean; weekday: number; hour: number; autoApply: boolean; firstDays: number }
export const DEFAULT_LEARN: LearnSettings = { enabled: true, weekday: 0, hour: 22, autoApply: true, firstDays: 180 };
const LEARNER = 'Gita Mail (learning)';
const PER_GROUP = 25;

export async function learnSettings(orgId: number): Promise<LearnSettings & { lastWeeklyAt: string | null }> {
	const r = await one<any>('select * from kb_learning where org_id=$1', [orgId]);
	return {
		enabled: r?.enabled ?? DEFAULT_LEARN.enabled, weekday: r?.weekday ?? DEFAULT_LEARN.weekday, hour: r?.hour ?? DEFAULT_LEARN.hour,
		autoApply: r?.auto_apply ?? DEFAULT_LEARN.autoApply, firstDays: r?.first_days ?? DEFAULT_LEARN.firstDays, lastWeeklyAt: r?.last_weekly_at ?? null,
	};
}
export async function saveLearnSettings(orgId: number, b: Partial<LearnSettings>) {
	const cur = await learnSettings(orgId);
	const n = (v: unknown, lo: number, hi: number, d: number) => (Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);
	const next = { enabled: b.enabled ?? cur.enabled, weekday: n(b.weekday, 0, 6, cur.weekday), hour: n(b.hour, 0, 23, cur.hour), autoApply: b.autoApply ?? cur.autoApply, firstDays: n(b.firstDays, 7, 1095, cur.firstDays) };
	await q(`insert into kb_learning (org_id, enabled, weekday, hour, auto_apply, first_days) values ($1,$2,$3,$4,$5,$6)
	         on conflict (org_id) do update set enabled=$2, weekday=$3, hour=$4, auto_apply=$5, first_days=$6`, [orgId, next.enabled, next.weekday, next.hour, next.autoApply, next.firstDays]);
	return learnSettings(orgId);
}

// ── personal details stay out of what is learned ────────────────────────────
const PERSONAL = [/[\w.+-]+@[\w-]+\.[\w.]+/, /(\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/, /\bGPHO[_\s-]?\d+/i, /\b[A-Z]{2}\d{9}[A-Z]{2}\b/, /\b\d{6}\b/, /\b\d{9,18}\b/];
export function scrubLearned(text: string): string {
	return String(text || '').split('\n').filter((l) => !PERSONAL.some((re) => re.test(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 8000);
}

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9ऀ-ॿ]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'entry';
const clip = (s: string, n: number) => { const t = String(s || '').replace(/\n{3,}/g, '\n\n').trim(); return t.length > n ? `${t.slice(0, n)} …` : t; };

/** The replies Gita Press sent in a period, with the email each answered and Gita Mail's draft when there was one. */
async function sentPairs(orgId: number, from: Date, to: Date) {
	return q<any>(
		`select o.id, o.conversation_id, o.sent_at, coalesce(nullif(o.body_clean,''), o.body_text) as reply, c.primary_group, c.sub_tags, c.reader_language, c.subject,
		        (select coalesce(nullif(i.body_clean,''), i.body_text) from emails i where i.conversation_id=o.conversation_id and i.direction='inbound' and not i.is_duplicate and i.sent_at < o.sent_at order by i.sent_at desc limit 1) as question,
		        d.generated_body, d.edited, (d.sent_at is not null and abs(extract(epoch from (d.sent_at - o.sent_at))) < 900) as from_gitamail
		   from emails o join conversations c on c.id=o.conversation_id
		   left join reply_drafts d on d.conversation_id=o.conversation_id and d.status='sent'
		  where o.org_id=$1 and o.direction='outbound' and not o.is_duplicate and o.sent_at >= $2 and o.sent_at < $3 and c.primary_group is not null
		  order by o.sent_at desc limit 2000`, [orgId, from, to]);
}

const SCHEMA = {
	type: 'object',
	properties: {
		observations: { type: 'string', description: 'What the good replies do, and what was weak or missing in some replies (2–6 sentences, no names).' },
		skill: { type: 'object', properties: { applies_when: { type: 'string' }, body: { type: 'string', description: 'Markdown bullet points: how Gita Press should answer this kind of email, improved from the replies.' } }, required: ['applies_when', 'body'] },
		knowledge: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, category: { type: 'string', enum: ['policies', 'branches', 'payment', 'shipping', 'kalyan', 'links', 'other'] }, body: { type: 'string' } }, required: ['name', 'category', 'body'] }, description: 'At most 3 facts or policies the replies state consistently that are not already in the knowledge.' },
		proposals: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, body: { type: 'string' }, why: { type: 'string' } }, required: ['key', 'body', 'why'] }, description: 'At most 2 changes to the existing entries listed (by key), only when the replies show they are wrong or incomplete.' },
	},
	required: ['observations', 'skill', 'knowledge', 'proposals'],
};

const running = new Set<number>();
export const learningRunning = (orgId: number) => running.has(orgId);

/** One learning run over a period. Returns the run summary. */
export async function runLearning(orgId: number, opts: { trigger: 'weekly' | 'manual' | 'restart'; days?: number; by?: string }) {
	if (aiProvider() === 'heuristic') throw new Error('Learning needs Claude: add its key in Settings → AI');
	if (await aiPaused()) throw new Error('Claude is paused (quota). Try again later.');
	if (running.has(orgId)) throw new Error('Learning is already running');
	running.add(orgId);
	const set = await learnSettings(orgId);
	const to = new Date();
	const from = new Date(to.getTime() - (opts.days ?? 7) * 86400_000);
	const run = await one<any>(`insert into kb_learn_runs (org_id, trigger, period_from, period_to, started_by) values ($1,$2,$3,$4,$5) returning id`, [orgId, opts.trigger, from, to, opts.by || LEARNER]);
	const stat = { replies: 0, groups: 0, updated: 0, created: 0, proposed: 0, notes: [] as string[] };
	try {
		const pairs = (await sentPairs(orgId, from, to)).filter((p) => p.question && p.reply && p.reply.length > 20);
		stat.replies = pairs.length;
		const entries = await q<any>(`select id, key, kind, category, name, applies_when, groups, body, source, updated_by, live from kb_entries where org_id=$1`, [orgId]);
		for (const g of GROUPS) {
			// staff edits of Gita Mail's drafts first (the clearest lesson), then the latest replies
			const mine = pairs.filter((p) => p.primary_group === g.key).sort((a, b) => Number(!!b.edited) - Number(!!a.edited)).slice(0, PER_GROUP);
			if (mine.length < 2) continue;
			stat.groups++;
			const skillKey = `learned:${g.key}`;
			const current = entries.find((e) => e.key === skillKey);
			const related = entries.filter((e) => !e.live && e.key !== skillKey && (e.kind === 'knowledge' || !e.groups?.length || e.groups.includes(g.key)));
			const examples = mine.map((p, i) => [
				`### Example ${i + 1} (${p.reader_language === 'hi' ? 'Hindi' : 'English'}${p.sub_tags?.length ? `, ${p.sub_tags.join(', ')}` : ''})`,
				`Reader wrote:\n${clip(p.question, 1200)}`,
				p.from_gitamail && p.edited && p.generated_body ? `Gita Mail's draft:\n${clip(p.generated_body, 1200)}\nWhat staff actually sent (they edited it):\n${clip(p.reply, 1500)}` : `Gita Press replied${p.from_gitamail ? ' (from Gita Mail)' : ' (written by staff)'}:\n${clip(p.reply, 1500)}`,
			].join('\n')).join('\n\n');
			const system = `You help Gita Press, Gorakhpur (the not-for-profit publisher of Hindu religious books and Kalyan magazine) answer its email better. You read replies Gita Press actually sent for one kind of email, and write the instructions an AI should follow to answer such emails as well as the best of them — better where some were weak (missing information, unclear, too long, unanswered questions, wrong language).
Rules for what you write:
- General lessons only. No names of readers, no email addresses, phone numbers, order or tracking numbers, PIN codes or account numbers.
- No prices, discounts, postage amounts or bank details: those come from Gita Press records and change. Refer to them ("give the price from the book list").
- Never contradict these fixed rules: the reply is entirely in Hindi for a Hindi email, otherwise English; free-book requests get the exact free-books sentence; no quotations; availability only as "Available" / "Currently unavailable", never stock counts.
- Where staff edited Gita Mail's draft before sending, learn from what they changed: that is what Gita Press wants.
- Keep what is already right in the current instructions; improve them, do not just repeat them.`;
			const prompt = [
				`Kind of email: ${g.label}${g.subTags.length ? ` (sub-tags: ${g.subTags.join(', ')})` : ''}`,
				current ? `Current learned instructions for this kind (improve them):\n${current.body}` : 'There are no learned instructions for this kind yet.',
				`Existing skills and knowledge (key: name — text). Propose a change to one only if the replies clearly show it is wrong or incomplete:\n${related.map((e) => `- ${e.key || `id${e.id}`}: ${e.name} — ${clip(e.body || '', 500).replace(/\n/g, ' ')}`).join('\n')}`,
				`${mine.length} replies sent between ${from.toISOString().slice(0, 10)} and ${to.toISOString().slice(0, 10)}:\n\n${examples}`,
			].join('\n\n');
			let out: any;
			try { out = await extractJson(orgId, system, prompt, SCHEMA, 'record_lessons', { kind: 'draft', maxTokens: 4000, kb: false }); }
			catch (e: any) { stat.notes.push(`${g.label}: ${String(e.message).slice(0, 120)}`); continue; }
			if (!out?.skill?.body) continue;
			const note = `Learned from ${mine.length} sent replies (${from.toISOString().slice(0, 10)} – ${to.toISOString().slice(0, 10)})`;
			// the learned skill for this tab
			const body = scrubLearned(out.skill.body);
			if (body) {
				const r = await applyLearned(orgId, run.id, set.autoApply, current, { key: skillKey, kind: 'skill', name: `How Gita Press answers: ${g.label}`, applies_when: String(out.skill.applies_when || g.label).slice(0, 300), groups: [g.key], purposes: ['compose'], body }, note, out.observations);
				if (r) stat[r]++;
			}
			// up to three learned facts
			for (const k of (out.knowledge || []).slice(0, 3)) {
				const kb = scrubLearned(k.body);
				if (!kb || !k.name) continue;
				const key = `learned-k:${slug(k.name)}`;
				const ex = entries.find((e) => e.key === key);
				const r = await applyLearned(orgId, run.id, set.autoApply, ex, { key, kind: 'knowledge', category: k.category || 'other', name: String(k.name).slice(0, 120), groups: [g.key], purposes: ['compose'], body: kb }, note, null);
				if (r) stat[r]++;
			}
			// changes to entries people own: proposals only
			for (const p of (out.proposals || []).slice(0, 2)) {
				const target = entries.find((e) => (e.key || `id${e.id}`) === p.key && !e.live);
				const pb = scrubLearned(p.body);
				if (!target || !pb || pb.trim() === String(target.body || '').trim()) continue;
				await q(`insert into kb_proposals (org_id, run_id, entry_id, kind, name, category, applies_when, groups, purposes, body, why) select $1,$2,id,kind,name,category,applies_when,groups,purposes,$4,$5 from kb_entries where id=$3`,
					[orgId, run.id, target.id, pb, String(p.why || '').slice(0, 500)]);
				stat.proposed++;
			}
		}
		const summary = `${stat.replies} sent replies read; ${stat.groups} tab(s) learned from; ${stat.updated} entr${stat.updated === 1 ? 'y' : 'ies'} improved, ${stat.created} added, ${stat.proposed} change(s) waiting for approval${stat.notes.length ? `. Problems: ${stat.notes.join('; ')}` : ''}`;
		await q(`update kb_learn_runs set finished_at=now(), status='done', replies=$2, created=$3, updated=$4, proposed=$5, summary=$6 where id=$1`, [run.id, stat.replies, stat.created, stat.updated, stat.proposed, summary]);
		if (opts.trigger === 'weekly') await q(`insert into kb_learning (org_id, last_weekly_at) values ($1, now()) on conflict (org_id) do update set last_weekly_at=now()`, [orgId]);
		invalidateKb(orgId);
		return { id: run.id, ...stat, summary };
	} catch (e: any) {
		await q(`update kb_learn_runs set finished_at=now(), status='failed', summary=$2 where id=$1`, [run.id, String(e.message).slice(0, 500)]);
		throw e;
	} finally {
		running.delete(orgId);
	}
}

/** Write a learned entry (auto-apply, and only if no person has changed it since) or propose it. */
async function applyLearned(orgId: number, runId: number, auto: boolean, ex: any, e: any, note: string, why: string | null): Promise<'updated' | 'created' | 'proposed' | null> {
	if (ex && String(ex.body || '').trim() === e.body.trim()) return null;
	const owned = ex && (ex.source !== 'learned' || (ex.updated_by && ex.updated_by !== LEARNER));
	if (!auto || owned) {
		await q(`insert into kb_proposals (org_id, run_id, entry_id, kind, name, category, applies_when, groups, purposes, body, why, new_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
			[orgId, runId, ex?.id || null, e.kind, e.name, e.category || null, e.applies_when || null, e.groups, e.purposes, e.body, (why || note).slice(0, 500), ex ? null : e.key]);
		return 'proposed';
	}
	if (ex) {
		await q(`update kb_entries set body=$2, applies_when=coalesce($3, applies_when), updated_at=now(), updated_by=$4 where id=$1`, [ex.id, e.body, e.applies_when || null, LEARNER]);
		await snapshotEntry(ex.id, note);
		return 'updated';
	}
	const r = await one<any>(`insert into kb_entries (org_id, key, kind, category, name, applies_when, groups, purposes, body, source, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'learned',$10)
	         on conflict do nothing returning id`, [orgId, e.key, e.kind, e.category || null, e.name, e.applies_when || null, e.groups, e.purposes, e.body, LEARNER]);
	if (r) await snapshotEntry(r.id, note);
	return 'created';
}

async function snapshotEntry(id: number, note: string) {
	await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note)
	         select id, coalesce((select max(version) from kb_versions where entry_id=$1),0)+1, name, applies_when, groups, purposes, body, active, $2, $3 from kb_entries where id=$1`, [id, LEARNER, note.slice(0, 200)]);
}

export async function listProposals(orgId: number) {
	const rows = await q<any>(`select p.*, e.body as current_body, e.name as current_name from kb_proposals p left join kb_entries e on e.id=p.entry_id where p.org_id=$1 and p.status='pending' order by p.created_at desc limit 100`, [orgId]);
	return rows.map((r) => ({ ...r, diff: lineDiff(r.current_body || '', r.body) }));
}

export async function decideProposal(orgId: number, id: number, approve: boolean, by: string) {
	const p = await one<any>(`select * from kb_proposals where id=$1 and org_id=$2 and status='pending'`, [id, orgId]);
	if (!p) throw new Error('This proposal was already decided or does not exist');
	if (approve) {
		if (p.entry_id) {
			await q('update kb_entries set body=$2, updated_at=now(), updated_by=$3 where id=$1', [p.entry_id, p.body, by]);
			await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note)
			         select id, coalesce((select max(version) from kb_versions where entry_id=$1),0)+1, name, applies_when, groups, purposes, body, active, $2, $3 from kb_entries where id=$1`, [p.entry_id, by, `Approved from learning: ${String(p.why || '').slice(0, 150)}`]);
		} else {
			const r = await one<any>(`insert into kb_entries (org_id, key, kind, category, name, applies_when, groups, purposes, body, source, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'learned',$10) on conflict do nothing returning id`,
				[orgId, p.new_key, p.kind, p.category, p.name, p.applies_when, p.groups, p.purposes, p.body, by]);
			if (r) await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note) select id, 1, name, applies_when, groups, purposes, body, true, $2, 'Approved from learning' from kb_entries where id=$1`, [r.id, by]);
		}
	}
	await q(`update kb_proposals set status=$2, decided_by=$3, decided_at=now() where id=$1`, [id, approve ? 'approved' : 'rejected', by]);
	invalidateKb(orgId);
}

export async function learnRuns(orgId: number) {
	return q<any>('select id, trigger, period_from, period_to, started_at, finished_at, status, replies, created, updated, proposed, summary, started_by from kb_learn_runs where org_id=$1 order by started_at desc limit 20', [orgId]);
}

/** Called by the worker: the weekly run, at the chosen day and hour (India time); the first run looks further back. */
export async function maybeWeeklyLearning(orgId: number) {
	if (aiProvider() === 'heuristic' || running.has(orgId)) return;
	const s = await learnSettings(orgId);
	if (!s.enabled) return;
	const ist = new Date(Date.now() + 5.5 * 3600_000);
	if (ist.getUTCDay() !== s.weekday || ist.getUTCHours() < s.hour) return;
	if (s.lastWeeklyAt && Date.now() - new Date(s.lastWeeklyAt).getTime() < 6 * 86400_000) return;
	const ever = await one<any>(`select 1 as x from kb_learn_runs where org_id=$1 and status='done' limit 1`, [orgId]);
	// counted as this week's run even if it fails, so a failure is not retried every minute
	await q(`insert into kb_learning (org_id, last_weekly_at) values ($1, now()) on conflict (org_id) do update set last_weekly_at=now()`, [orgId]);
	await runLearning(orgId, { trigger: 'weekly', days: ever ? 7 : s.firstDays }).catch((e) => console.error('[learn]', e.message));
}
