/**
 * Postage abroad. Since December 2026 Gita Mail uses the India Post international tariff by weight
 * (International_Postal_Tariff.xlsx): for every country and every 100 g band up to 100 kg, the delivery charge to add,
 * the number of packages and the service (ITPS, EMS or Air Parcel). A parcel heavier than the table goes as more
 * than one shipment of the heaviest band. A country marked "Not available" (Pakistan) cannot be quoted.
 *
 * The older tariff below (air parcel, per 250 g, plus GST) is kept only for countries missing from the new table.
 *
 * India Post international air parcel postage (from the Gita Press operations skill: indiapost.gov.in tariff, the
 * same as Post Office Regulations 2024, Schedule III Table VI). Rates are per destination country, per 250 g:
 * postage = first 250 g + each further 250 g or part. GST (18%) is added. A parcel can weigh at most 20 kg, so a
 * heavier order goes as several parcels.
 */
import { q } from '../db';

export const SLAB_G = 250;
export const MAX_PARCEL_G = 20000;

// how readers and Claude write countries → the names in the tariff
const ALIASES: Record<string, string> = {
	usa: 'United States of America', us: 'United States of America', 'united states': 'United States of America', america: 'United States of America',
	uk: 'Great Britain', 'united kingdom': 'Great Britain', england: 'Great Britain', britain: 'Great Britain', scotland: 'Great Britain', wales: 'Great Britain',
	uae: 'United Arab Emirates', dubai: 'United Arab Emirates', 'abu dhabi': 'United Arab Emirates', 'south korea': 'Korea (Republic)', korea: 'Korea (Republic)',
	russia: 'Russian Federation', holland: 'Netherlands', tanzania: 'Tanzania (United Republic)', 'hongkong': 'Hong Kong',
};
// countries readers name in emails (a short list: tariff names like Jordan or Georgia are also people's names)
const NAMED: [RegExp, string][] = [
	[/\b(usa|u\.s\.a\.?|united states|america)\b/i, 'USA'], [/\b(uk|u\.k\.|united kingdom|england|britain|london|scotland)\b/i, 'UK'],
	[/\b(uae|dubai|abu dhabi|sharjah)\b/i, 'UAE'], [/\bcanada\b/i, 'Canada'], [/\baustralia\b/i, 'Australia'], [/\bnew zealand\b/i, 'New Zealand'],
	[/\bnepal\b/i, 'Nepal'], [/\bsingapore\b/i, 'Singapore'], [/\bmalaysia\b/i, 'Malaysia'], [/\bgermany\b/i, 'Germany'], [/\bfrance\b/i, 'France'],
	[/\bnetherlands|holland\b/i, 'Netherlands'], [/\bsouth africa\b/i, 'South Africa'], [/\bmauritius\b/i, 'Mauritius'], [/\bfiji\b/i, 'Fiji'],
	[/\bsri lanka\b/i, 'Sri Lanka'], [/\bbangladesh\b/i, 'Bangladesh'], [/\bqatar\b/i, 'Qatar'], [/\bkuwait\b/i, 'Kuwait'], [/\boman\b/i, 'Oman'],
	[/\bbahrain\b/i, 'Bahrain'], [/\bsaudi\b/i, 'Saudi Arabia'], [/\bkenya\b/i, 'Kenya'], [/\bjapan\b/i, 'Japan'], [/\bhong ?kong\b/i, 'Hong Kong'],
	[/\bthailand\b/i, 'Thailand'], [/\bitaly\b/i, 'Italy'], [/\bireland\b/i, 'Ireland'], [/\bswitzerland\b/i, 'Switzerland'], [/\btrinidad\b/i, 'Trinidad and Tobago'],
	[/\bguyana\b/i, 'Guyana'], [/\bsuriname\b/i, 'Suriname'],
];
/** The country a reader names in an email, if one of the common ones; null when none or more than one. */
export function countryInText(text: string): string | null {
	const found = new Set(NAMED.filter(([re]) => re.test(text)).map(([, c]) => c));
	return found.size === 1 ? [...found][0] : null;
}
export const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();

