/**
 * Book sizes and weights (Master data → Sets, prices and postage). Each Suchi size has a weight range; a book is
 * placed in its size's range by its pages: a book as thin as the thinnest of that size (the 5th percentile) weighs the
 * bottom of the range and one as thick as the thickest (the 95th percentile) the top; outliers do not stretch the scale. "Pages at bottom / top" can be set by hand; left empty they come from the book list. A book's own weight,
 * where known, is always used before this estimate. Used for India Post postage abroad.
 */
import { one, q } from '../db';
import { SIZE_HI } from './suchi';

export interface SizeWeight { size: string; size_hi: string | null; from_g: number; to_g: number; pages_lo: number | null; pages_hi: number | null; sort: number }
export interface PageSpan { lo: number | null; hi: number | null; median: number | null; books: number }

/** Small under 250 g, Medium up to 1 kg, Large 1–3 kg, Jumbo over 3 kg; Tiny, Matchbox and Sticker one weight each. */
export const SIZE_DEFAULTS: Omit<SizeWeight, 'size_hi'>[] = [
	{ size: 'Small', from_g: 50, to_g: 250, pages_lo: null, pages_hi: null, sort: 1 },
	{ size: 'Medium', from_g: 250, to_g: 1000, pages_lo: null, pages_hi: null, sort: 2 },
	{ size: 'Large', from_g: 1000, to_g: 3000, pages_lo: null, pages_hi: null, sort: 3 },
	{ size: 'Jumbo', from_g: 3000, to_g: 5000, pages_lo: null, pages_hi: null, sort: 4 },
	{ size: 'Tiny', from_g: 100, to_g: 100, pages_lo: null, pages_hi: null, sort: 5 },
	{ size: 'Matchbox', from_g: 50, to_g: 50, pages_lo: null, pages_hi: null, sort: 6 },
	{ size: 'Sticker', from_g: 10, to_g: 10, pages_lo: null, pages_hi: null, sort: 7 },
];
const HI: Record<string, string> = { ...SIZE_HI, Matchbox: 'माचिस आकार' };
export const normSize = (s: unknown) => { const t = String(s ?? '').trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };

export async function sizeWeights(orgId: number): Promise<SizeWeight[]> {
	const have = await one<any>('select count(*)::int as n from size_weights where org_id=$1', [orgId]);
	if (!have?.n) {
		for (const d of SIZE_DEFAULTS) {
			await q('insert into size_weights (org_id, size, size_hi, from_g, to_g, pages_lo, pages_hi, sort) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing',
				[orgId, d.size, HI[d.size] || null, d.from_g, d.to_g, d.pages_lo, d.pages_hi, d.sort]);
		}
	}
	return q<SizeWeight>('select size, size_hi, from_g, to_g, pages_lo, pages_hi, sort from size_weights where org_id=$1 order by sort, size', [orgId]);
}

/** Pages of the books of each size in the book list: 5th and 95th percentile (so a stray 2-page or 7,000-page entry does not stretch the scale), median, and how many books. */
export async function pageSpans(orgId: number): Promise<Map<string, PageSpan>> {
	const rows = await q<any>(
		`select initcap(size_en) as size, round(percentile_cont(0.05) within group (order by pages))::int as lo, round(percentile_cont(0.95) within group (order by pages))::int as hi,
		        round(percentile_cont(0.5) within group (order by pages))::int as median, count(*)::int as books
		   from book_titles where org_id=$1 and size_en is not null and pages > 0 and status <> 'removed' group by 1`, [orgId]);
	return new Map(rows.map((r) => [r.size, { lo: r.lo, hi: r.hi, median: r.median, books: r.books }]));
}

/** The estimated weight in grams of one book of this size and page count (to the nearest 10 g), or null. */
export function estimateGrams(row: SizeWeight | undefined, pages: number | null | undefined, span?: PageSpan): number | null {
	if (!row) return null;
	if (row.from_g >= row.to_g) return row.from_g;
	const lo = row.pages_lo ?? span?.lo ?? null;
	const hi = row.pages_hi ?? span?.hi ?? null;
	const f = pages && pages > 0 && lo !== null && hi !== null && hi > lo ? Math.max(0, Math.min(1, (pages - lo) / (hi - lo))) : 0.5;
	return Math.round((row.from_g + (row.to_g - row.from_g) * f) / 10) * 10;
}

/** For many books at once: code → { grams, from: 'book' | 'size' } (a known weight first, else the size estimate). */
export async function bookWeights(orgId: number, books: { code: string; weight_g: number | null; size_en: string | null; pages: number | null }[]) {
	const rows = new Map((await sizeWeights(orgId)).map((r) => [r.size, r]));
	const spans = await pageSpans(orgId);
	const out = new Map<string, { grams: number; from: 'book' | 'size' }>();
	for (const b of books) {
		if (b.weight_g && b.weight_g > 0) { out.set(b.code, { grams: b.weight_g, from: 'book' }); continue; }
		const size = normSize(b.size_en);
		const g = estimateGrams(rows.get(size), b.pages, spans.get(size));
		if (g) out.set(b.code, { grams: g, from: 'size' });
	}
	return out;
}

export async function saveSizeWeights(orgId: number, input: any[], by: number | null) {
	if (!Array.isArray(input) || !input.length) throw new Error('No sizes given');
	const int = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v)));
	const rows = input.map((r, i) => ({ size: normSize(r.size), size_hi: String(r.size_hi ?? '').trim() || HI[normSize(r.size)] || null, from_g: int(r.from_g), to_g: int(r.to_g), pages_lo: int(r.pages_lo), pages_hi: int(r.pages_hi), sort: i + 1 }));
	for (const r of rows) {
		if (!r.size) throw new Error('Every row needs a size');
		if (!(r.from_g! > 0 && r.to_g! > 0 && r.from_g! <= 50000 && r.to_g! <= 50000)) throw new Error(`${r.size}: weights in grams, between 1 and 50,000`);
		if (r.from_g! > r.to_g!) throw new Error(`${r.size}: "from" is more than "to"`);
		if ((r.pages_lo !== null && !(r.pages_lo >= 0)) || (r.pages_hi !== null && !(r.pages_hi > 0))) throw new Error(`${r.size}: pages must be a number`);
		if (r.pages_lo !== null && r.pages_hi !== null && r.pages_lo >= r.pages_hi) throw new Error(`${r.size}: pages at the bottom must be fewer than pages at the top`);
	}
	if (new Set(rows.map((r) => r.size)).size !== rows.length) throw new Error('A size is listed twice');
	await q('delete from size_weights where org_id=$1 and not (size = any($2::text[]))', [orgId, rows.map((r) => r.size)]);
	for (const r of rows) {
		await q(`insert into size_weights (org_id, size, size_hi, from_g, to_g, pages_lo, pages_hi, sort, updated_at, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9)
		         on conflict (org_id, size) do update set size_hi=excluded.size_hi, from_g=excluded.from_g, to_g=excluded.to_g, pages_lo=excluded.pages_lo, pages_hi=excluded.pages_hi, sort=excluded.sort, updated_at=now(), updated_by=excluded.updated_by`,
			[orgId, r.size, r.size_hi, r.from_g, r.to_g, r.pages_lo, r.pages_hi, r.sort, by]);
	}
	return sizeWeights(orgId);
}
