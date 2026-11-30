/**
 * The price table in a reply: Book | Quantity | Unit price (₹) | Total (₹), then the grand total (for bulk orders
 * the discount and postage from Master data, ending with the amount to pay).
 *
 * Every price comes from Gita Press records (the book list, or the price list, or the Gorakhpur stock batch), never
 * from Claude. Availability is "Available" or "Currently unavailable" from the Gorakhpur main and retail stock; no
 * counts are shown. When the reader's city has a branch that has the book, the reply says it is also available there.
 *
 * The books come from, in order: the table as staff edited it, books typed as an answer, the books Claude read in
 * the email (matched to the catalogue by title or code), and codes with quantities in the text.
 */
import { one, q } from '../db';
import { normCode } from '../master/books';
import { getMaster, quoteTotals, round2 } from '../master/values';
import { currentStock, matchBooks } from '../stock/stock';
import { BY_KEY, HQ_KEY, isAbroad, nearestBranch, type Place } from '../directory';

export const PRICE_TOKEN = '{{PRICE_TABLE}}';

export interface PriceItem { code: string; qty: number; qty_stated: boolean; asked?: string }
export interface PriceLine extends PriceItem {
	title: string; hindi: string | null; size: string | null;
	unit: number | null; total: number | null; priceFrom: string;
	available: boolean | null; branch: string | null; branchHi: string | null; links: string[];
}
export interface PriceTable {
	lines: PriceLine[];
	kind: 'retail' | 'bulk' | 'international';
	bookValue: number; discount: { pct: number; amount: number; label: string } | null; postage: number | null; total: number | null;
	missing: string[]; unmatched: string[]; defaultQty: string[]; stockAsOf: string | null; edited: boolean;
}

const clampQty = (n: unknown) => Math.max(1, Math.min(100000, Math.round(Number(n) || 1)));

/** Book titles as the reader wrote them → catalogue codes (the same matcher as the stock lookup). */
export async function matchTitles(orgId: number, books: { title: string; code: string; qty: number; qty_stated: boolean }[]): Promise<{ items: PriceItem[]; unmatched: string[] }> {
	const cur = await currentStock(orgId);
	const items: PriceItem[] = [];
	const unmatched: string[] = [];
	for (const b of books) {
		let code = b.code ? normCode(b.code) : '';
		if (code && !cur.books.has(code) && !(await one<any>('select 1 as x from book_titles where org_id=$1 and code=$2', [orgId, code]))) code = '';
		if (!code && b.title) {
			const m = matchBooks(cur, b.title, 3);
			if (m[0]?.certain) code = m[0].code;
		}
		if (!code) { if (b.title) unmatched.push(b.title); continue; }
		const prev = items.find((i) => i.code === code);
		if (prev) { prev.qty += b.qty; continue; }
		items.push({ code, qty: clampQty(b.qty), qty_stated: !!b.qty_stated, asked: b.title || undefined });
	}
	return { items, unmatched };
}

/** Search the catalogue for the price table: by code, English or Hindi title. */
export async function searchBooks(orgId: number, text: string, limit = 12) {
	const t = text.trim();
	if (!t) return [];
	const rows = await q<any>(
		`select code, name, hindi_title, size_en, coalesce(suchi_price, mrp)::float as price from book_titles
		  where org_id=$1 and (code ilike $2 or name ilike $3 or hindi_title ilike $3 or suchi_title ilike $3)
		  order by (code = $4) desc, (code ilike $2) desc, length(name) limit $5`, [orgId, `${t}%`, `%${t}%`, normCode(t), limit]);
	if (rows.length >= limit) return rows;
	const cur = await currentStock(orgId);
	const more = matchBooks(cur, t, limit).map((m) => m.code).filter((c) => !rows.some((r) => r.code === c));
	if (more.length) rows.push(...await q<any>(`select code, name, hindi_title, size_en, coalesce(suchi_price, mrp)::float as price from book_titles where org_id=$1 and code = any($2::text[])`, [orgId, more]));
	return rows.slice(0, limit);
}

