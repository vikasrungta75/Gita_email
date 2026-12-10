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
import { getMaster, postageRule, quoteTotals, round2, type PostageMode } from '../master/values';
import { currentStock, matchBooks } from '../stock/stock';
import { effectivePrices } from '../master/effectivePrice';
import { ensureSkillData } from '../master/skillData';
import { bookWeights } from '../master/sizeWeights';
import { airParcelPostage, countryInText, intlTariffFor, tariffCharge, tariffFor } from './postage';
import { BY_KEY, HQ_KEY, isAbroad, nearestBranch, type Place } from '../directory';

export const PRICE_TOKEN = '{{PRICE_TABLE}}';

export interface PriceItem { code: string; qty: number; qty_stated: boolean; asked?: string }
/** A book in a set line: the set is priced and offered as one line, with its books named. */
export interface SetPart { code: string; title: string; hindi: string | null; copies: number }
export interface PriceLine extends PriceItem {
	title: string; hindi: string | null; size: string | null;
	unit: number | null; total: number | null; priceFrom: string;
	available: boolean | null; branch: string | null; branchHi: string | null; links: string[];
	parts?: SetPart[]; setKind?: string | null; weight: number | null; weightFrom?: 'book' | 'size' | null;
	/** books (or sets, or packs) per carton, from the Suchi: bulk orders are packed in full cartons */
	carton?: number | null;
	/** the unit price was typed by staff in the price table */
	handPrice?: boolean; listUnit?: number | null;
}
/** What staff changed by hand in the price table: unit prices, the discount and the postage. */
export interface PriceOverrides {
	units?: Record<string, number>;
	discount?: { pct?: number | null; amount?: number | null } | null;
	postage?: { mode: PostageMode; amount?: number | null } | null;
	note?: string;
	/** when the table is finalised: the unit prices, discount and postage as they were, so later master-data changes do not move them */
	frozen?: { units: Record<string, number>; discount: { amount: number; label: string; pct: number } | null; postage: { mode: PostageMode; amount: number | null } | null } | null;
}
export type PriceStatus = 'draft' | 'saved' | 'final';
/** estimated: some weights come from the book sizes (Master data → Book sizes and weights), so the postage is "about". */
export interface Abroad {
	country: string | null; tariffCountry: string | null; grams: number | null; weighed: boolean; estimated: boolean; given: boolean; parcels: number; postage: number | null; net: number | null; gst: number | null; gstPct: number; missingWeights: string[];
	/** which tariff: the India Post international tariff by weight, or the older air parcel rate (a country missing from the new one) */
	source?: 'tariff' | 'air_parcel' | 'hand'; service?: string | null; packages?: number; band?: number | null; notAvailable?: boolean;
}
export interface PriceTable {
	lines: PriceLine[];
	kind: 'retail' | 'bulk' | 'international';
	bookValue: number; discount: { pct: number; amount: number; label: string } | null; postage: number | null; total: number | null;
	missing: string[]; unmatched: string[]; defaultQty: string[]; stockAsOf: string | null; edited: boolean;
	abroad?: Abroad;
	/** charge: the amount in postage; free; actuals: extra, at actual cost (not in the total) */
	postageMode: PostageMode | null; postageWhy: string; postageHand?: boolean; discountHand?: boolean;
	/** the net after discount, before postage */
	net: number;
	status: PriceStatus; finalAt?: string | null; overrides?: PriceOverrides; note?: string;
}

const clampQty = (n: unknown) => Math.max(1, Math.min(100000, Math.round(Number(n) || 1)));

/**
 * An Amazon seller SKU → book codes and pack size (from the Amazon inventory playbook): "GITAPRESS_1112_D" or "A-1112"
 * is book 1112; "695_pack of 5_PK_5" is 5 copies of 695; "1964,1965,1969", "69-70-71" or "2038 & 2039" are books
 * together (a set when they match one); "CB014" is a combo code. Null when the text is not SKU-like.
 */
