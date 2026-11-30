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
import { effectivePrices } from '../master/effectivePrice';
import { ensureSkillData } from '../master/skillData';
import { airParcelPostage, countryInText, tariffFor } from './postage';
import { BY_KEY, HQ_KEY, isAbroad, nearestBranch, type Place } from '../directory';

export const PRICE_TOKEN = '{{PRICE_TABLE}}';

export interface PriceItem { code: string; qty: number; qty_stated: boolean; asked?: string }
/** A book in a set line: the set is priced and offered as one line, with its books named. */
export interface SetPart { code: string; title: string; hindi: string | null; copies: number }
export interface PriceLine extends PriceItem {
	title: string; hindi: string | null; size: string | null;
	unit: number | null; total: number | null; priceFrom: string;
	available: boolean | null; branch: string | null; branchHi: string | null; links: string[];
	parts?: SetPart[]; setKind?: string | null; weight: number | null;
}
export interface Abroad { country: string | null; tariffCountry: string | null; grams: number | null; weighed: boolean; parcels: number; postage: number | null; net: number | null; gst: number | null; gstPct: number; missingWeights: string[] }
export interface PriceTable {
	lines: PriceLine[];
	kind: 'retail' | 'bulk' | 'international';
	bookValue: number; discount: { pct: number; amount: number; label: string } | null; postage: number | null; total: number | null;
	missing: string[]; unmatched: string[]; defaultQty: string[]; stockAsOf: string | null; edited: boolean;
	abroad?: Abroad;
}

const clampQty = (n: unknown) => Math.max(1, Math.min(100000, Math.round(Number(n) || 1)));

