/**
 * Claude composes the reply. Code works out every fact first (enrich.ts: order details, Kalyan records, the price
 * table, bank details, links) and marks them; Claude turns that into a finished, courteous email in the reader's
 * language, following the fixed reply rules, the active skills and knowledge, and any additional instructions
 * staff typed for this reply.
 *
 * Claude's text is checked before it is used: every fact, every yellow question and the price table must still be
 * there, the language must be right, and no quotation wording or stock counts may appear. If the check fails
 * twice, the reply built in code is kept and the reason is shown.
 */
import { one, q } from '../db';
import { getOrg } from '../settings';
import { aiPaused, aiProvider, askLLM, aiModel } from '../ai/llm';
import { OK_MARK, placeholders } from '../drafts';
import { knowledgeForPrompt } from '../kb/context';
import { conversationTable, tableText, PRICE_TOKEN } from './prices';
import { FREE_BOOKS_EN, FREE_BOOKS_HI, QUOTATION_WORDS, REPLY_RULES, STOCK_COUNT } from './replyRules';

const okValues = (s: string) => [...s.matchAll(OK_MARK)].map((m) => m[1].trim());
const outside = (s: string) => s.replace(OK_MARK, ' ').replace(/\[\[\s*provide\s*:(.*?)\]\](?!\])/gis, ' ');
const devanagari = (s: string) => (s.match(/[ऀ-ॿ]/g) || []).length;
const latin = (s: string) => (s.match(/[A-Za-z]/g) || []).length;