export function parseSku(text: string): { codes: string[]; pack: number } | null {
	let s = String(text || '').trim();
	if (!s || s.length > 80) return null;
	const skuLike = /^(GITAPRESS_|A-)/i.test(s) || /_(D1?|1D|H)\b|_PK_\d+|pack of \d+/i.test(s) || /^\d{1,4}([-,&]\s*\d{1,4}){1,}(_D1?|_H)?$/.test(s.replace(/\s+/g, ''));
	if (!skuLike) return null;
	const pk = s.match(/_PK_(\d+)/i)?.[1] || s.match(/pack of (\d+)/i)?.[1];
	s = s.replace(/^(GITAPRESS_|A-)/i, '').replace(/_PK_\d+/ig, '').replace(/_?pack of \d+/ig, '').replace(/_(D1|1D|D|H)\b/ig, '').replace(/\s+A$/, '').replace(/_+$/, '');
	const codes = s.split(/\s*[-,&\s_]\s*/).map((x) => normCode(x)).filter((x) => /^(CB)?\d{1,5}[A-Z]?$/i.test(x));
	return codes.length ? { codes: [...new Set(codes)], pack: Math.max(1, Number(pk) || 1) } : null;
}

/** ISBN-13 (978…) → ISBN-10, which is the ASIN of a book on Amazon. */
export function isbn13to10(isbn: string): string | null {
	const d = isbn.replace(/[^0-9]/g, '');
	if (d.length !== 13 || !d.startsWith('978')) return null;
	const core = d.slice(3, 12);
	const sum = core.split('').reduce((a, c, i) => a + Number(c) * (10 - i), 0);
	const ck = (11 - (sum % 11)) % 11;
	return core + (ck === 10 ? 'X' : String(ck));
}
/** Amazon ASINs and ISBNs in a piece of text (e.g. "amazon.in/dp/B0FNLGF2N2", "ISBN 978-81-293-0099-0"). */
export function asinsIn(text: string): string[] {
	const t = String(text || '');
	const out = new Set<string>();
	for (const m of t.matchAll(/\b(B0[A-Z0-9]{8})\b/gi)) out.add(m[1].toUpperCase());
	for (const m of t.matchAll(/\b(97[89](?:[-\s]?\d){10})\b/g)) { const a = isbn13to10(m[1]); if (a) out.add(a); }
	for (const m of t.matchAll(/(?:isbn|asin|\/dp\/)[:\s-]*([0-9]{9}[0-9X])\b/gi)) out.add(m[1].toUpperCase());
	return [...out];
}

