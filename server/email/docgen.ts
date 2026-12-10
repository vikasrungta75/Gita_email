/**
 * The four standard documents, made by Gita Mail from Master data in the Gita Press style (logo, maroon heading in
 * Hindi and English, head office address, page numbers, the date the figures are from):
 *   Payment information   — bank details, UPI with the payment QR, what to send after paying
 *   Branch details        — the head office and every branch: address (English and Hindi), phone, email
 *   Discount structure    — discount slabs on bulk orders, postage slabs, free postage, international shipping
 *   Book list with prices — every book in the book list: code, title in English and Hindi, size, price
 *
 * They are kept in Master data → Documents like an uploaded PDF. A document made here is made again by itself when its
 * Master data changes (and every week); an uploaded PDF is never replaced unless someone chooses "Make from Master data".
 */
import { sizeWeights } from '../master/sizeWeights';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { q } from '../db';
import { getOrg } from '../settings';
import { getMaster, bankQr } from '../master/values';
import { branches as branchList, HEAD_OFFICE, WEBSITE } from '../branding';
import { GITAPRESS_LOGO_PNG_BASE64 } from '../assets';
import { ensureStandardDocuments } from './documents';
import { effectivePrices } from '../master/effectivePrice';
import { ensureSkillData } from '../master/skillData';

const FONT = path.resolve('server/static/fonts/NotoSansDevanagari-Regular.ttf');
const BOLD = path.resolve('server/static/fonts/NotoSansDevanagari-Bold.ttf');
const MAROON = '#7a1f1f', SAFFRON = '#d9822b', CREAM = '#f6eee3', INK = '#1f1f1f', GREY = '#5f5a55';
const inr = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

export const GENERATABLE = ['payment', 'branches', 'discount', 'booklist'] as const;
export type DocKey = (typeof GENERATABLE)[number];
const TITLES: Record<DocKey, { en: string; hi: string; file: string }> = {
	payment: { en: 'Payment information', hi: 'भुगतान की जानकारी', file: 'Gita Press - Payment information.pdf' },
	branches: { en: 'Branch details', hi: 'शाखाओं का विवरण', file: 'Gita Press - Branch details.pdf' },
	discount: { en: 'Discount structure and postage', hi: 'छूट एवं डाक व्यय', file: 'Gita Press - Discount structure.pdf' },
	booklist: { en: 'Book list with prices', hi: 'पुस्तक सूची एवं मूल्य', file: 'Gita Press - Book list with prices.pdf' },
};