/** Book titles as the reader wrote them → catalogue codes (the same matcher as the stock lookup). */
export async function matchTitles(orgId: number, books: { title: string; code: string; qty: number; qty_stated: boolean }[]): Promise<{ items: PriceItem[]; unmatched: string[] }> {
	const cur = await currentStock(orgId);
	const items: PriceItem[] = [];
	const unmatched: string[] = [];
	const sets = await q<any>('select set_code, title_en, title_hi from book_sets where org_id=$1', [orgId]);
	const simple = (x: string) => String(x || '').toLowerCase().replace(/[–—-]\s*\d+\s*(volumes|खण्ड).*$/i, '').replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();
	for (const b of books) {
		let code = b.code ? normCode(b.code) : '';
		if (code && !cur.books.has(code) && !sets.some((x) => x.set_code === code) && !(await one<any>('select 1 as x from book_titles where org_id=$1 and code=$2', [orgId, code]))) code = '';
		// a set or combo named by its title ("Manas Peeyush all 7 volumes")
		if (!code && b.title && /(set|volumes|खण्ड|सेट|pack|पैक)/i.test(b.title)) {
			const t = simple(b.title);
			const hit = sets.find((x) => (x.title_en && t.includes(simple(x.title_en))) || (x.title_hi && t.includes(simple(x.title_hi))));
			if (hit) code = hit.set_code;
		}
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
	// sets and combos by code or title
	const sets = await q<any>(`select set_code as code, title_en as name, title_hi as hindi_title, null as size_en, codes, copies from book_sets where org_id=$1 and (set_code ilike $2 or title_en ilike $3 or title_hi ilike $3) limit 6`, [orgId, `${t}%`, `%${t}%`]);
	const prices = await effectivePrices(orgId, [...rows.map((r) => r.code), ...sets.flatMap((x) => [x.code, ...x.codes])]);
	for (const r of rows) r.price = prices.get(r.code)?.price ?? r.price;
	for (const x of sets) {
		const own = prices.get(x.code)?.price;
		const sum = x.codes.every((c: string) => prices.has(c)) ? x.codes.reduce((a: number, c: string) => a + prices.get(c)!.price * (x.copies || 1), 0) : null;
		if (!rows.some((r) => r.code === x.code)) rows.unshift({ code: x.code, name: x.name || `Set ${x.code}`, hindi_title: x.hindi_title, size_en: `set of ${x.codes.length}${x.copies > 1 ? ` × ${x.copies}` : ''}`, price: own ?? sum });
	}
	return rows.slice(0, limit);
}

/**
 * Prices, availability and totals for a list of books. A set or combo (the list in Master data → Sets, e.g. CB003 =
 * 26 + 27, CB048 = 3 copies of 787) is one line at its own price, or the sum of its books × copies, with its books
 * named; it is available when every book is (Gorakhpur main + retail stock, copies taken into account) or when stock
 * is held under the set code itself. Abroad, India Post air parcel postage (with GST) is worked out from the weights.
 */
export async function priceTable(orgId: number, input: PriceItem[], opts: { kind: PriceTable['kind']; place?: Place; edited?: boolean; unmatched?: string[]; parcelGrams?: number | null }): Promise<PriceTable> {
	await ensureSkillData(orgId);
	const items = input.map((i) => ({ ...i, code: normCode(i.code), qty: clampQty(i.qty) })).filter((i) => i.code).slice(0, 200);
	const sets = new Map((await q<any>('select set_code, codes, copies, kind, title_en, title_hi from book_sets where org_id=$1', [orgId])).map((x) => [x.set_code, x]));
	const partCodes = items.flatMap((i) => sets.get(i.code)?.codes || []);
	const codes = [...new Set([...items.map((i) => i.code), ...partCodes])];
	const meta = new Map((await q<any>(
		`select code, name, hindi_title, suchi_title, size_en, weight_g, gitapress_url, amazon_url from book_titles where org_id=$1 and code = any($2::text[])`,
		[orgId, codes])).map((m) => [m.code, m]));
	const prices = await effectivePrices(orgId, codes);
	const cur = await currentStock(orgId);
	const hqQty = (c: string) => Math.max(0, cur.books.get(c)?.locs.get(HQ_KEY)?.qty || 0);
	const hindiOf = (m: any) => m?.hindi_title || (m?.suchi_title && /[ऀ-ॿ]/.test(m.suchi_title) ? m.suchi_title : null);
	// a branch in the reader's own city, when the books are not going abroad
	const near = opts.place && opts.kind !== 'international' && !isAbroad(opts.place) ? nearestBranch(opts.place) : null;
	const branchKey = near && near.key !== HQ_KEY && /^the reader is in /.test(near.why) && !BY_KEY.get(near.key)?.no_stock && cur.asOf[near.key] ? near.key : null;
	const branchQty = (c: string) => (branchKey ? Math.max(0, cur.books.get(c)?.locs.get(branchKey)?.qty || 0) : 0);
	const stockKnown = !!cur.asOf[HQ_KEY];
	const lines: PriceLine[] = items.map((i) => {
		const set = sets.get(i.code);
		const m = meta.get(i.code);
		if (set && set.codes.length) {
			const copies = Math.max(1, set.copies || 1);
			const parts: SetPart[] = set.codes.map((c: string) => ({ code: c, title: meta.get(c)?.name || cur.books.get(c)?.name || `Code ${c}`, hindi: hindiOf(meta.get(c)), copies }));
			const own = prices.get(i.code);
			const sum = set.codes.every((c: string) => prices.has(c)) ? round2(set.codes.reduce((a: number, c: string) => a + prices.get(c)!.price * copies, 0)) : null;
			const unit = own?.price ?? sum;
			const sets_ = (q2: (c: string) => number) => Math.min(...set.codes.map((c: string) => Math.floor(q2(c) / copies))) + q2(i.code);
			const w = set.codes.every((c: string) => meta.get(c)?.weight_g) ? set.codes.reduce((a: number, c: string) => a + meta.get(c).weight_g * copies, 0) : (m?.weight_g ?? null);
			return {
				...i, title: set.title_en || m?.name || `Set ${i.code}`, hindi: set.title_hi || hindiOf(m), size: m?.size_en || null, parts, setKind: set.kind,
				unit, total: unit === null ? null : round2(unit * i.qty), priceFrom: own ? own.from : sum !== null ? 'sum of the books' : '',
				available: stockKnown ? sets_(hqQty) > 0 : null, branch: branchKey && sets_(branchQty) > 0 ? BY_KEY.get(branchKey)!.city : null,
				branchHi: branchKey && sets_(branchQty) > 0 ? BY_KEY.get(branchKey)!.city_hi : null, links: [m?.gitapress_url, m?.amazon_url].filter(Boolean), weight: w,
			};
		}
		const p = prices.get(i.code);
		const unit = p?.price ?? null;
		return {
			...i, title: m?.name || cur.books.get(i.code)?.name || m?.suchi_title || `Code ${i.code}`, hindi: hindiOf(m),
			size: m?.size_en || null, unit, total: unit === null ? null : round2(unit * i.qty), priceFrom: p?.from || '',
			available: stockKnown ? hqQty(i.code) > 0 : null,
			branch: branchQty(i.code) > 0 ? BY_KEY.get(branchKey!)!.city : null, branchHi: branchQty(i.code) > 0 ? BY_KEY.get(branchKey!)!.city_hi : null,
			links: [m?.gitapress_url, m?.amazon_url].filter(Boolean), weight: m?.weight_g ?? null,
		};
	});
	const missing = lines.filter((l) => l.unit === null).map((l) => l.code);
	const bookValue = round2(lines.reduce((a, l) => a + (l.total || 0), 0));
	const freight = await getMaster(orgId, 'freight');
	const t = quoteTotals(await getMaster(orgId, 'discount'), freight, bookValue, { discount: opts.kind === 'bulk', international: opts.kind === 'international' });
	let abroad: Abroad | undefined;
	if (opts.kind === 'international') {
		const country = opts.place?.country || null;
		const tariff = await tariffFor(orgId, country);
		const missingWeights = lines.filter((l) => !l.weight).map((l) => l.code);
		const weighed = !missingWeights.length && lines.length > 0;
		const grams = opts.parcelGrams && opts.parcelGrams > 0 ? opts.parcelGrams : weighed ? lines.reduce((a, l) => a + l.weight! * l.qty, 0) + (freight.packingGrams || 0) : null;
		const gstPct = Number(freight.intlGstPct ?? 18);
		const r = tariff && grams ? airParcelPostage(tariff, grams, gstPct) : null;
		abroad = { country, tariffCountry: tariff?.country || null, grams, weighed: !!opts.parcelGrams || weighed, parcels: r?.parcels || 0, postage: r?.total ?? null, net: r?.net ?? null, gst: r?.gst ?? null, gstPct, missingWeights };
	}
	const total = missing.length ? null : opts.kind === 'international' ? (abroad?.postage !== null && abroad?.postage !== undefined ? round2(bookValue + abroad.postage) : null) : t.total;
	return {
		lines, kind: opts.kind, bookValue,
		discount: opts.kind === 'bulk' ? { pct: t.discount.pct, amount: t.discount.amount, label: t.discount.label } : null,
		postage: opts.kind === 'international' ? abroad?.postage ?? null : t.postage, total,
		missing, unmatched: opts.unmatched || [], defaultQty: lines.filter((l) => !l.qty_stated).map((l) => l.code), stockAsOf: cur.asOf[HQ_KEY] || null, edited: !!opts.edited, abroad,
	};
}

// ── rendering ──────────────────────────────────────────────────────────────
const money = (n: number | null) => (n === null ? '' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The rows of the table, in the reader's language. */
export function tableRows(t: PriceTable, hindi: boolean) {
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const head = [L('Book', 'पुस्तक'), L('Quantity', 'संख्या'), L('Unit price (₹)', 'मूल्य प्रति (₹)'), L('Total (₹)', 'कुल (₹)')];
	const name = (x: { title: string; hindi: string | null }) => (hindi && x.hindi ? x.hindi : x.title);
	// a set is one line; its books follow on the next line of the same cell
	const partsText = (l: PriceLine) => !l.parts?.length ? ''
		: l.parts[0].copies > 1 && l.parts.length === 1 ? `\n${L(`${l.parts[0].copies} copies of`, `${l.parts[0].copies} प्रतियाँ:`)} ${name(l.parts[0])} (${l.parts[0].code})`
		: `\n${L('Books', 'पुस्तकें')}: ${l.parts.map((x) => `${x.code} ${name(x)}${x.copies > 1 ? ` ×${x.copies}` : ''}`).join('; ')}`;
	const body = t.lines.map((l) => [`${name(l)} (${L('code', 'कोड')} ${l.code})${partsText(l)}`, String(l.qty), l.unit === null ? L('to confirm', 'पुष्टि होनी है') : money(l.unit), l.total === null ? '' : money(l.total)]);
	const foot: string[][] = [];
	const ab = t.abroad;
	const extra = (t.discount && t.discount.amount) || (t.postage !== null && t.kind !== 'international') || (t.kind === 'international' && ab?.postage !== null && ab?.postage !== undefined);
	if (extra) foot.push([L('Books total', 'पुस्तकों का मूल्य'), '', '', money(t.bookValue)]);
	if (t.discount && t.discount.amount) foot.push([`${L('Discount', 'छूट')} (${t.discount.label})`, '', '', `− ${money(t.discount.amount)}`]);
	if (t.postage !== null && t.kind !== 'international') foot.push([L('Postage', 'डाक खर्च'), '', '', t.postage === 0 ? L('Free', 'निःशुल्क') : money(t.postage)]);
	if (t.kind === 'international' && ab && ab.postage !== null) {
		const kg = ab.grams ? `${(ab.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : '';
		foot.push([L(`Postage by India Post air parcel to ${ab.tariffCountry} (${kg}${ab.parcels > 1 ? `, ${ab.parcels} parcels` : ''}, incl. ${ab.gstPct}% GST)`, `इंडिया पोस्ट एयर पार्सल डाक व्यय — ${ab.tariffCountry} (${kg}${ab.parcels > 1 ? `, ${ab.parcels} पार्सल` : ''}, ${ab.gstPct}% जीएसटी सहित)`), '', '', money(ab.postage)]);
	}
	foot.push([t.kind === 'bulk' || extra ? L('Grand total (amount to pay)', 'कुल देय राशि') : L('Grand total', 'कुल योग'), '', '', t.total === null ? L('to confirm', 'पुष्टि होनी है') : money(t.total)]);
	return { head, body, foot };
}

/** Plain-text table for the text part of the email. */
export function tableText(t: PriceTable, hindi: boolean): string {
	const { head, body, foot } = tableRows(t, hindi);
	const all = [head, ...body, ...foot];
	const w = head.map((_h, i) => Math.min(48, Math.max(...all.map((r) => (i === 0 ? r[i].split('\n')[0] : r[i]).length))));
	const line = (r: string[]) => {
		const [first, ...more] = r[0].split('\n');
		return [[first, ...r.slice(1)].map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ').trimEnd(), ...more.map((m) => `   ${m}`)].join('\n');
	};
	const rule = w.map((n) => '-'.repeat(n)).join('  ');
	return [line(head), rule, ...body.map(line), rule, ...foot.map(line)].join('\n');
}

/** HTML table for the email itself. */
export function tableHtml(t: PriceTable, hindi: boolean): string {
	const { head, body, foot } = tableRows(t, hindi);
	const td = 'padding:6px 10px;border:1px solid #d6d3d1';
	const num = `${td};text-align:right;white-space:nowrap`;
	const cell = (c: string, i: number, tag = 'td', extra = '') => {
		const [first, ...more] = c.split('\n');
		return `<${tag} style="${i === 0 ? td : num}${extra}">${esc(first)}${more.map((m) => `<br><span style="font-size:12px;color:#57534e">${esc(m)}</span>`).join('')}</${tag}>`;
	};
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
	const place: Place = { city: c.answers?.location || c.ai_extract?.customer?.city || null, pin: c.ai_extract?.customer?.pin || null, country: c.answers?.country || c.ai_extract?.customer?.country || null };
	if (!place.country && kindFor(c.primary_group) === 'international') {
		const mail = await q<any>("select subject, coalesce(body_clean, body_text, '') as body from emails where conversation_id=$1 and direction='inbound' and not is_duplicate order by sent_at desc limit 5", [conversationId]);
		place.country = countryInText(mail.map((e) => `${e.subject}\n${e.body}`).reverse().join('\n\n').slice(0, 4000));
	}
	const table = await priceTable(c.org_id, c.price_items, { kind: kindFor(c.primary_group), place, edited: c.price_items_edited, unmatched: Array.isArray(c.price_unmatched) ? c.price_unmatched : [], parcelGrams: parseGrams(c.answers?.parcel_weight) });
	return { table, hindi: c.reader_language === 'hi' };
}

/** "1.2 kg", "1250 g", "1250" → grams. */
export function parseGrams(v: unknown): number | null {
	const m = String(v ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(kg|kgs|kilo|किलो)?/i);
	if (!m) return null;
	const n = Number(m[1]) * (m[2] ? 1000 : 1);
	return n > 0 && n < 500000 ? Math.round(n) : null;
}