/** Book titles as the reader wrote them → catalogue codes (the same matcher as the stock lookup). */
export async function matchTitles(orgId: number, books: { title: string; code: string; qty: number; qty_stated: boolean }[]): Promise<{ items: PriceItem[]; unmatched: string[] }> {
	const cur = await currentStock(orgId);
	const items: PriceItem[] = [];
	const unmatched: string[] = [];
	const sets = await q<any>('select set_code, title_en, title_hi from book_sets where org_id=$1', [orgId]);
	const simple = (x: string) => String(x || '').toLowerCase().replace(/[–—-]\s*\d+\s*(volumes|खण्ड).*$/i, '').replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();
	const setBooks = await q<any>('select set_code, codes, copies from book_sets where org_id=$1', [orgId]);
	const sameBooks = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
	for (const b0 of books) {
		// an Amazon ASIN or ISBN (a link or a number copied from Amazon): the code it is listed under
		const asins = asinsIn(`${b0.code || ''} ${b0.title || ''}`);
		const viaAsin = asins.length ? await one<any>('select sku, code from asin_codes where org_id=$1 and asin = any($2::text[]) limit 1', [orgId, asins]) : null;
		// an Amazon SKU (from Amazon mail or a reader copying it): its set or pack, or its books one by one
		const sku = parseSku(viaAsin?.sku || '') || (viaAsin ? { codes: [viaAsin.code], pack: 1 } : null) || parseSku(b0.code) || parseSku(b0.title);
		let b = b0;
		if (sku) {
			const one_ = sku.codes.length === 1 ? sku.codes[0] : null;
			const set = setBooks.find((x) => (one_ && sku.pack > 1 ? x.codes.length === 1 && x.codes[0] === one_ && (x.copies || 1) === sku.pack : sameBooks(x.codes, sku.codes) && (x.copies || 1) === 1));
			if (set) b = { ...b0, code: set.set_code };
			else if (one_) b = { ...b0, code: one_, qty: b0.qty * sku.pack };
			else {
				for (const c of sku.codes) {
					const prev = items.find((i) => i.code === c);
					if (prev) prev.qty += b0.qty; else items.push({ code: c, qty: clampQty(b0.qty), qty_stated: !!b0.qty_stated, asked: b0.title || b0.code || undefined });
				}
				continue;
			}
		}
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
export async function priceTable(orgId: number, input: PriceItem[], opts: { kind: PriceTable['kind']; place?: Place; edited?: boolean; unmatched?: string[]; parcelGrams?: number | null; overrides?: PriceOverrides | null; status?: PriceStatus; finalAt?: string | null }): Promise<PriceTable> {
	const ov: PriceOverrides = opts.overrides || {};
	await ensureSkillData(orgId);
	const items = input.map((i) => ({ ...i, code: normCode(i.code), qty: clampQty(i.qty) })).filter((i) => i.code).slice(0, 200);
	const sets = new Map((await q<any>('select set_code, codes, copies, kind, title_en, title_hi from book_sets where org_id=$1', [orgId])).map((x) => [x.set_code, x]));
	const partCodes = items.flatMap((i) => sets.get(i.code)?.codes || []);
	const codes = [...new Set([...items.map((i) => i.code), ...partCodes])];
	const meta = new Map((await q<any>(
		`select code, name, hindi_title, suchi_title, size_en, pages, carton, weight_g, gitapress_url, amazon_url from book_titles where org_id=$1 and code = any($2::text[])`,
		[orgId, codes])).map((m) => [m.code, m]));
	// a book's own weight, else an estimate from its size and pages
	const weights = opts.kind === 'international' ? await bookWeights(orgId, [...meta.values()]) : new Map<string, { grams: number; from: 'book' | 'size' }>();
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
			const partW = set.codes.map((c: string) => weights.get(c));
			const whole = partW.every(Boolean) ? { grams: partW.reduce((a: number, x: any) => a + x.grams * copies, 0), from: partW.some((x: any) => x.from === 'size') ? 'size' as const : 'book' as const } : weights.get(i.code) || null;
			const w = whole?.grams ?? null;
			return {
				...i, title: set.title_en || m?.name || `Set ${i.code}`, hindi: set.title_hi || hindiOf(m), size: m?.size_en || null, parts, setKind: set.kind,
				unit, total: unit === null ? null : round2(unit * i.qty), priceFrom: own ? own.from : sum !== null ? 'sum of the books' : '',
				available: stockKnown ? sets_(hqQty) > 0 : null, branch: branchKey && sets_(branchQty) > 0 ? BY_KEY.get(branchKey)!.city : null,
				branchHi: branchKey && sets_(branchQty) > 0 ? BY_KEY.get(branchKey)!.city_hi : null, links: [m?.gitapress_url, m?.amazon_url].filter(Boolean), weight: w, weightFrom: whole?.from ?? null,
				carton: m?.carton || (set.codes.every((c: string) => meta.get(c)?.carton) ? Math.floor(Math.min(...set.codes.map((c: string) => meta.get(c).carton)) / copies) || null : null),
			};
		}
		const p = prices.get(i.code);
		const unit = p?.price ?? null;
		return {
			...i, title: m?.name || cur.books.get(i.code)?.name || m?.suchi_title || `Code ${i.code}`, hindi: hindiOf(m),
			size: m?.size_en || null, unit, total: unit === null ? null : round2(unit * i.qty), priceFrom: p?.from || '',
			available: stockKnown ? hqQty(i.code) > 0 : null,
			branch: branchQty(i.code) > 0 ? BY_KEY.get(branchKey!)!.city : null, branchHi: branchQty(i.code) > 0 ? BY_KEY.get(branchKey!)!.city_hi : null,
			links: [m?.gitapress_url, m?.amazon_url].filter(Boolean), weight: weights.get(i.code)?.grams ?? null, weightFrom: weights.get(i.code)?.from ?? null, carton: m?.carton || null,
		};
	});
	// prices typed by staff in the table win over the book list; a final table keeps the prices it was finalised with
	const frozen = opts.status === 'final' ? ov.frozen || null : null;
	for (const l of lines) {
		const hand = ov.units?.[l.code];
		const kept = frozen?.units?.[l.code];
		if (typeof hand === 'number' && hand >= 0) { l.listUnit = l.unit; l.unit = round2(hand); l.total = round2(hand * l.qty); l.priceFrom = 'set by hand'; l.handPrice = true; }
		else if (typeof kept === 'number') { l.listUnit = l.unit; l.unit = kept; l.total = round2(kept * l.qty); l.priceFrom = 'final price'; }
	}
	const missing = lines.filter((l) => l.unit === null).map((l) => l.code);
	const bookValue = round2(lines.reduce((a, l) => a + (l.total || 0), 0));
	const freight = await getMaster(orgId, 'freight');
	const t = quoteTotals(await getMaster(orgId, 'discount'), freight, bookValue, { discount: opts.kind === 'bulk', international: opts.kind === 'international' });
	// the discount: the slab for a bulk order, or what staff set (a percentage or an amount, on any table)
	let discount: PriceTable['discount'] = opts.kind === 'bulk' ? { pct: t.discount.pct, amount: t.discount.amount, label: t.discount.label } : null;
	const dh = ov.discount;
	if (dh && (dh.amount != null || dh.pct != null)) {
		const amount = dh.amount != null ? Math.min(bookValue, Math.max(0, Number(dh.amount))) : round2(bookValue * Math.min(100, Math.max(0, Number(dh.pct))) / 100);
		const pct = dh.pct != null ? Number(dh.pct) : bookValue ? round2((amount / bookValue) * 100) : 0;
		discount = { pct, amount: round2(amount), label: dh.pct != null ? `${pct}%` : 'special discount' };
	}
	if (frozen && !(dh && (dh.amount != null || dh.pct != null))) discount = frozen.discount ? { ...frozen.discount } : opts.kind === 'bulk' ? { pct: 0, amount: 0, label: 'No discount' } : null;
	const discAmount = discount?.amount || 0;
	const net = round2(bookValue - discAmount);
	// postage within India: the two rules (a discount → at actuals; no discount, ₹1,000–5,000 → free), or what staff set
	let postageMode: PostageMode | null = null, postage: number | null = null, postageWhy = '';
	if (opts.kind !== 'international') {
		const r = postageRule(freight, bookValue, discAmount);
		postageMode = r.mode; postage = r.amount; postageWhy = r.why;
	}
	let abroad: Abroad | undefined;
	if (opts.kind === 'international') {
		const country = opts.place?.country || null;
		const missingWeights = lines.filter((l) => !l.weight).map((l) => l.code);
		const weighed = !missingWeights.length && lines.length > 0;
		const grams = opts.parcelGrams && opts.parcelGrams > 0 ? opts.parcelGrams : weighed ? lines.reduce((a, l) => a + l.weight! * l.qty, 0) + (freight.packingGrams || 0) : null;
		const estimated = !(opts.parcelGrams && opts.parcelGrams > 0) && weighed && lines.some((l) => l.weightFrom === 'size');
		const base = { country, grams, weighed: !!opts.parcelGrams || weighed, estimated, given: !!(opts.parcelGrams && opts.parcelGrams > 0), missingWeights };
		// the India Post international tariff by weight; the old air parcel rate only when the country is not in it
		const it = await intlTariffFor(orgId, country);
		if (it) {
			const gstPct = Number(freight.intlTariffGstPct ?? 0);
			const r = grams ? tariffCharge(it, grams) : null;
			const gst = r?.charge != null ? round2((r.charge * gstPct) / 100) : null;
			abroad = { ...base, tariffCountry: it.country, parcels: r?.shipments.length || 0, packages: r?.packages || 0, service: r?.services.join(' + ') || null, band: r?.shipments.length === 1 ? r.shipments[0].band : null,
				postage: r?.charge != null ? round2(r.charge + (gst || 0)) : null, net: r?.charge ?? null, gst, gstPct, source: 'tariff', notAvailable: !!r && !r.available };
		} else {
			const tariff = await tariffFor(orgId, country);
			const gstPct = Number(freight.intlGstPct ?? 18);
			const r = tariff && grams ? airParcelPostage(tariff, grams, gstPct) : null;
			abroad = { ...base, tariffCountry: tariff?.country || null, parcels: r?.parcels || 0, postage: r?.total ?? null, net: r?.net ?? null, gst: r?.gst ?? null, gstPct, source: 'air_parcel', service: tariff ? 'Air Parcel' : null };
		}
		postage = abroad.postage; postageMode = postage === null ? null : 'charge';
	}
	const ph = ov.postage || (frozen?.postage ? frozen.postage : null);
	if (ph && ['charge', 'free', 'actuals'].includes(ph.mode)) {
		postageMode = ph.mode;
		postage = ph.mode === 'free' ? 0 : ph.mode === 'actuals' ? null : Math.max(0, round2(Number(ph.amount) || 0));
		postageWhy = ov.postage ? 'set by hand' : 'as finalised';
		if (abroad && ov.postage) { abroad.postage = postage; abroad.source = 'hand'; abroad.estimated = false; }
		else if (abroad) abroad.postage = postage;
	}
	const postageKnown = postageMode === 'actuals' || postageMode === 'free' || postage !== null;
	const total = missing.length || !postageKnown ? null : round2(net + (postageMode === 'actuals' ? 0 : postage || 0));
	return {
		lines, kind: opts.kind, bookValue, discount, postage, total, net, postageMode, postageWhy, postageHand: !!ov.postage, discountHand: !!(dh && (dh.amount != null || dh.pct != null)),
		missing, unmatched: opts.unmatched || [], defaultQty: lines.filter((l) => !l.qty_stated).map((l) => l.code), stockAsOf: cur.asOf[HQ_KEY] || null, edited: !!opts.edited, abroad,
		status: opts.status || 'draft', finalAt: opts.finalAt || null, overrides: ov, note: ov.note || undefined,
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
	for (const [a, b] of footRows(t, hindi)) foot.push([a, '', '', b]);
	return { head, body, foot };
}