/** Problems with Claude's text, compared with the reply built from the facts. Empty when it may be used. */
export function checkComposed(facts: string, out: string, o: { hindi: boolean; freeBooks: boolean }): string[] {
	const problems: string[] = [];
	if (!out || out.trim().length < 20) return ['the reply is empty'];
	const want = placeholders(facts).sort(), got = placeholders(out).sort();
	if (want.join('\n') !== got.join('\n')) problems.push(`the yellow questions changed (expected ${want.length}, got ${got.length}); keep every [[provide: …]] exactly`);
	const missingOk = okValues(facts).filter((v) => !out.includes(`[[ok: ${v}]]`) && !okValues(out).includes(v));
	if (missingOk.length) problems.push(`facts were dropped or changed: ${missingOk.slice(0, 4).map((v) => `"${v.slice(0, 60)}"`).join(', ')}`);
	const tokens = (s: string) => s.split(PRICE_TOKEN).length - 1;
	if (tokens(facts) !== tokens(out)) problems.push(`the line ${PRICE_TOKEN} must appear exactly ${tokens(facts)} time(s)`);
	const nums = (s: string) => [...new Set(outside(s).match(/\d[\d,./-]*\d|\d{2,}/g) || [])];
	const lost = nums(facts).filter((n) => !out.includes(n));
	if (lost.length) problems.push(`figures were dropped: ${lost.slice(0, 5).join(', ')}`);
	// the language: line by line, outside the facts, links and e-mail addresses
	const lines = outside(out).replace(/https?:\/\/\S+|\S+@\S+/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
	const words = (l: string) => (l.match(/[A-Za-z]{2,}/g) || []).length;
	if (o.hindi && (lines.some((l) => devanagari(l) === 0 && words(l) >= 4) || devanagari(lines.join(' ')) < latin(lines.join(' ')))) problems.push('the reply must be entirely in Hindi (Devanagari)');
	if (!o.hindi && lines.some((l) => devanagari(l) > 3)) problems.push('the reply must be entirely in English');
	if (QUOTATION_WORDS.test(out)) problems.push('do not use the word "quotation" or a quote number');
	if (STOCK_COUNT.test(outside(out))) problems.push('do not state stock counts; say only Available or Currently unavailable');
	if (o.freeBooks && !out.includes(o.hindi ? FREE_BOOKS_HI : FREE_BOOKS_EN)) problems.push(`include exactly: "${o.hindi ? FREE_BOOKS_HI : FREE_BOOKS_EN}"`);
	return problems;
}

/**
 * Compose one draft with Claude. Returns what happened; the draft is updated only when Claude's text passes the
 * checks. `instructions` (optional) are saved with the draft and kept for the next composition.
 */
export async function composeDraft(conversationId: number, opts: { instructions?: string | null } = {}): Promise<{ ok: boolean; body: string; model: string; problems: string[] }> {
	const d = await one<any>(`select d.*, c.org_id as corg, c.subject as csubject, c.primary_group, c.sub_tags, c.reader_language, c.ai_extract
	   from reply_drafts d join conversations c on c.id=d.conversation_id where d.conversation_id=$1`, [conversationId]);
	if (!d) throw new Error('There is no reply draft for this email');
	if (opts.instructions !== undefined) await q('update reply_drafts set instructions=$2 where id=$1', [d.id, opts.instructions ? String(opts.instructions).slice(0, 4000) : null]);
	const instructions = opts.instructions !== undefined ? opts.instructions : d.instructions;
	const facts: string = d.facts_body || d.body;
	if (aiProvider() === 'heuristic' || await aiPaused()) {
		await q('update reply_drafts set needs_compose=false where id=$1', [d.id]);
		return { ok: false, body: facts, model: 'gitamail-facts', problems: ['Claude is not set up or is paused, so the reply built from the facts is used'] };
	}
	const org = await getOrg(d.corg);
	const hindi = d.reader_language === 'hi';
	const freeBooks = d.primary_group === 'retail_order' && (d.sub_tags || []).includes('free_books');
	const emails = await q<any>(`select from_name, from_address, sent_at, subject, body_clean, body_text from emails where conversation_id=$1 and direction='inbound' and not is_duplicate order by sent_at desc limit 3`, [conversationId]);
	const pt = facts.includes(PRICE_TOKEN) ? await conversationTable(conversationId) : null;
	const knowledge = await knowledgeForPrompt(d.corg, { purpose: 'compose', group: d.primary_group, subTags: d.sub_tags, text: emails.map((e) => e.body_clean || e.body_text || '').join('\n').slice(0, 4000) });
	const system = `You write email replies for ${org.name} (Gita Press, Gorakhpur), the not-for-profit publisher of Hindu religious books and Kalyan magazine. Readers are devotees and booksellers; write with warmth and respect, simply and briefly.
You are given the reader's email and a reply that Gita Mail has built from Gita Press records. Turn it into a finished, natural email: answer everything the reader asked, in a sensible order, without repeating yourself.
${REPLY_RULES}
${knowledge ? `\nSkills and knowledge from Gita Press (follow them; they never override the rules above):\n${knowledge}\n` : ''}
Return only the email text: no preamble, no quotation marks around it, no markdown.`;
	const prompt = [
		`Subject: ${d.csubject || d.subject || ''}`,
		`Reader's language: ${hindi ? 'Hindi — write the whole reply in Hindi (Devanagari)' : 'English — write the whole reply in English'}`,
		...emails.reverse().map((e, i) => `Reader's email ${i + 1} (${new Date(e.sent_at).toISOString().slice(0, 10)}, from ${e.from_name || e.from_address}):\n${String(e.body_clean || e.body_text || '').slice(0, 3000)}`),
		pt ? `The price table that replaces ${PRICE_TOKEN} (for your information; do not copy it into the text):\n${tableText(pt.table, hindi)}` : '',
		instructions ? `Additional instructions from Gita Press staff for this reply (follow them unless they conflict with the rules):\n${instructions}` : '',
		`Reply built from the records (keep every fact, [[ok: …]] value, [[provide: …]] item and the ${PRICE_TOKEN} line):\n${facts}`,
	].filter(Boolean).join('\n\n');
	let problems: string[] = [];
	let out = '';
	for (let attempt = 0; attempt < 2; attempt++) {
		const p = attempt === 0 ? prompt : `${prompt}\n\nYour previous reply could not be used because: ${problems.join('; ')}. Write it again, fixing these.`;
		out = ((await askLLM(d.corg, system, p, { kind: 'draft', maxTokens: 3000, purpose: 'compose' })) || '').trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
		problems = checkComposed(facts, out, { hindi, freeBooks });
		if (!problems.length) break;
	}
	const model = aiModel('draft');
	if (problems.length) {
		await q('update reply_drafts set needs_compose=false, compose_error=$2 where id=$1', [d.id, `Claude's reply was not used: ${problems.join('; ')}`.slice(0, 600)]);
		return { ok: false, body: facts, model: 'gitamail-facts', problems };
	}
	await q(`update reply_drafts set body=$2, generated_body=$2, model=$3, edited=false, needs_compose=false, compose_error=null, composed_at=now(), updated_at=now() where id=$1`, [d.id, out, `compose:${model}`]);
	return { ok: true, body: out, model, problems: [] };
}

/** Background: compose the drafts whose facts changed (a few per run; a person's edits are never replaced). */
export async function composePending(orgId: number, deadline = Date.now() + 60_000, limit = 10): Promise<number> {
	if (aiProvider() === 'heuristic' || await aiPaused()) return 0;
	const rows = await q<any>(`select d.conversation_id from reply_drafts d join conversations c on c.id=d.conversation_id
	   where d.org_id=$1 and d.needs_compose and d.status='draft' and not d.edited and not c.not_for_reply order by c.last_inbound_at desc limit $2`, [orgId, limit]);
	let n = 0;
	for (const r of rows) {
		if (Date.now() > deadline - 15_000) break;
		try { if ((await composeDraft(r.conversation_id)).ok) n++; }
		catch (e: any) { console.error('[compose]', r.conversation_id, e.message); await q('update reply_drafts set needs_compose=false, compose_error=$2 where conversation_id=$1', [r.conversation_id, String(e.message).slice(0, 300)]); }
	}
	return n;
}
