/** Settings → Skills & Knowledge: list, create, edit, switch on/off, versions and restore, Enhance with Claude. */
import { HttpError, type Router } from '../http';
import { requireRole } from '../auth';
import { audit } from '../audit';
import { one } from '../db';
import { aiPaused, aiProvider, askLLM } from '../ai/llm';
import { createKb, deleteKb, invalidateKb, lineDiff, listKb, restoreVersion, updateKb, versions, KNOWLEDGE_CATEGORIES } from '../kb/kb';
import { GROUPS } from '../email/config';

export function registerKb(r: Router) {
	r.get('/api/kb', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		return { entries: await listKb(ctx.user!.orgId), categories: KNOWLEDGE_CATEGORIES, groups: GROUPS.map((g) => ({ key: g.key, label: g.label })) };
	});
	r.post('/api/kb', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const id = await createKb(ctx.user!.orgId, ctx.user!.email, ctx.body || {});
		await audit(ctx, 'kb.created', 'kb_entry', id, { name: ctx.body?.name, kind: ctx.body?.kind });
		return { id };
	});
	r.put('/api/kb/:id', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const res = await updateKb(ctx.user!.orgId, ctx.user!.email, Number(ctx.params.id), ctx.body || {});
		await audit(ctx, 'kb.updated', 'kb_entry', Number(ctx.params.id), { active: ctx.body?.active, edited: ctx.body?.body !== undefined, note: ctx.body?.note });
		return res;
	});
	r.del('/api/kb/:id', async (ctx) => {
		requireRole(ctx.user, 'manager');
		await deleteKb(ctx.user!.orgId, Number(ctx.params.id));
		await audit(ctx, 'kb.deleted', 'kb_entry', Number(ctx.params.id));
		return { success: true };
	});
	r.get('/api/kb/:id/versions', async (ctx) => { requireRole(ctx.user, 'analyst'); return versions(ctx.user!.orgId, Number(ctx.params.id)); });
	r.post('/api/kb/:id/restore', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const res = await restoreVersion(ctx.user!.orgId, ctx.user!.email, Number(ctx.params.id), Number(ctx.body?.version));
		await audit(ctx, 'kb.restored', 'kb_entry', Number(ctx.params.id), { version: ctx.body?.version });
		return res;
	});
	/** Claude proposes an improved text; nothing changes until a person approves it (PUT with the proposed text). */
	r.post('/api/kb/:id/enhance', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const e = await one<any>('select * from kb_entries where id=$1 and org_id=$2', [Number(ctx.params.id), ctx.user!.orgId]);
		if (!e) throw new HttpError(404, 'Entry not found');
		if (e.live) throw new HttpError(400, 'This entry is linked to Master data or Settings; change it there');
		if (aiProvider() === 'heuristic') throw new HttpError(400, 'Enhance needs Claude: add its key in Settings → AI');
		if (await aiPaused()) throw new HttpError(503, 'Claude is paused (quota). Try again later.');
		const wish = String(ctx.body?.request || '').trim().slice(0, 1000);
		const before = String(e.body || '');
		const system = `You improve the ${e.kind === 'skill' ? 'instructions (a skill)' : 'reference knowledge'} that Gita Press, Gorakhpur gives to an AI that sorts and answers its email. Make the text clearer, more complete and easier for the AI to follow, in the same language and format (markdown bullet points). Keep every fact, figure, exact wording in quotation marks, and rule. Do not invent policies, prices, addresses or promises. Return only the improved text, with no preamble.`;
		const prompt = `${e.kind === 'skill' ? 'Skill' : 'Knowledge'}: ${e.name}${e.applies_when ? `\nApplies when: ${e.applies_when}` : ''}\n${wish ? `\nWhat staff want changed: ${wish}\n` : ''}\nCurrent text:\n${before}`;
		const after = ((await askLLM(ctx.user!.orgId, system, prompt, { kind: 'draft', maxTokens: 3000, purpose: 'kb_enhance', kb: false })) || '').trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
		if (!after) throw new HttpError(502, 'Claude did not return a proposal. Try again.');
		// figures and quoted wording must survive
		const keep = [...new Set([...(before.match(/\d[\d,.%]*\d|\d/g) || []).filter((n) => n.length > 1), ...(before.match(/"[^"\n]{8,}"/g) || [])])];
		const lost = keep.filter((k) => !after.includes(k));
		await audit(ctx, 'kb.enhance_proposed', 'kb_entry', e.id, { request: wish || undefined });
		invalidateKb(ctx.user!.orgId);
		return { before, after, diff: lineDiff(before, after), warnings: lost.length ? [`Claude's text no longer has: ${lost.slice(0, 5).join(', ')}. Check before approving.`] : [] };
	});
}