/**
 * The lines under the books, in the reader's language: books total, discount, postage (an amount, free, or extra at
 * actual cost), postage abroad by the India Post tariff, and the grand total. Shared with the screen (PriceTableView).
 */
export function footRows(t: Pick<PriceTable, 'kind' | 'bookValue' | 'discount' | 'postage' | 'postageMode' | 'total' | 'abroad'> & { note?: string }, hindi: boolean): [string, string][] {
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const foot: [string, string][] = [];
	const ab = t.abroad;
	const intl = t.kind === 'international';
	const actuals = t.postageMode === 'actuals';
	const hasPost = intl ? ab?.postage != null || actuals : t.postageMode !== null;
	const extra = !!(t.discount && t.discount.amount) || hasPost;
	if (extra) foot.push([L('Books total', 'पुस्तकों का मूल्य'), money(t.bookValue)]);
	if (t.discount && t.discount.amount) foot.push([`${L('Discount', 'छूट')} (${t.discount.label})`, `− ${money(t.discount.amount)}`]);
	const est = intl && !!ab?.estimated && ab?.postage != null && ab?.source !== 'hand';
	const about = (v: string) => (est ? `${L('about', 'लगभग')} ${v}` : v);
	if (actuals) foot.push([L('Postage (extra, at actual cost; we will confirm the amount at dispatch)', 'डाक व्यय (अतिरिक्त, वास्तविक खर्च के अनुसार; भेजते समय राशि बताई जाएगी)'), L('at actuals', 'वास्तविक')]);
	else if (!intl && t.postageMode !== null) foot.push([L('Postage', 'डाक खर्च'), t.postage === 0 ? L('Free', 'निःशुल्क') : money(t.postage)]);
	else if (intl && ab && ab.postage != null) {
		if (ab.source === 'hand') foot.push([L(`Postage to ${ab.tariffCountry || ab.country || 'your country'}`, `डाक व्यय — ${ab.tariffCountry || ab.country || ''}`), ab.postage === 0 ? L('Free', 'निःशुल्क') : money(ab.postage)]);
		else {
			const kg = ab.grams ? `${est ? L('about ', 'लगभग ') : ''}${(ab.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : '';
			const note = est ? L('; estimated from the book sizes, confirmed at dispatch', '; पुस्तकों के आकार से अनुमानित, भेजते समय पक्का होगा') : '';
			const gst = ab.gstPct ? L(`, incl. ${ab.gstPct}% GST`, `, ${ab.gstPct}% जीएसटी सहित`) : '';
			const svc = ab.source === 'tariff' ? `India Post${ab.service ? ` ${ab.service}` : ''}` : 'India Post air parcel';
			const pk = ab.source === 'tariff' ? ((ab.packages || 0) > 1 ? L(`, ${ab.packages} packages`, `, ${ab.packages} पैकेट`) : '') : ab.parcels > 1 ? L(`, ${ab.parcels} parcels`, `, ${ab.parcels} पार्सल`) : '';
			foot.push([L(`Postage by ${svc} to ${ab.tariffCountry} (${kg}${pk}${gst}${note})`, `${svc} डाक व्यय — ${ab.tariffCountry} (${kg}${pk}${gst}${note})`), about(money(ab.postage))]);
		}
	}
	const grand = actuals ? L('Grand total for the books (postage extra, at actual cost)', 'पुस्तकों की कुल देय राशि (डाक व्यय अतिरिक्त, वास्तविक)')
		: est ? L('Grand total (about; postage confirmed at dispatch)', 'कुल देय राशि (लगभग; डाक व्यय भेजते समय पक्का होगा)')
		: t.kind === 'bulk' || extra ? L('Grand total (amount to pay)', 'कुल देय राशि') : L('Grand total', 'कुल योग');
	foot.push([grand, t.total === null ? L('to confirm', 'पुष्टि होनी है') : about(money(t.total))]);
	return foot;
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
	const c = await one<any>('select org_id, primary_group, price_items, price_unmatched, price_items_edited, price_overrides, price_status, price_final_at, reader_language, ai_extract, answers from conversations where id=$1', [conversationId]);
	if (!c || !Array.isArray(c.price_items)) return null;
	const place: Place = { city: c.answers?.location || c.ai_extract?.customer?.city || null, pin: c.ai_extract?.customer?.pin || null, country: c.answers?.country || c.ai_extract?.customer?.country || null };
	if (!place.country && kindFor(c.primary_group) === 'international') {
		const mail = await q<any>("select subject, coalesce(body_clean, body_text, '') as body from emails where conversation_id=$1 and direction='inbound' and not is_duplicate order by sent_at desc limit 5", [conversationId]);
		place.country = countryInText(mail.map((e) => `${e.subject}\n${e.body}`).reverse().join('\n\n').slice(0, 4000));
	}
	const table = await priceTable(c.org_id, c.price_items, { kind: kindFor(c.primary_group), place, edited: c.price_items_edited, unmatched: Array.isArray(c.price_unmatched) ? c.price_unmatched : [], parcelGrams: parseGrams(c.answers?.parcel_weight), overrides: c.price_overrides || {}, status: c.price_status || 'draft', finalAt: c.price_final_at ? new Date(c.price_final_at).toISOString() : null });
	return { table, hindi: c.reader_language === 'hi' };
}

/** "1.2 kg", "1250 g", "1250" → grams. */
export function parseGrams(v: unknown): number | null {
	const m = String(v ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(kg|kgs|kilo|किलो)?/i);
	if (!m) return null;
	const n = Number(m[1]) * (m[2] ? 1000 : 1);
	return n > 0 && n < 500000 ? Math.round(n) : null;
}

/** What a final table keeps: every unit price, the discount and the postage as they are now. */
export function freezeOf(t: PriceTable): NonNullable<PriceOverrides['frozen']> {
	const units: Record<string, number> = {};
	for (const l of t.lines) if (l.unit !== null && !l.handPrice) units[l.code] = l.unit;
	return { units, discount: t.discount && t.discount.amount ? { amount: t.discount.amount, label: t.discount.label, pct: t.discount.pct } : null, postage: t.postageMode ? { mode: t.postageMode, amount: t.postageMode === 'charge' ? t.postage : t.postageMode === 'free' ? 0 : null } : null };
}