/** Prices, availability and totals for a list of books. Set codes (e.g. CB003) are listed book by book. */
export async function priceTable(orgId: number, input: PriceItem[], opts: { kind: PriceTable['kind']; place?: Place; edited?: boolean; unmatched?: string[] }): Promise<PriceTable> {
	const clean = input.map((i) => ({ ...i, code: normCode(i.code), qty: clampQty(i.qty) })).filter((i) => i.code).slice(0, 200);
	const sets = new Map((await q<any>('select set_code, codes from book_sets where org_id=$1', [orgId])).map((s) => [s.set_code, s.codes as string[]]));
	const priced = new Set((await q<any>('select code from book_titles where org_id=$1 and code = any($2::text[]) and coalesce(suchi_price, mrp) is not null', [orgId, clean.map((i) => i.code)])).map((r) => r.code));
	const items: PriceItem[] = [];
	for (const i of clean) {
		const set = sets.get(i.code);
		if (set && !priced.has(i.code)) set.forEach((c) => items.push({ ...i, code: c }));
		else items.push(i);
	}
	const codes = [...new Set(items.map((i) => i.code))];
	const meta = new Map((await q<any>(
		`select code, name, hindi_title, suchi_title, size_en, suchi_price::float as suchi_price, mrp::float as mrp, gitapress_url, amazon_url from book_titles where org_id=$1 and code = any($2::text[])`,
		[orgId, codes])).map((m) => [m.code, m]));
	const cur = await currentStock(orgId);
	// a branch in the reader's own city, when the books are not going abroad
	const near = opts.place && opts.kind !== 'international' && !isAbroad(opts.place) ? nearestBranch(opts.place) : null;
	const branchKey = near && near.key !== HQ_KEY && /^the reader is in /.test(near.why) && !BY_KEY.get(near.key)?.no_stock && cur.asOf[near.key] ? near.key : null;
	const lines: PriceLine[] = items.map((i) => {
		const m = meta.get(i.code);
		const s = cur.books.get(i.code);
		const hq = s?.locs.get(HQ_KEY);
		const unit = m?.suchi_price ?? m?.mrp ?? hq?.price ?? null;
		const atBranch = branchKey ? (s?.locs.get(branchKey)?.qty || 0) > 0 : false;
		return {
			...i, title: m?.name || s?.name || m?.suchi_title || `Code ${i.code}`, hindi: m?.hindi_title || (m?.suchi_title && /[ऀ-ॿ]/.test(m.suchi_title) ? m.suchi_title : null),
			size: m?.size_en || null, unit, total: unit === null ? null : round2(unit * i.qty), priceFrom: m?.suchi_price ? 'book list' : m?.mrp ? 'price list' : unit !== null ? 'Gorakhpur batch' : '',
			available: cur.asOf[HQ_KEY] ? (hq?.qty || 0) > 0 : null,
			branch: atBranch ? BY_KEY.get(branchKey!)!.city : null, branchHi: atBranch ? BY_KEY.get(branchKey!)!.city_hi : null,
			links: [m?.gitapress_url, m?.amazon_url].filter(Boolean),
		};
	});
	const missing = lines.filter((l) => l.unit === null).map((l) => l.code);
	const bookValue = round2(lines.reduce((a, l) => a + (l.total || 0), 0));
	const t = quoteTotals(await getMaster(orgId, 'discount'), await getMaster(orgId, 'freight'), bookValue, { discount: opts.kind === 'bulk', international: opts.kind === 'international' });
	return {
		lines, kind: opts.kind, bookValue,
		discount: opts.kind === 'bulk' ? { pct: t.discount.pct, amount: t.discount.amount, label: t.discount.label } : null,
		postage: t.postage, total: missing.length ? null : opts.kind === 'international' ? bookValue : t.total,
		missing, unmatched: opts.unmatched || [], defaultQty: lines.filter((l) => !l.qty_stated).map((l) => l.code), stockAsOf: cur.asOf[HQ_KEY] || null, edited: !!opts.edited,
	};
}