export async function tariffFor(orgId: number, country: string | null | undefined, service = 'air_parcel') {
	if (!country) return null;
	const rows = await q<any>('select country, first_slab::float as first, additional_slab::float as additional, slab_g from intl_postage where org_id=$1 and service=$2', [orgId, service]);
	const want = norm(ALIASES[norm(country)] || country);
	return rows.find((r) => norm(r.country) === want) || rows.find((r) => norm(r.country).startsWith(want) || want.startsWith(norm(r.country))) || null;
}

/** Postage for a weight, split into parcels of at most 20 kg; before and after GST. */
export function airParcelPostage(t: { first: number; additional: number; slab_g?: number }, grams: number, gstPct: number) {
	const slab = t.slab_g || SLAB_G;
	const parcels: number[] = [];
	let left = Math.max(1, Math.round(grams));
	while (left > 0) { const w = Math.min(left, MAX_PARCEL_G); parcels.push(w); left -= w; }
	const one = (w: number) => t.first + t.additional * Math.max(0, Math.ceil((w - slab) / slab));
	const net = parcels.reduce((a, w) => a + one(w), 0);
	const gst = Math.round(net * gstPct) / 100;
	return { parcels: parcels.length, net, gst, total: Math.round((net + gst) * 100) / 100 };
}

// ── The India Post international tariff by weight (100 g bands) ─────────────────────────────────────────────
export interface TariffBand { top_g: number; charge: number | null; packages: number; service: string | null }
export interface IntlTariff { country: string; post_name: string | null; bands: TariffBand[] }

/** The tariff for a country, found by the name in the sheet, the India Post name, or a common name (USA, UK, UAE …). */
export async function intlTariffFor(orgId: number, country: string | null | undefined): Promise<IntlTariff | null> {
	if (!country) return null;
	const names = await q<any>('select distinct country, post_name from intl_tariff where org_id=$1', [orgId]);
	const w = norm(country), a = norm(ALIASES[w] || country);
	const hit = names.find((r) => [w, a].includes(norm(r.country)) || [w, a].includes(norm(r.post_name || '')))
		|| names.find((r) => norm(r.country).startsWith(w) || norm(r.post_name || '').startsWith(w));
	if (!hit) return null;
	const bands = await q<any>('select top_g, charge::float as charge, packages, service from intl_tariff where org_id=$1 and country=$2 order by top_g', [orgId, hit.country]);
	return bands.length ? { country: hit.country, post_name: hit.post_name, bands } : null;
}

export interface TariffCharge { grams: number; charge: number | null; shipments: { grams: number; band: number; charge: number | null; packages: number; service: string | null }[]; packages: number; services: string[]; available: boolean }
/** The charge for a weight: the smallest band at or above it; above the top band, several shipments of the top band and the rest. */
export function tariffCharge(t: IntlTariff, grams: number): TariffCharge {
	const max = t.bands[t.bands.length - 1].top_g;
	const parts: number[] = [];
	let left = Math.max(1, Math.round(grams));
	while (left > 0) { const w = Math.min(left, max); parts.push(w); left -= w; }
	const shipments = parts.map((w) => { const b = t.bands.find((x) => x.top_g >= w)!; return { grams: w, band: b.top_g, charge: b.charge, packages: b.packages, service: b.service }; });
	const available = shipments.every((s) => s.charge !== null);
	return {
		grams: Math.round(grams), shipments, available,
		charge: available ? Math.round(shipments.reduce((a, s) => a + (s.charge || 0), 0) * 100) / 100 : null,
		packages: shipments.reduce((a, s) => a + s.packages, 0), services: [...new Set(shipments.map((s) => s.service).filter(Boolean) as string[])],
	};
}
