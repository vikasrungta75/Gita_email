/**
 * Master data → Sets only (and Freight → International for the tariff): the data from the Gita Press operations skill, viewable and replaceable.
 *  - Sets and combos: "Combo books and individual codes.xlsx" (sheet Combo-Set list)
 *  - Price change log: "Price Change ….xlsx" (Date, Code No., Book Name, Previous Price, Current Price; any sheets)
 *  - Book weights: any sheet with a code column and a weight (g) column
 *  - India Post tariff: the tariff workbook (sheet "Air Parcel Rates": country, first 250 g, each further 250 g)
 *  - Book sizes and weights: a weight range per Suchi size; a book without its own weight is placed in it by pages
 */
import { HttpError, type Router } from '../http';
import { requireRole } from '../auth';
import { audit } from '../audit';
import { one, q } from '../db';
import { readTable } from '../xlsx';
import { normCode } from '../master/books';
import { ensureSkillData, loadAsins, loadIntlTariff, loadPriceChanges, loadSets, loadTariff } from '../master/skillData';
import { getMaster, refreshDocsFor } from '../master/values';
import { airParcelPostage, intlTariffFor, tariffCharge, tariffFor } from '../email/postage';
import { estimateGrams, pageSpans, saveSizeWeights, sizeWeights } from '../master/sizeWeights';

const bytesOf = (b: any) => {
	const data = String(b?.data || '').replace(/^data:[^,]*,/, '');
	if (!data) throw new HttpError(400, 'No file received');
	return new Uint8Array(Buffer.from(data, 'base64'));
};
const str = (v: unknown) => String(v ?? '').trim();
const findHeader = (rows: unknown[][], test: (h: string[]) => boolean) => {
	for (let i = 0; i < Math.min(rows.length, 15); i++) { const h = (rows[i] || []).map((c) => str(c).toLowerCase()); if (test(h)) return { i, h }; }
	return null;
};
/** Excel dates come as serial numbers or text. */
const toDate = (v: unknown): string | null => {
	if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
	const s = str(v);
	let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
	if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
	return null;
};
/** Each size with its range, the pages of its books in the book list, and what a typical (median) book weighs. */
async function sizesView(orgId: number) {
	const spans = await pageSpans(orgId);
	const known = new Map((await q<any>(`select initcap(size_en) as size, count(*) filter (where weight_g is not null)::int as weighed from book_titles where org_id=$1 and size_en is not null group by 1`, [orgId])).map((r) => [r.size, r.weighed]));
	return (await sizeWeights(orgId)).map((r) => {
		const sp = spans.get(r.size);
		return { ...r, span: sp || null, weighed: known.get(r.size) || 0, typical: sp?.median ? { pages: sp.median, grams: estimateGrams(r, sp.median, sp) } : null };
	});
}
const refreshReplies = async (orgId: number) => (await import('../email/enrich')).markAllForEnrich(orgId);