// ── rendering ──────────────────────────────────────────────────────────────
const money = (n: number | null) => (n === null ? '' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The rows of the table, in the reader's language. */
export function tableRows(t: PriceTable, hindi: boolean) {
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const head = [L('Book', 'पुस्तक'), L('Quantity', 'संख्या'), L('Unit price (₹)', 'मूल्य प्रति (₹)'), L('Total (₹)', 'कुल (₹)')];
	const body = t.lines.map((l) => [`${hindi && l.hindi ? l.hindi : l.title} (${L('code', 'कोड')} ${l.code})`, String(l.qty), l.unit === null ? L('to confirm', 'पुष्टि होनी है') : money(l.unit), l.total === null ? '' : money(l.total)]);
	const foot: string[][] = [];
	const extra = (t.discount && t.discount.amount) || (t.postage !== null && t.kind !== 'international');
	if (extra) foot.push([L('Books total', 'पुस्तकों का मूल्य'), '', '', money(t.bookValue)]);
	if (t.discount && t.discount.amount) foot.push([`${L('Discount', 'छूट')} (${t.discount.label})`, '', '', `− ${money(t.discount.amount)}`]);
	if (t.postage !== null && t.kind !== 'international') foot.push([L('Postage', 'डाक खर्च'), '', '', t.postage === 0 ? L('Free', 'निःशुल्क') : money(t.postage)]);
	foot.push([t.kind === 'bulk' || extra ? L('Grand total (amount to pay)', 'कुल देय राशि') : L('Grand total', 'कुल योग'), '', '', t.total === null ? L('to confirm', 'पुष्टि होनी है') : money(t.total)]);
	return { head, body, foot };
}

/** Plain-text table for the text part of the email. */
export function tableText(t: PriceTable, hindi: boolean): string {
	const { head, body, foot } = tableRows(t, hindi);
	const all = [head, ...body, ...foot];
	const w = head.map((_h, i) => Math.min(48, Math.max(...all.map((r) => r[i].length))));
	const line = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ').trimEnd();
	const rule = w.map((n) => '-'.repeat(n)).join('  ');
	return [line(head), rule, ...body.map(line), rule, ...foot.map(line)].join('\n');
}

/** HTML table for the email itself. */
export function tableHtml(t: PriceTable, hindi: boolean): string {
	const { head, body, foot } = tableRows(t, hindi);
	const td = 'padding:6px 10px;border:1px solid #d6d3d1';
	const num = `${td};text-align:right;white-space:nowrap`;
	const cell = (c: string, i: number, tag = 'td', extra = '') => `<${tag} style="${i === 0 ? td : num}${extra}">${esc(c)}</${tag}>`;
	return `<table style="border-collapse:collapse;margin:8px 0;font-size:14px">`
		+ `<thead><tr style="background:#fef3c7">${head.map((h, i) => cell(h, i, 'th', ';font-weight:600')).join('')}</tr></thead>`
		+ `<tbody>${body.map((r) => `<tr>${r.map((c, i) => cell(c, i)).join('')}</tr>`).join('')}</tbody>`
		+ `<tfoot>${foot.map((r, k) => `<tr>${`<td colspan="3" style="${td}${k === foot.length - 1 ? ';font-weight:700' : ''}">${esc(r[0])}</td>`}${cell(r[3], 3, 'td', k === foot.length - 1 ? ';font-weight:700' : '')}</tr>`).join('')}</tfoot></table>`;
}

/** The kind of table for a tab. */
export const kindFor = (group: string): PriceTable['kind'] => (group === 'bulk_order' ? 'bulk' : group === 'international' ? 'international' : 'retail');

/** The price table for a conversation as it stands (edited items, or what the reader asked for). */
export async function conversationTable(conversationId: number): Promise<{ table: PriceTable; hindi: boolean } | null> {
	const c = await one<any>('select org_id, primary_group, price_items, price_unmatched, price_items_edited, reader_language, ai_extract, answers from conversations where id=$1', [conversationId]);
	if (!c || !Array.isArray(c.price_items)) return null;
	const place: Place = { city: c.answers?.location || c.ai_extract?.customer?.city || null, pin: c.ai_extract?.customer?.pin || null, country: c.ai_extract?.customer?.country || null };
	const table = await priceTable(c.org_id, c.price_items, { kind: kindFor(c.primary_group), place, edited: c.price_items_edited, unmatched: Array.isArray(c.price_unmatched) ? c.price_unmatched : [] });
	return { table, hindi: c.reader_language === 'hi' };
}
