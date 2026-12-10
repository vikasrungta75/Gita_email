/**
 * Data from the Gita Press operations skill (Neel's playbook), loaded once into Master data:
 *  - the authoritative set and combo list (55 codes: multi-volume sets, combos, packs of N copies, sets inside sets);
 *  - the price change log (the latest dated row for a code is its current price);
 *  - book weights that are known (more can be added in Master data → Books or by upload);
 *  - the India Post international air parcel tariff (219 countries, per 250 g, before GST), kept as a fallback;
 *  - the India Post international tariff by weight (219 countries, 100 g bands to 100 kg, ITPS / EMS / Air Parcel).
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
		// old Amazon combo codes (CB036–CB047) that are not in the combo list: kept so they are recognised, marked to confirm
		if (!(await one<any>(`select 1 as x from book_sets where org_id=$1 and source='legacy' limit 1`, [orgId]))) await loadLegacySets(orgId, read('legacy_sets.json'));
		if (!(await one<any>(`select 1 as x from book_sets where org_id=$1 and source='learned' limit 1`, [orgId]))) await loadLegacySets(orgId, read('learned_sets.json'), 'learned');
		// from the Amazon master playbook: ASINs → codes, and the Suchi V8 size, pages and books per carton where missing
		if (!(await one<any>('select 1 as x from asin_codes where org_id=$1 limit 1', [orgId]))) await loadAsins(orgId, read('asin_codes.json'));
		await fillFromSuchiV8(orgId);
		if (!(await one<any>('select 1 as x from price_changes where org_id=$1 limit 1', [orgId]))) await loadPriceChanges(orgId, read('price_changes.json').map((r: any[]) => ({ date: r[0], code: r[1], name: r[2], prev: r[3], cur: r[4] })));
		if (!(await one<any>('select 1 as x from intl_postage where org_id=$1 limit 1', [orgId]))) await loadTariff(orgId, read('india_post_air_parcel.json'));
		if (!(await one<any>('select 1 as x from intl_tariff where org_id=$1 limit 1', [orgId]))) await loadIntlTariff(orgId, read('india_post_intl_tariff.json').countries);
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

/** Old Amazon combo codes from the Amazon inventory playbook; a code later in the combo list replaces its entry. */
export const LEGACY_KIND = 'Old Amazon combo (books to confirm)';
export async function loadLegacySets(orgId: number, sets: { code: string; books: string[]; copies?: number; title_en?: string; kind?: string }[], source: 'legacy' | 'learned' = 'legacy') {
	for (const s of sets) {
		await q(`insert into book_sets (org_id, set_code, codes, volumes, copies, kind, title_en, source) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (org_id, set_code) do nothing`,
			[orgId, s.code.toUpperCase(), s.books, s.books.length, Math.max(1, s.copies || 1), s.kind || LEGACY_KIND, s.title_en || null, source]);
	}
	return sets.length;
}

/** ASIN → code ("772_D1" style seller SKUs keep the SKU; the code is the part before the first "_"), plus ASINs in the book links. */
export async function loadAsins(orgId: number, map: Record<string, string>, source = 'amazon master') {
	let n = 0;
	for (const [asin, sku] of Object.entries(map)) {
		const code = String(sku).replace(/^GITAPRESS_/i, '').split('_')[0].replace(/\s+[AB]$/, '').trim();
		if (!/^[A-Z0-9]{10}$/i.test(asin) || !code) continue;
		await q(`insert into asin_codes (org_id, asin, code, sku, source) values ($1,$2,$3,$4,$5) on conflict (org_id, asin) do update set code=excluded.code, sku=excluded.sku, source=excluded.source`, [orgId, asin.toUpperCase(), code.toUpperCase(), sku, source]);
		n++;
	}
	await q(`insert into asin_codes (org_id, asin, code, source)
	         select org_id, upper(substring(amazon_url from '/dp/([A-Za-z0-9]{10})')), code, 'book links' from book_titles
	          where org_id=$1 and amazon_url ~ '/dp/[A-Za-z0-9]{10}' on conflict (org_id, asin) do nothing`, [orgId]);
	return n;
}

/** Suchi Patra V8 (Oct 2026): size, pages and books per carton, only where the book list has none (an upload always wins). */
export async function fillFromSuchiV8(orgId: number) {
	const v8 = read('suchi_v8_sizes.json') as Record<string, [string | null, number | null, number | null]>;
	const codes = Object.keys(v8);
	await q(`update book_titles b set size_en = coalesce(b.size_en, v.size), pages = coalesce(b.pages, v.pages), carton = coalesce(b.carton, v.carton)
	           from (select * from unnest($2::text[], $3::text[], $4::int[], $5::int[]) as t(code, size, pages, carton)) v
	          where b.org_id=$1 and b.code = v.code and (b.size_en is null or b.pages is null or b.carton is null)`,
		[orgId, codes, codes.map((c) => v8[c][0]), codes.map((c) => v8[c][1]), codes.map((c) => v8[c][2])]);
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

export interface IntlTariffCountry { country: string; post?: string | null; slabs: [number, number | null, number, string | null][] }
/** The India Post international tariff by weight: replaces the whole table. */
export async function loadIntlTariff(orgId: number, countries: IntlTariffCountry[]) {
	const rows = countries.flatMap((c) => c.slabs.map((s) => ({ country: c.country, post_name: c.post || null, top_g: s[0], charge: s[1], packages: s[2] || 1, service: s[3] })));
	await q('delete from intl_tariff where org_id=$1', [orgId]);
	for (let i = 0; i < rows.length; i += 5000) {
		await q(`insert into intl_tariff (org_id, country, post_name, top_g, charge, packages, service)
		         select $1, x.country, x.post_name, x.top_g, x.charge, x.packages, x.service from jsonb_to_recordset($2::jsonb) as x(country text, post_name text, top_g int, charge numeric, packages int, service text)
		         on conflict do nothing`, [orgId, JSON.stringify(rows.slice(i, i + 5000))]);
	}
	return countries.length;
}

/** For tests and a fresh start. */
export const forgetLoaded = (orgId: number) => loaded.delete(orgId);