/** A Gita Press page: header, footer, and helpers for headings, paragraphs and tables. */
function gitaPressDoc(title: { en: string; hi: string }, asOf: string) {
	const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 56, left: 42, right: 42 }, bufferPages: true, info: { Title: `Gita Press — ${title.en}`, Author: 'Gita Press, Gorakhpur' } });
	const chunks: Buffer[] = [];
	doc.on('data', (c) => chunks.push(c));
	const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
	const hasFont = fs.existsSync(FONT);
	if (hasFont) { doc.registerFont('body', FONT); doc.registerFont('bold', BOLD); }
	const f = (bold = false) => doc.font(hasFont ? (bold ? 'bold' : 'body') : bold ? 'Helvetica-Bold' : 'Helvetica');
	const L = 42, W = doc.page.width - 84, BOTTOM = () => doc.page.height - 64;
	const header = (first: boolean) => {
		try { doc.image(Buffer.from(GITAPRESS_LOGO_PNG_BASE64, 'base64'), L, 34, { width: first ? 56 : 34 }); } catch { /* no logo */ }
		const x = L + (first ? 68 : 44);
		f(true).fontSize(first ? 18 : 11).fillColor(MAROON).text('गीताप्रेस, गोरखपुर', x, first ? 34 : 36, { lineBreak: false });
		f(true).fontSize(first ? 12 : 8.5).fillColor(MAROON).text('Gita Press, Gorakhpur', x, first ? 60 : 52, { lineBreak: false });
		if (first) {
			f().fontSize(8).fillColor(GREY).text(HEAD_OFFICE.address, x, 77, { width: W - 68, lineBreak: false });
			f().fontSize(8).fillColor(GREY).text(`${HEAD_OFFICE.email} · ${WEBSITE.replace(/^https:\/\//, '')}`, x, 88, { width: W - 68, lineBreak: false });
		}
		const y = first ? 104 : 64;
		doc.moveTo(L, y).lineTo(L + W, y).lineWidth(2).strokeColor(SAFFRON).stroke();
		doc.moveTo(L, y + 3).lineTo(L + W, y + 3).lineWidth(0.6).strokeColor(MAROON).stroke();
		if (first) {
			f(true).fontSize(16).fillColor(INK).text(title.hi, L, y + 14, { width: W, align: 'center' });
			f(true).fontSize(12.5).fillColor(INK).text(title.en, L, doc.y, { width: W, align: 'center' });
			f().fontSize(8.5).fillColor(GREY).text(`As on / दिनांक: ${asOf}`, L, doc.y + 2, { width: W, align: 'center' });
			doc.y += 12;
		} else doc.y = y + 14;
	};
	header(true);
	doc.on('pageAdded', () => header(false));
	const need = (h: number) => { if (doc.y + h > BOTTOM()) doc.addPage(); };
	const api = {
		doc, f, L, W,
		heading(hi: string, en: string) {
			need(48);
			doc.y += 6;
			f(true).fontSize(12).fillColor(MAROON).text(`${hi}  /  ${en}`, L, doc.y, { width: W });
			doc.moveTo(L, doc.y + 2).lineTo(L + 160, doc.y + 2).lineWidth(1).strokeColor(SAFFRON).stroke();
			doc.y += 8;
		},
		para(text: string, o: { size?: number; color?: string; bold?: boolean } = {}) {
			f(o.bold).fontSize(o.size || 9.5).fillColor(o.color || INK);
			need(doc.heightOfString(text, { width: W }) + 4);
			doc.text(text, L, doc.y, { width: W });
			doc.y += 3;
		},
		/** key/value lines, e.g. bank details */
		pairs(rows: [string, string][], keyW = 170, valueW = W - 170) {
			for (const [k, v] of rows) {
				f().fontSize(9.5);
				const h = Math.max(doc.heightOfString(k, { width: keyW - 8 }), doc.heightOfString(v, { width: valueW })) + 6;
				need(h);
				const y = doc.y;
				f().fontSize(9.5).fillColor(GREY).text(k, L, y, { width: keyW - 8 });
				f(true).fontSize(9.5).fillColor(INK).text(v, L + keyW, y, { width: valueW });
				doc.y = y + h;
			}
		},
		table(cols: { h: string; w: number; right?: boolean }[], rows: string[][], o: { size?: number; zebra?: boolean } = {}) {
			const size = o.size || 9;
			const total = cols.reduce((a, c) => a + c.w, 0);
			const ws = cols.map((c) => (c.w / total) * W);
			const draw = (cells: string[], bold: boolean, fill?: string) => {
				f(bold).fontSize(size);
				const h = Math.max(...cells.map((c, i) => doc.heightOfString(c || ' ', { width: ws[i] - 8 }))) + 7;
				if (doc.y + h > BOTTOM()) { doc.addPage(); if (!bold) draw(cols.map((c) => c.h), true, CREAM); }
				const y = doc.y;
				if (fill) doc.rect(L, y, W, h).fill(fill);
				let x = L;
				cells.forEach((c, i) => { f(bold).fontSize(size).fillColor(bold ? MAROON : INK).text(c || '', x + 4, y + 3.5, { width: ws[i] - 8, align: cols[i].right ? 'right' : 'left' }); x += ws[i]; });
				doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.4).strokeColor('#ddd2c4').stroke();
				doc.y = y + h;
			};
			need(40);
			draw(cols.map((c) => c.h), true, CREAM);
			rows.forEach((r, i) => draw(r, false, o.zebra && i % 2 ? '#fbf7f1' : undefined));
			doc.y += 6;
		},
		async finish(): Promise<Buffer> {
			const range = doc.bufferedPageRange();
			for (let i = range.start; i < range.start + range.count; i++) {
				doc.switchToPage(i);
				const y = doc.page.height - 40;
				doc.moveTo(L, y - 6).lineTo(L + W, y - 6).lineWidth(0.5).strokeColor(SAFFRON).stroke();
				// writing in the bottom margin must not add a page
				const m = doc.page.margins.bottom; doc.page.margins.bottom = 0;
				f().fontSize(7.5).fillColor(GREY).text(`Gita Press, Gorakhpur · ${WEBSITE.replace(/^https:\/\//, '')} · ${title.en} · as on ${asOf}`, L, y, { width: W - 80, lineBreak: false });
				f().fontSize(7.5).fillColor(GREY).text(`${i - range.start + 1} / ${range.count}`, L + W - 70, y, { width: 70, align: 'right', lineBreak: false });
				doc.page.margins.bottom = m;
			}
			doc.end();
			return done;
		},
	};
	return api;
}

