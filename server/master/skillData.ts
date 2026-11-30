/**
 * Data from the Gita Press operations skill (Neel's playbook), loaded once into Master data:
 *  - the authoritative set and combo list (55 codes: multi-volume sets, combos, packs of N copies, sets inside sets);
 *  - the price change log (the latest dated row for a code is its current price);
 *  - book weights that are known (more can be added in Master data → Books or by upload);
 *  - the India Post international air parcel tariff (219 countries, per 250 g, before GST).
 * Each is replaced by its upload in Master data; nothing here overwrites what staff have changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { one, q } from '../db';

const DATA = path.resolve('server/data');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const loaded = new Set<number>();

export async function ensureSkillData(orgId: number) {
	if (loaded.has(orgId)) return;
	loaded.add(orgId);
	try {
		if (!(await one<any>(`select 1 as x from book_sets where org_id=$1 and source='combo' limit 1`, [orgId]))) await loadSets(orgId, read('combo_sets.json'));
		if (!(await one<any>('select 1 as x from price_changes where org_id=$1 limit 1', [orgId]))) await loadPriceChanges(orgId, read('price_changes.json').map((r: any[]) => ({ date: r[0], code: r[1], name: r[2], prev: r[3], cur: r[4] })));
		if (!(await one<any>('select 1 as x from intl_postage where org_id=$1 limit 1', [orgId]))) await loadTariff(orgId, read('india_post_air_parcel.json'));
		for (const [code, g] of Object.entries(read('book_weights.json') as Record<string, number>)) await q('update book_titles set weight_g=$3 where org_id=$1 and code=$2 and weight_g is null', [orgId, code, g]);
	} catch (e: any) {
		loaded.delete(orgId);
		console.error('[skill data]', e.message);
	}
}

export interface ComboSet { code: string; kind?: string | null; title_en?: string | null; title_hi?: string | null; books: string[]; copies?: number }
/** The set and combo list: replaces the list (the sets read from the Suchi stay). */
export async function loadSets(orgId: number, sets: ComboSet[]) {
	await q(`delete from book_sets where org_id=$1 and source='combo'`, [orgId]);
	for (const s of sets) {
		await q(`insert into book_sets (org_id, set_code, codes, volumes, copies, kind, title_en, title_hi, source) values ($1,$2,$3,$4,$5,$6,$7,$8,'combo')
		         on conflict (org_id, set_code) do update set codes=excluded.codes, volumes=excluded.volumes, copies=excluded.copies, kind=excluded.kind, title_en=excluded.title_en, title_hi=excluded.title_hi, source='combo'`,
			[orgId, s.code.toUpperCase(), s.books, s.books.length, Math.max(1, s.copies || 1), s.kind || (s.copies && s.copies > 1 ? 'Quantity pack' : 'Multi-volume set'), s.title_en || null, s.title_hi || null]);
	}
	return sets.length;
}

export async function loadPriceChanges(orgId: number, rows: { date: string; code: string; name?: string; prev?: number | null; cur: number }[]) {
	let n = 0;
	for (const r of rows) {
		if (!r.code || !r.date || !(Number(r.cur) > 0)) continue;
		await q(`insert into price_changes (org_id, code, changed_on, name, prev, cur) values ($1,$2,$3,$4,$5,$6)
		         on conflict (org_id, code, changed_on) do update set name=excluded.name, prev=excluded.prev, cur=excluded.cur`, [orgId, String(r.code).replace(/\.0+$/, ''), r.date, r.name || null, r.prev ?? null, r.cur]);
		n++;
	}
	return n;
}

export async function loadTariff(orgId: number, rows: { country: string; first: number; additional: number }[], service = 'air_parcel') {
	await q('delete from intl_postage where org_id=$1 and service=$2', [orgId, service]);
	for (const r of rows) await q(`insert into intl_postage (org_id, service, country, first_slab, additional_slab) values ($1,$2,$3,$4,$5) on conflict do nothing`, [orgId, service, r.country, r.first, r.additional]);
	return rows.length;
}

/** For tests and a fresh start. */
export const forgetLoaded = (orgId: number) => loaded.delete(orgId);