export function registerOps(r: Router) {
	/** Small counts shown beside the Settings and Master data menus: what is waiting for someone. */
	r.get('/api/nav/badges', async (ctx) => {
		requireRole(ctx.user, 'viewer');
		const orgId = ctx.user!.orgId;
		const [p, qn, mb, docs] = await Promise.all([
			one<any>(`select count(*)::int n from kb_proposals where org_id=$1 and status='pending'`, [orgId]),
			one<any>(`select count(*)::int n from conversations where org_id=$1 and not not_for_reply and reply_status in ('pending','ready') and jsonb_array_length(coalesce(open_questions,'[]'::jsonb)) > 0`, [orgId]),
			one<any>(`select count(*) filter (where status='error')::int errors from mailboxes where org_id=$1`, [orgId]),
			one<any>(`select count(*) filter (where data is null)::int missing from documents where org_id=$1`, [orgId]).catch(() => ({ missing: 0 })),
		]);
		return { kbProposals: p?.n || 0, openQuestions: qn?.n || 0, mailboxErrors: mb?.errors || 0, docsMissing: docs?.missing || 0 };
	});

	r.get('/api/master/ops', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const orgId = ctx.user!.orgId;
		await ensureSkillData(orgId);
		const f = await getMaster(orgId, 'freight');
		return {
			sets: await q<any>(`select set_code as code, kind, title_en, title_hi, codes, copies, source from book_sets where org_id=$1 order by source, (substring(set_code from '[0-9]+'))::int, set_code`, [orgId]),
			priceChanges: {
				...(await one<any>(`select count(*)::int as rows, count(distinct code)::int as codes, max(changed_on)::text as latest from price_changes where org_id=$1`, [orgId])),
				recent: await q<any>(`select code, changed_on::text as date, name, prev::float, cur::float from price_changes where org_id=$1 order by changed_on desc, code limit 25`, [orgId]),
			},
			weights: {
				...(await one<any>(`select count(*) filter (where weight_g is not null)::int as known, count(*)::int as books from book_titles where org_id=$1`, [orgId])),
				list: await q<any>(`select code, name, weight_g from book_titles where org_id=$1 and weight_g is not null order by (substring(code from '^[0-9]+'))::int nulls last limit 200`, [orgId]),
			},
			tariff: {
				countries: (await one<any>(`select count(distinct country)::int n from intl_tariff where org_id=$1`, [orgId])).n,
				bands: (await one<any>(`select count(*)::int n, max(top_g)::int as top from intl_tariff where org_id=$1`, [orgId])),
				notAvailable: (await q<any>(`select country from intl_tariff where org_id=$1 group by country having bool_and(charge is null) order by country`, [orgId])).map((r) => r.country),
				services: await q<any>(`select coalesce(service, 'Not available') as service, count(*)::int n from intl_tariff where org_id=$1 group by 1 order by 2 desc`, [orgId]),
				updated: (await one<any>(`select max(updated_at) as d from intl_tariff where org_id=$1`, [orgId])).d,
				oldCountries: (await one<any>(`select count(*)::int n from intl_postage where org_id=$1 and service='air_parcel'`, [orgId])).n,
			},
			abroad: { gstPct: f.intlGstPct ?? 18, tariffGstPct: f.intlTariffGstPct ?? 0, packingGrams: f.packingGrams ?? 200 },
			sizes: await sizesView(orgId),
			asins: await one<any>(`select count(*)::int as n, count(distinct code)::int as codes, count(*) filter (where source='book links')::int as from_links from asin_codes where org_id=$1`, [orgId]),
		};
	});
	r.put('/api/master/ops/sizes', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const orgId = ctx.user!.orgId;
		try { await saveSizeWeights(orgId, ctx.body?.rows, ctx.user!.id); } catch (e: any) { throw new HttpError(400, e.message); }
		await refreshReplies(orgId);
		refreshDocsFor(orgId, 'sizes');
		await audit(ctx, 'master.size_weights', 'organisation', orgId, { rows: (ctx.body?.rows || []).map((r: any) => `${r.size} ${r.from_g}-${r.to_g} g`) });
		return sizesView(orgId);
	});
	r.get('/api/master/ops/countries', async (ctx) => q(`select country, max(post_name) as post_name from intl_tariff where org_id=$1 group by country order by country`, [ctx.user!.orgId]));
	/** The postage calculator: a country and a weight → the India Post international tariff (the old air parcel rate if the country is missing). */
	r.get('/api/master/ops/postage', async (ctx) => {
		const orgId = ctx.user!.orgId;
		const grams = Number(ctx.query.get('grams'));
		if (!(grams > 0)) throw new HttpError(400, 'Give the weight in grams');
		const f = await getMaster(orgId, 'freight');
		const it = await intlTariffFor(orgId, ctx.query.get('country'));
		if (it) {
			const r = tariffCharge(it, grams);
			if (!r.available) return { country: it.country, grams, available: false, source: 'tariff' };
			const gstPct = Number(f.intlTariffGstPct ?? 0);
			const gst = Math.round(r.charge! * gstPct) / 100;
			return { country: it.country, post_name: it.post_name, grams, source: 'tariff', available: true, net: r.charge, gst, gstPct, total: Math.round((r.charge! + gst) * 100) / 100, packages: r.packages, services: r.services, shipments: r.shipments };
		}
		const t = await tariffFor(orgId, ctx.query.get('country'));
		if (!t) throw new HttpError(404, 'That country is not in the India Post tariff');
		return { country: t.country, grams, source: 'air_parcel', available: true, ...airParcelPostage(t, grams, Number(f.intlGstPct ?? 18)) };
	});
	/** The whole tariff for one country (every 100 g band), to look at or check. */
	r.get('/api/master/ops/tariff/:country', async (ctx) => {
		const it = await intlTariffFor(ctx.user!.orgId, decodeURIComponent(ctx.params.country));
		if (!it) throw new HttpError(404, 'That country is not in the India Post tariff');
		return it;
	});

	r.post('/api/master/ops/sets/upload', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const sheets = readTable(bytesOf(ctx.body), ctx.body?.fileName);
		const sheet = sheets.find((s) => /combo|set/i.test(s.name)) || sheets[0];
		const hd = findHeader(sheet.rows, (h) => h.some((x) => x.includes('book codes')));
		if (!hd) throw new HttpError(400, 'No "Book codes" column found: upload "Combo books and individual codes.xlsx"');
		const col = (name: string) => hd.h.findIndex((x) => x.includes(name));
		const [cType, cCb, cSuchi, cHi, cEn, cCopies, cBooks] = [col('type'), col('cb code'), col('suchi set code'), col('title (hindi)'), col('title (english)'), col('copies'), col('book codes')];
		const sets = sheet.rows.slice(hd.i + 1).map((row) => {
			const code = normCode(str(row[cCb]) || str(row[cSuchi]));
			const books = str(row[cBooks]).split(/[,\s]+/).map(normCode).filter(Boolean);
			return code && books.length ? { code, kind: str(row[cType]) || null, title_hi: str(row[cHi]) || null, title_en: str(row[cEn]) || null, books, copies: Math.max(1, Number(row[cCopies]) || 1) } : null;
		}).filter(Boolean) as any[];
		if (sets.length < 5) throw new HttpError(400, `Only ${sets.length} sets found: is this the right file?`);
		const n = await loadSets(ctx.user!.orgId, sets);
		await refreshReplies(ctx.user!.orgId);
		refreshDocsFor(ctx.user!.orgId, 'sets');
		await audit(ctx, 'master.sets_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, sets: n });
		return { sets: n };
	});

	r.post('/api/master/ops/price-changes/upload', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const rows: any[] = [];
		for (const sheet of readTable(bytesOf(ctx.body), ctx.body?.fileName)) {
			const hd = findHeader(sheet.rows, (h) => h.some((x) => x.startsWith('code')) && h.some((x) => x.includes('current')));
			if (!hd) continue;
			const ci = (t: (x: string) => boolean) => hd.h.findIndex(t);
			const [cDate, cCode, cName, cPrev, cCur] = [ci((x) => x.startsWith('date')), ci((x) => x.startsWith('code')), ci((x) => x.includes('name')), ci((x) => x.includes('previous')), ci((x) => x.includes('current'))];
			for (const row of sheet.rows.slice(hd.i + 1)) {
				const date = toDate(row[cDate]); const code = normCode(row[cCode]); const cur = Number(row[cCur]);
				if (date && code && cur > 0) rows.push({ date, code, name: str(row[cName]), prev: Number(row[cPrev]) || null, cur });
			}
		}
		if (!rows.length) throw new HttpError(400, 'No price changes found: the sheets need Date, Code No., Previous Price and Current Price columns');
		const n = await loadPriceChanges(ctx.user!.orgId, rows);
		await refreshReplies(ctx.user!.orgId);
		refreshDocsFor(ctx.user!.orgId, 'books');
		await audit(ctx, 'master.price_changes_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, rows: n });
		return { rows: n };
	});

	r.post('/api/master/ops/weights/upload', async (ctx) => {
		requireRole(ctx.user, 'manager');
		let n = 0;
		for (const sheet of readTable(bytesOf(ctx.body), ctx.body?.fileName)) {
			const hd = findHeader(sheet.rows, (h) => h.some((x) => x.includes('code')) && h.some((x) => x.includes('weight')));
			if (!hd) continue;
			const cCode = hd.h.findIndex((x) => x.includes('code')); const cW = hd.h.findIndex((x) => x.includes('weight'));
			const kg = /kg/.test(hd.h[cW]);
			for (const row of sheet.rows.slice(hd.i + 1)) {
				const code = normCode(row[cCode]); const w = Math.round(Number(row[cW]) * (kg ? 1000 : 1));
				if (code && w > 0 && w < 50000) n += (await q('update book_titles set weight_g=$3 where org_id=$1 and code=$2 returning code', [ctx.user!.orgId, code, w])).length;
			}
		}
		if (!n) throw new HttpError(400, 'No weights matched a book: the sheet needs a code column and a weight column (grams, or kg in the heading)');
		await refreshReplies(ctx.user!.orgId);
		await audit(ctx, 'master.weights_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, books: n });
		return { books: n };
	});
	r.put('/api/master/ops/weights/:code', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const w = ctx.body?.weight === null || ctx.body?.weight === '' ? null : Math.round(Number(ctx.body?.weight));
		if (w !== null && !(w > 0 && w < 50000)) throw new HttpError(400, 'Weight in grams, e.g. 450');
		const r2 = await q('update book_titles set weight_g=$3 where org_id=$1 and code=$2 returning code', [ctx.user!.orgId, normCode(ctx.params.code), w]);
		if (!r2.length) throw new HttpError(404, 'No book with that code');
		await audit(ctx, 'master.weight', 'book', 0, { code: ctx.params.code, weight: w });
		return { code: normCode(ctx.params.code), weight_g: w };
	});

	/** Amazon ASINs → codes: any sheet with an ASIN column and a code or SKU column (e.g. the ASIN master workbook). */
	r.post('/api/master/ops/asins/upload', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const map: Record<string, string> = {};
		for (const sheet of readTable(bytesOf(ctx.body), ctx.body?.fileName)) {
			const hd = findHeader(sheet.rows, (h) => h.some((x) => x === 'asin' || x.startsWith('asin')) && h.some((x) => /code|sku/.test(x)));
			if (!hd) continue;
			const cA = hd.h.findIndex((x) => x === 'asin' || x.startsWith('asin'));
			const cC = hd.h.findIndex((x, i) => i !== cA && /code|sku/.test(x));
			for (const row of sheet.rows.slice(hd.i + 1)) {
				const a = str(row[cA]).toUpperCase(); const c = str(row[cC]).replace(/\.0+$/, '');
				if (/^[A-Z0-9]{10}$/.test(a) && c) map[a] = c;
			}
		}
		if (!Object.keys(map).length) throw new HttpError(400, 'No ASINs found: the sheet needs an ASIN column and a code or SKU column');
		const n = await loadAsins(ctx.user!.orgId, map, 'upload');
		await audit(ctx, 'master.asins_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, asins: n });
		return { asins: n };
	});

	r.post('/api/master/ops/tariff/upload', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const sheets = readTable(bytesOf(ctx.body), ctx.body?.fileName);
		// the India Post international tariff by weight: Country | India Post name | Total weight slab (g) | Weights covered | Delivery charge to add | Number of packages | Type of service
		for (const sheet of sheets) {
			const hd = findHeader(sheet.rows, (h) => h.some((x) => x === 'country') && h.some((x) => x.includes('weight slab') || x.includes('top of band')) && h.some((x) => x.includes('charge')));
			if (!hd) continue;
			const ci = (t: (x: string) => boolean) => hd.h.findIndex(t);
			const [cC, cP, cT, cCh, cPk, cS] = [ci((x) => x === 'country'), ci((x) => x.includes('india post')), ci((x) => x.includes('weight slab') || x.includes('top of band')), ci((x) => x.includes('charge')), ci((x) => x.includes('packages')), ci((x) => x.includes('service'))];
			const by = new Map<string, { country: string; post: string | null; slabs: [number, number | null, number, string | null][] }>();
			for (const row of sheet.rows.slice(hd.i + 1)) {
				const country = str(row[cC]); const top = Math.round(Number(row[cT]));
				if (!country || !(top > 0)) continue;
				const ch = Number(row[cCh]);
				const e = by.get(country) || { country, post: cP >= 0 ? str(row[cP]) || null : null, slabs: [] };
				e.slabs.push([top, Number.isFinite(ch) && ch > 0 ? ch : null, Math.max(1, Math.round(Number(row[cPk])) || 1), cS >= 0 ? str(row[cS]) || null : null]);
				by.set(country, e);
			}
			const countries = [...by.values()].map((c) => ({ ...c, slabs: c.slabs.sort((a, b) => a[0] - b[0]) }));
			if (countries.length < 20) throw new HttpError(400, `Only ${countries.length} countries found: is this the India Post international tariff?`);
			const n = await loadIntlTariff(ctx.user!.orgId, countries);
			await refreshReplies(ctx.user!.orgId);
			refreshDocsFor(ctx.user!.orgId, 'tariff');
			await audit(ctx, 'master.intl_tariff_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, countries: n, bands: countries.reduce((a, c) => a + c.slabs.length, 0) });
			return { countries: n, bands: countries.reduce((a, c) => a + c.slabs.length, 0), format: 'by weight' };
		}
		// the older air parcel sheet: Country | First 250 g | Each additional 250 g
		const sheet = sheets.find((s) => /air parcel/i.test(s.name)) || sheets[0];
		const hd = findHeader(sheet.rows, (h) => h.some((x) => x.includes('country')) && h.some((x) => x.includes('first')));
		if (!hd) throw new HttpError(400, 'Upload the India Post international tariff (Country, Total weight slab, Delivery charge to add, Number of packages, Type of service) or the air parcel sheet (Country, First 250 g, Each additional 250 g)');
		const [cC, cF, cA] = [hd.h.findIndex((x) => x.includes('country')), hd.h.findIndex((x) => x.includes('first')), hd.h.findIndex((x) => x.includes('additional'))];
		const rows = sheet.rows.slice(hd.i + 1).map((row) => ({ country: str(row[cC]), first: Number(row[cF]), additional: Number(row[cA]) })).filter((x) => x.country && x.first > 0 && x.additional > 0);
		const uniq = [...new Map(rows.map((x) => [x.country.toLowerCase(), x])).values()];
		if (uniq.length < 20) throw new HttpError(400, `Only ${uniq.length} countries found: is this the India Post air parcel tariff?`);
		const n = await loadTariff(ctx.user!.orgId, uniq);
		await refreshReplies(ctx.user!.orgId);
		refreshDocsFor(ctx.user!.orgId, 'tariff');
		await audit(ctx, 'master.tariff_uploaded', 'organisation', ctx.user!.orgId, { fileName: ctx.body?.fileName, countries: n });
		return { countries: n, format: 'air parcel' };
	});
}