const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** Make one standard document from Master data. */
export async function makeStandardPdf(orgId: number, key: DocKey): Promise<Buffer> {
	await ensureSkillData(orgId);
	const t = TITLES[key];
	const p = gitaPressDoc(t, today());
	if (key === 'payment') {
		const bank = await getMaster(orgId, 'bank');
		const qr = await bankQr(orgId);
		p.heading('बैंक द्वारा भुगतान', 'Payment by bank transfer');
		const top = p.doc.y;
		p.pairs([
			['Beneficiary / लाभार्थी', `${bank.beneficiary}${bank.beneficiaryNote ? ` (${bank.beneficiaryNote})` : ''}`], ['Account no. / खाता संख्या', bank.account],
			['Bank / बैंक', bank.bank], ['Branch / शाखा', bank.branch], ['IFSC', bank.ifsc], ...(bank.swift ? [['SWIFT / BIC (from abroad / विदेश से)', bank.swift] as [string, string]] : []),
		], 170, qr ? p.W - 170 - 130 : p.W - 170);
		if (bank.upi || qr) {
			if (qr) { try { p.doc.image(qr.bytes, p.L + p.W - 120, top, { width: 120 }); } catch { /* bad image */ } p.doc.y = Math.max(p.doc.y, top + 128); }
			p.heading('यूपीआई द्वारा भुगतान', 'Payment by UPI');
			if (bank.upi) p.pairs([['UPI ID', bank.upi]]);
			if (qr) p.para('Scan the QR code above with any UPI app. / ऊपर दिए गए क्यूआर कोड को किसी भी यूपीआई ऐप से स्कैन करें।', { size: 9, color: GREY });
		}
		if (bank.afterPaying?.length) {
			p.heading('भुगतान के बाद कृपया भेजें', 'After paying, please send');
			for (const a of bank.afterPaying) p.para(`•  ${a}`);
		}
		p.para('Payments are accepted only into the account above. Gita Press never asks for payment into a personal account. / भुगतान केवल ऊपर दिए गए खाते में ही स्वीकार किया जाता है।', { size: 8.5, color: GREY });
	}
	if (key === 'branches') {
		const org = await getOrg(orgId);
		const all = [HEAD_OFFICE, ...branchList(org.settings as any)];
		p.para('Books are available at the head office and at these branches of Gita Press. / गीताप्रेस की पुस्तकें प्रधान कार्यालय एवं निम्न शाखाओं पर उपलब्ध हैं।', { size: 9, color: GREY });
		p.table([{ h: 'City / शहर', w: 15 }, { h: 'Address / पता', w: 47 }, { h: 'Phone / फ़ोन', w: 18 }, { h: 'Email / ईमेल', w: 23 }],
			all.map((b) => [`${b.city}${b === HEAD_OFFICE ? '\n(Head office / प्रधान कार्यालय)' : ''}\n${b.state || ''}`, `${b.address}${b.address_hi ? `\n${b.address_hi}` : ''}`, b.phone || '–', b.email || '–']), { size: 8.5, zebra: true });
	}
	if (key === 'discount') {
		const d = await getMaster(orgId, 'discount');
		const fr = await getMaster(orgId, 'freight');
		p.heading('थोक ऑर्डर पर छूट', 'Discount on bulk orders');
		if (d.effectiveFrom) p.para(`Effective from / प्रभावी तिथि: ${/^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom) ? new Date(d.effectiveFrom).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : d.effectiveFrom}`, { size: 9, color: GREY });
		p.table([{ h: 'Book value (before discount) / पुस्तकों का मूल्य', w: 60 }, { h: 'Discount / छूट', w: 40, right: true }],
			d.slabs.map((s) => [`${inr(s.from)}${s.to ? ` – ${inr(s.to)}` : ' and above / एवं अधिक'}`, `${s.pct}%${s.extraPct ? ` + ${s.extraPct}% on the net / शेष पर` : ''}`]));
		p.heading('डाक व्यय (भारत में)', 'Postage within India');
		let from = 0;
		p.table([{ h: 'Book value / पुस्तकों का मूल्य', w: 60 }, { h: 'Postage / डाक व्यय', w: 40, right: true }], [
			...fr.slabs.map((s) => { const r = [`${inr(from ? from + 1 : 0)} – ${inr(s.to)}`, inr(s.postage)]; from = s.to; return r; }),
			...(fr.freeAbove !== null ? [[`Above / ${inr(fr.freeAbove)} से अधिक${fr.freeTo ? ` – below / ${inr(fr.freeTo)} से कम` : ''}`, 'Free / निःशुल्क']] : []),
			...(fr.freeTo ? [[`${inr(fr.freeTo)} and above / एवं अधिक`, 'At actual cost / वास्तविक']] : []),
			...(fr.actualsWithDiscount !== false ? [['Any order with a discount / छूट वाले सभी ऑर्डर', 'At actual cost / वास्तविक']] : []),
		]);
		if (fr.note) p.para(fr.note, { size: 9, color: GREY });
		// abroad: the India Post international tariff by weight, for the countries readers write from most
		const want = ['USA', 'United Kingdom', 'Canada', 'Australia', 'New Zealand', 'UAE', 'Singapore', 'Nepal', 'Mauritius', 'South Africa', 'Germany', 'Netherlands', 'Fiji', 'Trinidad and Tobago', 'Guyana', 'Suriname'];
		const bands = await q<any>(`select country, top_g, charge::float as charge, service from intl_tariff where org_id=$1 and country = any($2::text[]) and top_g in (500, 1000, 2000, 5000, 10000) order by country, top_g`, [orgId, want]);
		const tariff = want.filter((c) => bands.some((b) => b.country === c)).map((c) => ({ country: c, at: (g: number) => bands.find((b) => b.country === c && b.top_g === g) }));
		if (tariff.length) {
			const gst = Number(fr.intlTariffGstPct ?? 0);
			const cell = (b: any) => (!b || b.charge === null ? 'n/a' : `${inr(Math.round(b.charge * (1 + gst / 100)))}${b.service ? `\n${b.service}` : ''}`);
			p.heading('विदेश भेजने का डाक व्यय', 'Postage abroad (India Post)');
			p.para(`Books are sent abroad only from Gorakhpur, by India Post. Postage depends on the country and the weight of the parcel (India Post international tariff, in 100 g steps; ITPS, Air Parcel or EMS by weight)${gst ? `, and ${gst}% GST is added` : ''}. With any discount on books, postage within India is extra at actual cost; abroad it is always this India Post charge. / विदेश में पुस्तकें केवल गोरखपुर से इंडिया पोस्ट द्वारा भेजी जाती हैं।`, { size: 9, color: GREY });
			p.table([{ h: 'Country / देश', w: 30 }, { h: 'up to 500 g', w: 14, right: true }, { h: '1 kg', w: 14, right: true }, { h: '2 kg', w: 14, right: true }, { h: '5 kg', w: 14, right: true }, { h: '10 kg', w: 14, right: true }],
				tariff.map((x) => [x.country, cell(x.at(500)), cell(x.at(1000)), cell(x.at(2000)), cell(x.at(5000)), cell(x.at(10000))]), { size: 8 });
			p.para('Rates for every other country and weight are in the same India Post tariff; please write to us with your country and the books you need.', { size: 8.5, color: GREY });
			// what a book of each size weighs, so a reader can work out the parcel
			const sizes = (await sizeWeights(orgId)).filter((x) => x.from_g && x.to_g);
			if (sizes.length) {
				const g = (n: number) => (n >= 1000 ? `${(n / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : `${n} g`);
				p.heading('पुस्तकों का अनुमानित भार', 'Approximate weight of a book, by size');
				p.table([{ h: 'Size / आकार', w: 40 }, { h: 'Weight of one book / एक पुस्तक का भार', w: 60 }],
					sizes.map((x) => [`${x.size}${x.size_hi ? ` / ${x.size_hi}` : ''}`, x.from_g === x.to_g ? `about ${g(x.from_g)}` : `${g(x.from_g)} – ${g(x.to_g)} (more pages, heavier)`]), { size: 8.5 });
				p.para('The postage in our reply is worked out from these weights and confirmed when the parcel is weighed at dispatch. / डाक व्यय भेजते समय पार्सल तौलकर पक्का किया जाता है।', { size: 8.5, color: GREY });
			}
		} else if (fr.international) { p.heading('विदेश भेजने का खर्च', 'Shipping abroad'); p.para(fr.international); }
		p.para('Prices are as in the Gita Press book list. Discount and postage are worked out on the value of the books. / मूल्य गीताप्रेस पुस्तक सूची के अनुसार हैं।', { size: 8.5, color: GREY });
	}
	if (key === 'booklist') {
		const rows = await q<any>(`select code, name, coalesce(hindi_title, case when suchi_title ~ '[ऀ-ॿ]' then suchi_title end) as hindi, size_en
		   from book_titles where org_id=$1 and coalesce(status,'') not in ('discontinued','inactive') and (in_suchi or suchi_price is not null or mrp is not null)
		   order by (substring(code from '^[0-9]+'))::int nulls last, code`, [orgId]);
		// the current price: the latest price change, then the Suchi, then the price list
		const prices = await effectivePrices(orgId, rows.map((r) => r.code));
		for (const r of rows) r.price = prices.get(r.code)?.price ?? null;
		rows.splice(0, rows.length, ...rows.filter((r) => r.price !== null));
		p.para(`${rows.length} books. Order by code: write the code and the number of copies. / कोड एवं प्रतियों की संख्या लिखकर मँगाएँ।`, { size: 9, color: GREY });
		p.table([{ h: 'Code / कोड', w: 9 }, { h: 'Book / पुस्तक', w: 39 }, { h: 'पुस्तक (हिन्दी)', w: 32 }, { h: 'Size', w: 8 }, { h: 'Price / मूल्य', w: 12, right: true }],
			rows.map((r) => [r.code, r.name || '', r.hindi || '', r.size_en || '', inr(r.price)]), { size: 7.8, zebra: true });
		// sets and combos, priced as their books
		const sets = await q<any>(`select set_code, title_en, title_hi, codes, copies from book_sets where org_id=$1 and source='combo' order by (substring(set_code from '[0-9]+'))::int, set_code`, [orgId]);
		if (sets.length) {
			const sp = await effectivePrices(orgId, sets.flatMap((x) => [x.set_code, ...x.codes]));
			p.heading('सेट एवं कॉम्बो', 'Sets and combos');
			p.table([{ h: 'Code / कोड', w: 9 }, { h: 'Set / सेट', w: 45 }, { h: 'Books / पुस्तकें', w: 32 }, { h: 'Price / मूल्य', w: 14, right: true }],
				sets.map((x) => {
					const own = sp.get(x.set_code)?.price;
					const sum = x.codes.every((c: string) => sp.has(c)) ? x.codes.reduce((a: number, c: string) => a + sp.get(c)!.price * (x.copies || 1), 0) : null;
					return [x.set_code, `${x.title_en || ''}${x.title_hi ? `\n${x.title_hi}` : ''}`, x.copies > 1 ? `${x.copies} × ${x.codes[0]}` : x.codes.join(', '), inr(own ?? sum)];
				}), { size: 7.8, zebra: true });
		}
		p.para('Prices may change; the price at the time of the order applies. Postage extra as per the postage table. / मूल्य परिवर्तनीय हैं।', { size: 8.5, color: GREY });
	}
	return p.finish();
}

/** Make a standard document and store it in Master data → Documents (replaces its PDF). */
export async function generateDocument(orgId: number, key: DocKey, by = 'Gita Mail') {
	await ensureStandardDocuments(orgId);
	const pdf = await makeStandardPdf(orgId, key);
	await q(`update documents set filename=$3, mime='application/pdf', size=$4, data=$5, generated=true, generated_at=now(), updated_at=now(), updated_by=$6 where org_id=$1 and key=$2`,
		[orgId, key, TITLES[key].file, pdf.length, pdf, by]);
	return { key, size: pdf.length };
}

/** Make again the documents Gita Mail made itself (after Master data changes, and weekly). Uploaded PDFs stay. */
export async function refreshGenerated(orgId: number, keys: DocKey[] = [...GENERATABLE]) {
	const made = await q<any>(`select key from documents where org_id=$1 and generated and key = any($2::text[])`, [orgId, keys]);
	for (const r of made) await generateDocument(orgId, r.key as DocKey).catch((e) => console.error('[documents]', r.key, e.message));
	return made.length;
}

/** Which documents a Master data key feeds. */
export const DOCS_FOR_MASTER: Record<string, DocKey[]> = { bank: ['payment'], bank_qr: ['payment'], discount: ['discount'], freight: ['discount'], branches: ['branches'], books: ['booklist'], sets: ['booklist'], tariff: ['discount'], sizes: ['discount'] };

/** On first use, make the documents that have no PDF yet (nobody has uploaded one). */
export async function generateMissing(orgId: number) {
	await ensureStandardDocuments(orgId);
	// only documents never made before: one whose PDF someone deleted stays empty until they choose to make it
	const empty = await q<any>(`select key from documents where org_id=$1 and key = any($2::text[]) and data is null and generated_at is null`, [orgId, [...GENERATABLE]]);
	for (const r of empty) await generateDocument(orgId, r.key as DocKey).catch((e) => console.error('[documents]', r.key, e.message));
	return empty.length;
}

export const isDocKey = (k: unknown): k is DocKey => (GENERATABLE as readonly string[]).includes(String(k));

/** Once a day: documents Gita Mail made are made again (the book list, prices and branches may have changed). */
export async function refreshStaleDocs(orgId: number) {
	const stale = await q<any>(`select key from documents where org_id=$1 and generated and (generated_at is null or generated_at < now() - interval '1 day')`, [orgId]);
	for (const r of stale) await generateDocument(orgId, r.key as DocKey).catch((e) => console.error('[documents]', r.key, e.message));
}
