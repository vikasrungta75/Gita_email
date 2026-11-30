/**
 * The price of a book, in the order the Gita Press operations skill sets: the latest dated row of the price change
 * log, then the Suchi (book list), then the price list (MRP), then the rate in the Gorakhpur stock file.
 */
import { q } from '../db';
import { currentStock } from '../stock/stock';
import { HQ_KEY } from '../directory';

export interface Price { price: number; from: 'price change log' | 'book list' | 'price list' | 'Gorakhpur stock rate'; changedOn?: string }

export async function effectivePrices(orgId: number, codes: string[]): Promise<Map<string, Price>> {
	const list = [...new Set(codes.filter(Boolean))];
	const out = new Map<string, Price>();
	if (!list.length) return out;
	const changes = await q<any>(`select distinct on (code) code, cur::float as cur, changed_on::text as d from price_changes where org_id=$1 and code = any($2::text[]) order by code, changed_on desc`, [orgId, list]).catch(() => []);
	for (const c of changes) out.set(c.code, { price: c.cur, from: 'price change log', changedOn: c.d });
	const titles = await q<any>(`select code, suchi_price::float as s, mrp::float as m from book_titles where org_id=$1 and code = any($2::text[])`, [orgId, list]);
	for (const t of titles) {
		if (out.has(t.code)) continue;
		if (t.s) out.set(t.code, { price: t.s, from: 'book list' });
		else if (t.m) out.set(t.code, { price: t.m, from: 'price list' });
	}
	const missing = list.filter((c) => !out.has(c));
	if (missing.length) {
		const cur = await currentStock(orgId);
		for (const c of missing) { const p = cur.books.get(c)?.locs.get(HQ_KEY)?.price; if (p) out.set(c, { price: p, from: 'Gorakhpur stock rate' }); }
	}
	return out;
}
