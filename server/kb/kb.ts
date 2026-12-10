/**
 * Master data → Skills & Knowledge.
 *
 * Skills are named instruction sets (markdown) with "applies when": how to sort emails, the reply rules, tone,
 * how to answer order problems, Kalyan, free-book requests, bulk orders. Knowledge is what Gita Press knows:
 * policies, branches, payment methods, shipping norms, Kalyan facts, ordering links, and the corrections staff
 * made in Needs review.
 *
 * Both start pre-filled from the rules that used to be written in the code. Branches, bank details, discount,
 * freight, Kalyan prices, ordering links and corrections are linked to Master data and Settings: read-only here and
 * always current. Every entry can be switched off, edited (each change is a version: who, when, restore) and
 * improved with Claude ("Enhance with Claude" proposes a change that a person approves or rejects).
 *
 * Every Claude call gets the active skills for its purpose and the relevant knowledge (knowledgeForPrompt). The
 * fixed rules (exact free-books wording, no quotations, no stock counts, prices only from the book list) are also
 * checked in code, so an edited skill can change how replies read but cannot switch those off.
 */
import { one, q } from '../db';
import { HttpError } from '../http';
import { getOrg } from '../settings';
import { getMaster, bankText } from '../master/values';
import { branches as branchList, HEAD_OFFICE } from '../branding';
import { CATEGORY_DEFINITIONS } from '../ai/gita';
import { FREE_BOOKS_EN, FREE_BOOKS_HI, REPLY_RULES, purchaseLinks } from '../email/replyRules';
import { GROUPS } from '../email/config';
import fs from 'node:fs';
import path from 'node:path';

const readSkill = (f: string) => { try { return fs.readFileSync(path.resolve('server/data/skills', f), 'utf8').replace(/^---[\s\S]*?---\n/, '').trim(); } catch { return ''; } };

export type Kind = 'skill' | 'knowledge';
export type Purpose = 'analysis' | 'compose';
export const KNOWLEDGE_CATEGORIES = ['policies', 'branches', 'payment', 'shipping', 'kalyan', 'links', 'corrections', 'other'] as const;
export const LIVE_SOURCES: Record<string, string> = {
	branches: 'Master data → Locations', bank: 'Master data → Bank details', freight: 'Master data → Freight charges', discount: 'Master data → Discount details',
	kalyan_prices: 'Master data → Kalyan prices', links: 'Settings → Reply drafts (ordering links)', corrections: 'Emails → Needs review (corrections)', sets: 'Master data → Sets, prices and postage',
};

interface Seed { key: string; kind: Kind; category?: string; name: string; applies_when?: string; groups?: string[]; purposes: Purpose[]; body?: string; live?: string; active?: boolean }

const TONE = `- Write with warmth and respect, simply and briefly. Readers are devotees, booksellers and institutions.
- English greeting: "Dear <first name> ji," (or "Dear Sir/Madam," when no name is known). Hindi greeting: "आदरणीय <नाम> जी," (or "आदरणीय महोदय/महोदया,").
- Use the person's first name only, never "Mr"/"Mrs". No greeting by name for a trust, temple, school or company.
- Answer every question the reader asked, in the order they asked it, without repeating yourself.
- End with the signature given; do not add another closing line when the signature starts with one ("Regards," / "सादर,").`;

const ORDER_ISSUES = `- Not received: apologise, give the order details (number, date, amount, status, courier, tracking number and the site to track it). If it was dispatched, say that if the parcel does not arrive within 7 days of dispatch the reader should write again and Gita Press will take it up with the courier or India Post.
- Damaged or wrong book: apologise sincerely, give the order details and ask for a photograph of the books received so a replacement can be arranged.
- Cancellation: if the order has already been dispatched it cannot be cancelled; otherwise staff confirm whether it can be cancelled and how the refund is made.
- Payment or refund: give the order details; staff confirm what happened to the payment (received, refund made, refund date).
- Order status / tracking: give the status, courier and tracking number; if not yet dispatched, say the tracking number will be shared once it is.`;

const KALYAN = `- Kalyan is the monthly magazine of Gita Press. Readers write about their subscription (status, renewal, fees), an issue not received, or to subscribe.
- Give what the records show: customer number, subscription type (1 year, 5 years or life member), whether active this year, last payment, last dispatch (issue, date, mode) and the registered post number when it was sent by registered post.
- Ordinary post has no tracking number; say so plainly.
- For a new subscription give the prices and dispatch modes from the knowledge, and the payment details.`;

const BULK = `- A bulk order is an explicit request to buy books in quantity (for distribution, an event, a temple, a school or resale).
- Give the prices in the price table: book, quantity, unit price and total, the discount and postage from Master data, ending with the amount to pay.
- Never call it a quotation and never give a quote number.
- Say whether each book is available, never how many copies are in stock.
- Give the payment details and ask the reader to send the transaction details and the full postal address after paying.`;

const FREE_BOOKS = `When a reader asks for books free of charge (for distribution, a library, a temple, prisoners, students …), include this sentence exactly:
- English: "${FREE_BOOKS_EN}"
- Hindi: "${FREE_BOOKS_HI}"
Then give the prices of the books they named, so they can order them.`;


// ── From the Gita Press operations skills (Neel's playbook and the Amazon inventory skill, Nov 2026) ──
const OPS_PLAYBOOK = `Rules that come from Gita Press operations (Gobind Bhawan Karyalaya, Gorakhpur), for every email:
- Owner of the rules: Neel (Trustee and General Secretary). If he gives a rule in an email or note that conflicts with these, his rule wins.
- Sets and combos ("set code", "combo code", "CB code") are one item: a multi-volume set (CB003 = books 26 + 27; 728 = Mahabharat 6 volumes 32–37), a combo of different books (CB001, CB002 of 10 books each) or a pack of copies (CB048 = 3 copies of 787; CB035 = 10 copies of 2153). Offer a set as one item at its price, naming its books. A set is available only when every book in it is.
- Prices: the latest price in the price change log is the current price; otherwise the Suchi. Never quote an older price the reader saw elsewhere.
- Availability in replies: "Available" when Gorakhpur (main or retail stock) has the book; never give counts. Amazon stock rules do not apply to readers ordering from Gita Press.
- Readers abroad: books go by India Post from Gorakhpur. Postage depends only on the country and the weight (the India Post international tariff by 100 g bands: ITPS, Air Parcel or EMS); there is no difference by state or city. Weights estimated from the book sizes make the postage "about" an amount, confirmed at dispatch.
- Postage within India: whenever a discount is given, postage is extra at actual cost (the table says so and the total is for the books); with no discount, orders above ₹1,000 and below ₹5,000 ship free.
- Amazon: Gita Press books are also sold on Amazon (Vendor Central, shipped from Gorakhpur, Hyderabad and Kolkata, and Seller Central). A reader may be told the book can also be bought on Amazon using the ordering links; Gita Press cannot change an Amazon order, refund or delivery: the reader should contact Amazon for those.
- Emails from Amazon itself (purchase orders, Vendor Central or Seller Central notices, listing or upload errors, appointment requests) are operations mail, not reader mail: sort them as Vendor / business and do not draft a reply to a reader.
- Dates in Indian format (30 Nov 2026). Brief, clear, no recap of steps.`;
const AMAZON = `From the Gita Press Amazon inventory playbook — what helps when reading and answering email:
- Amazon shows a Gita Press book in stock only when Gorakhpur holds enough of it (and at most 100 per listing), and Amazon's figures lag the stock by a day or more. So a reader may find a book "currently unavailable" on Amazon while Gita Press has it: when the price table shows it available, offer it directly from Gita Press. Never tell a reader the internal thresholds, stock counts or how listings are updated.
- A set or combo on Amazon is in stock only when every book in it is; a pack (e.g. "pack of 3") is that many copies of one book.
- Prices on Amazon should be the Gita Press current price (the latest price change, else the book list); a set is the sum of its books and a pack is the book price × copies. If a reader reports a different price on Amazon, give the Gita Press price from the price table, thank them and say the listing will be checked; do not promise Amazon's price, a refund of the difference or a change to an Amazon order (those are for Amazon).
- Amazon seller SKUs that readers or Amazon may quote: "GITAPRESS_1112_D", "A-1112" or "1112_D" = book 1112; "695_pack of 5_PK_5" = 5 copies of 695; "1964,1965,1969", "69-70-71" or "2038 & 2039" = those books together (a set when they match one); "CBnnn" = a combo code. Gita Mail reads these into the price table.
- Some book codes are themselves sets with their own stock: 86 (Manas-Peeyush, 7 volumes), 728 (Mahabharata, 6 volumes), 2312, 2360, 2390. Codes CB036–CB047 are old Amazon combo codes not in the combo list (Gita Mail knows their books but staff must confirm them); CB056–CB058 and CB064–CB068 are not known: ask staff which books they hold, never guess.
- Emails from Amazon itself (Seller Central, Vendor Central) are operations mail: sort them as Vendor / business, never draft a reply to a reader, and summarise what is asked:
  - Inventory feed results: "SUCCESS" = accepted; "SUCCESS (OTHER ERROR)" = the quantity was accepted but the listing has another problem, so it often does not take effect. An upload is applied only when a newer listing report shows it; a report downloaded within an hour or two of an upload looks "not applied".
  - Error codes and who fixes them: 8541 catalogue conflict (the SKU/ISBN data differs from the ASIN in Amazon's catalogue, or several ASINs match; quantity usually not applied) — listing data; 100037 selling price below the listing's minimum price — price; 18320 main image missing or not compliant, listing suppressed — image; 18977 counterfeit without a test buy, listing blocked — account health appeal with invoices; 19084 other listing limitations — account health; 100893 variation family broken, a child ASIN missing a required attribute — listing data.
  - Purchase orders: books are sent in full cartons only (books per carton from the Suchi; part cartons are not sent), from Delhi or Gorakhpur, filling the fewest POs per book; staff plan the dispatch.
  - Amazon report times are UTC; Gita Press works in India time (IST).
- Bulk orders: books are packed in cartons (the Suchi gives books per carton); staff may suggest rounding a large order to full cartons, but the reader decides.`;
const AMAZON_MASTER = `From the Gita Press Amazon master playbook (ASIN master, Vendor Central and Seller Central, POs and invoices) — what helps when reading and answering email:
- How Gita Press sells on Amazon: (1) Vendor Central — Amazon buys from Gita Press on purchase orders (vendor code X991M; other vendor codes such as EP95R are not ours unless staff say so); books are invoiced by Gita Press head office (invoices "GPHO-AMAZON-<n>") to Cocoblu Retail (Amazon's retail partner, Emporium Industrial Park, ESR Sohna, Gurugram) and delivered against an appointment to an Amazon warehouse (DED3, DED5, BLR4, BLR7 …); (2) Vendor Central Direct Fulfilment — Amazon customer orders shipped by Gita Press from Gorakhpur (GZMT), Hyderabad (HEMO) and Kolkata; (3) Seller Central — Gita Press's own seller account, shipped by Gita Press.
- Authorised sellers of Gita Press books on Amazon: Gita Press itself and Cocoblu (Retail, Quick Commerce, Business); Conteur is treated as authorised too. Other sellers are third parties: some sell above the MRP, and some ASINs branded "Gita Press" are not Gita Press books (another publisher's cover, e.g. Geeta Pariwar listings, under legal review). When a reader complains about a price above MRP, a wrong or poorly printed book, or another publisher's book bought on Amazon: thank them, give the Gita Press price from the price table, suggest buying from Gita Press directly (or the ordering links), and say the listing will be reported; ask which seller it was if not said. Never promise action by Amazon.
- ISBNs and ASINs: a numeric 10-character ASIN is the book's ISBN-10; Gita Press ISBNs start 978-81-293…, 978-81-87…, 978-93-… The correct ISBN is called "Gita Press correct ISBN". Gita Mail reads ASINs, ISBNs and amazon.in/dp/ links in an email into the price table where it knows the code.
- Purchase-order language in Amazon mail: Remaining = Accepted − Received; a PO has a delivery window (start–end) and ship-to warehouse that can change between exports; an appointment covers a group of POs and is counted in units and cartons. Books invoiced and in transit are not "received" until Amazon's Received quantity changes; quantity sent above a PO's open quantity is not received against that PO. POs whose window ends before the appointment, or opens after it, need attention. Summarise such mail for staff; it is not reader mail.
- Amazon cost is normally 75% of the MRP; the MRP on a set is the sum of its books, on a pack the book × copies. These are internal: never tell a reader.
- Gita Diary / Dainandini (codes 2278–2282) are seasonal diaries with yearly editions; treat a diary request for "this year" as the current edition and let staff confirm.
- A book "currently unavailable" may be in the print queue or held at a branch; never promise a reprint or arrival date unless staff give one.
- The price change log and the stock rate occasionally disagree (e.g. codes 2340, 2194, 2284: ₹80 in stock, ₹70 in the log): the price table uses the log; if staff note a different price, theirs wins.
- Reply in the language of the reader's last message (Hindi or English; readers also write Hinglish).`;
const INDIA_POST_OLD = `- Postage abroad is worked out by Gita Mail from the India Post international air parcel tariff (219 countries; first 250 g + each further 250 g or part), plus 18% GST and the packing weight. The weight is a book's own weight where known, else an estimate from its Suchi size and pages (Master data → Book sizes and weights: Small under 250 g, Medium up to 1 kg, Large 1–3 kg, Jumbo over 3 kg).
- When the weight is an estimate, say the postage is "about" the amount and is confirmed when the parcel is weighed at dispatch; never present it as final. When staff give the weighed parcel, the postage is final.
- Other India Post services exist: ITPS (tracked packet, per 50 g, up to 2–5 kg) and EMS (Speed Post, per 250 g, up to 20–35 kg by country). Offer them only if the reader asks for faster or tracked delivery; staff confirm the rate.
- Extras (also with GST): registration ₹150 per article; advice of delivery ₹20; insurance on request.
- Rates are the same for the whole country: never by state, city or ZIP code.`;
const INDIA_POST = `- Postage abroad is worked out by Gita Mail from the India Post international tariff by weight (Master data → Sets, prices and postage): for each of 219 countries and each 100 g band up to 100 kg it gives the delivery charge to add, the number of packages and the service (ITPS for lighter parcels, then Air Parcel or EMS). The packing weight is added to the books. The weight is a book's own weight where known, else an estimate from its Suchi size and pages (Small under 250 g, Medium up to 1 kg, Large 1–3 kg, Jumbo over 3 kg). Heavier than 100 kg goes as more than one shipment.
- The price table shows the service and the charge; repeat them as they are. Postage abroad is always added to the books (it is the actual India Post charge), whatever the discount.
- When the weight is an estimate, say the postage is "about" the amount and is confirmed when the parcel is weighed at dispatch; never present it as final. When staff give the weighed parcel or set the postage by hand, the postage is final.
- Pakistan: India Post does not deliver at present ("Not available" in the tariff); say so politely and do not quote postage.
- Rates are the same for the whole country: never by state, city or ZIP code.`;

export const SEEDS: Seed[] = [
	{ key: 'categories', kind: 'skill', name: 'Sorting emails into tabs', applies_when: 'Every email Claude reads', purposes: ['analysis'], body: CATEGORY_DEFINITIONS },
	{ key: 'reply_rules', kind: 'skill', name: 'Reply rules', applies_when: 'Every reply Claude writes', purposes: ['compose'], body: REPLY_RULES },
	{ key: 'tone', kind: 'skill', name: 'Tone and greeting', applies_when: 'Every reply Claude writes', purposes: ['compose'], body: TONE },
	{ key: 'order_issues', kind: 'skill', name: 'Answering order problems', applies_when: 'Order status / tracking and Book order issues', groups: ['order_status', 'order_issues'], purposes: ['compose'], body: ORDER_ISSUES },
	{ key: 'kalyan_replies', kind: 'skill', name: 'Answering Kalyan enquiries', applies_when: 'Kalyan emails', groups: ['kalyan'], purposes: ['compose'], body: KALYAN },
	{ key: 'free_books', kind: 'skill', name: 'Requests for free books', applies_when: 'A reader asks for books free of charge', groups: ['retail_order', 'bulk_order'], purposes: ['compose'], body: FREE_BOOKS },
	{ key: 'bulk', kind: 'skill', name: 'Bulk orders', applies_when: 'New order — bulk', groups: ['bulk_order'], purposes: ['compose'], body: BULK },
	{ key: 'policy_prices', kind: 'knowledge', category: 'policies', name: 'Prices and stock', purposes: ['analysis', 'compose'],
		body: '- Prices come only from the Gita Press book list (Suchi) or price list. Never estimate a price.\n- Availability is told as "Available" or "Currently unavailable", never as a number of copies.\n- Prices are sent in the price table inside the email; Gita Press does not send formal quotations.' },
	{ key: 'policy_free_books', kind: 'knowledge', category: 'policies', name: 'Free books', purposes: ['compose'], body: `Gita Press does not provide books free of charge for distribution. Its books are sold at very affordable prices.` },
	{ key: 'shipping_abroad', kind: 'knowledge', category: 'shipping', name: 'Sending books abroad', purposes: ['compose'], body: '- Books are sent abroad only from Gorakhpur, by post.\n- International payment is by bank transfer (SWIFT details are in the payment information).' },
	{ key: 'kalyan_facts', kind: 'knowledge', category: 'kalyan', name: 'Kalyan facts', purposes: ['analysis', 'compose'], body: '- Kalyan is published monthly by Gita Press, Gorakhpur; Kalyan-Kalpataru is its English edition.\n- Subscriptions: 1 year, 5 years or life member.\n- Dispatch by ordinary post (no tracking), registered post, or collected from a shop.' },
	{ key: 'branches', kind: 'knowledge', category: 'branches', name: 'Branch addresses', purposes: ['compose'], live: 'branches' },
	{ key: 'payment', kind: 'knowledge', category: 'payment', name: 'Payment details', purposes: ['compose'], live: 'bank' },
	{ key: 'freight', kind: 'knowledge', category: 'shipping', name: 'Postage within India', purposes: ['compose'], live: 'freight' },
	{ key: 'discount', kind: 'knowledge', category: 'payment', name: 'Discount on bulk orders', purposes: ['compose'], live: 'discount' },
	{ key: 'kalyan_prices', kind: 'knowledge', category: 'kalyan', name: 'Kalyan subscription prices', purposes: ['compose'], live: 'kalyan_prices' },
	{ key: 'links', kind: 'knowledge', category: 'links', name: 'Ordering links', purposes: ['compose'], live: 'links' },
	{ key: 'corrections', kind: 'knowledge', category: 'corrections', name: 'Corrections from Needs review', purposes: ['analysis'], live: 'corrections' },
	{ key: 'ops_playbook', kind: 'skill', name: 'Gita Press operations (from the ops playbook)', applies_when: 'Every email Claude reads and every reply it writes', purposes: ['analysis', 'compose'], body: OPS_PLAYBOOK },
	{ key: 'sets', kind: 'knowledge', category: 'other', name: 'Sets and combos', purposes: ['analysis', 'compose'], live: 'sets' },
	{ key: 'india_post', kind: 'knowledge', category: 'shipping', name: 'India Post postage abroad', purposes: ['compose'], groups: ['international'], body: INDIA_POST },
	{ key: 'amazon_ops', kind: 'knowledge', category: 'other', name: 'Amazon (from the Amazon inventory playbook)', purposes: ['analysis', 'compose'], body: AMAZON },
	{ key: 'amazon_master', kind: 'knowledge', category: 'other', name: 'Amazon business (from the Amazon master playbook)', purposes: ['analysis', 'compose'], body: AMAZON_MASTER },
	{ key: 'ref_ops_playbook', kind: 'knowledge', category: 'other', name: 'Reference: Gita Press operations playbook (full text)', purposes: ['compose'], body: readSkill('gita-press-ops.md'), active: false },
	{ key: 'ref_amazon_ops', kind: 'knowledge', category: 'other', name: 'Reference: Amazon inventory operations (full text)', purposes: ['compose'], body: readSkill('gita-press-amazon-inventory-ops.md'), active: false },
	{ key: 'ref_amazon_master', kind: 'knowledge', category: 'other', name: 'Reference: Amazon master playbook (full text)', purposes: ['compose'], body: readSkill('gita-press-amazon-master.md'), active: false },
];

/** Pre-fill an organisation's skills and knowledge (once; entries added later in code are added too). */
export async function ensureKb(orgId: number) {
	const have = new Set((await q<any>('select key from kb_entries where org_id=$1 and key is not null', [orgId])).map((r) => r.key));
	const org = await getOrg(orgId);
	const seeds = [...SEEDS];
	const ref = String((org.settings as any).replyKnowledge || '').trim();
	if (ref) seeds.push({ key: 'reference', kind: 'knowledge', category: 'other', name: 'Reference information (from Settings → Reply drafts)', purposes: ['analysis', 'compose'], body: ref });
	// the India Post entry as first pre-filled (air parcel per 250 g): moved to the tariff by weight, unless staff changed it
	if (have.has('india_post')) {
		const e = await one<any>(`select id, body from kb_entries where org_id=$1 and key='india_post'`, [orgId]);
		if (e && e.body === INDIA_POST_OLD) {
			await q(`update kb_entries set body=$2, updated_at=now(), updated_by='Gita Mail' where id=$1`, [e.id, INDIA_POST]);
			const v = (await one<any>('select coalesce(max(version),0)+1 as v from kb_versions where entry_id=$1', [e.id]))!.v;
			await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note) select id, $2, name, applies_when, groups, purposes, body, active, 'Gita Mail', 'India Post international tariff by weight (Dec 2026)' from kb_entries where id=$1`, [e.id, v]);
		}
	}
	{
		const OLD = '- Readers abroad: books go by India Post from Gorakhpur. Postage depends only on the country and the weight (air parcel per 250 g, plus 18% GST); there is no difference by state or city. Weights estimated from the book sizes make the postage "about" an amount, confirmed at dispatch. A parcel can weigh up to 20 kg; heavier orders go as several parcels. Registration (₹150) is extra if the reader asks for it.';
		const NEW = OPS_PLAYBOOK.split('\n').filter((l) => l.startsWith('- Readers abroad') || l.startsWith('- Postage within India')).join('\n');
		const e = await one<any>(`select id, body from kb_entries where org_id=$1 and key='ops_playbook'`, [orgId]);
		if (e && typeof e.body === 'string' && e.body.includes(OLD)) await q(`update kb_entries set body=$2, updated_at=now(), updated_by='Gita Mail' where id=$1`, [e.id, e.body.replace(OLD, NEW)]);
	}
	for (const s of seeds) {
		if (have.has(s.key)) continue;
		const r = await one<any>(`insert into kb_entries (org_id, key, kind, category, name, applies_when, groups, purposes, body, live, source, updated_by, active)
			values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'seed','Gita Mail',$11) on conflict do nothing returning id`,
			[orgId, s.key, s.kind, s.category || null, s.name, s.applies_when || null, s.groups || [], s.purposes, s.body || null, s.live || null, s.active !== false]);
		if (r && !s.live) await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note) values ($1,1,$2,$3,$4,$5,$6,$7,'Gita Mail',$8)`,
			[r.id, s.name, s.applies_when || null, s.groups || [], s.purposes, s.body, s.active !== false, s.key.startsWith('ref_') || s.key === 'ops_playbook' || s.key === 'india_post' || s.key === 'amazon_ops' || s.key === 'amazon_master' ? 'From the Gita Press operations skills' : 'Pre-filled from the rules in the code']);
	}
	cache.delete(orgId);
}

// ── live entries: always the current values ─────────────────────────────────
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export async function liveBody(orgId: number, live: string): Promise<string> {
	const org = await getOrg(orgId);
	switch (live) {
		case 'branches': {
			const all = [HEAD_OFFICE, ...branchList(org.settings as any)];
			return all.map((b) => `- ${b.city}${b === HEAD_OFFICE ? ' (head office)' : ''}: ${b.address}${b.phone ? `; phone ${b.phone}` : ''}${b.email ? `; ${b.email}` : ''}${b.address_hi ? `\n  ${b.address_hi}` : ''}`).join('\n');
		}
		case 'bank': return bankText(await getMaster(orgId, 'bank'), false, true);
		case 'freight': {
			const f = await getMaster(orgId, 'freight');
			let from = 0;
			return [...f.slabs.map((s) => { const t = `- Books worth ${inr(from + (from ? 1 : 0))} to ${inr(s.to)}: postage ${inr(s.postage)}`; from = s.to; return t; }),
				f.actualsWithDiscount !== false ? '- Whenever a discount is given: postage is extra, at actual cost (not in the total; confirmed at dispatch)' : '',
				f.freeAbove ? `- With no discount, above ${inr(f.freeAbove)}${f.freeTo ? ` and below ${inr(f.freeTo)}` : ''}: postage free` : '', f.freeTo ? `- With no discount, ${inr(f.freeTo)} or more: postage at actual cost` : '', f.international ? `- International shipping: ${f.international}` : '', f.note ? `- ${f.note}` : ''].filter(Boolean).join('\n');
		}
		case 'discount': {
			const d = await getMaster(orgId, 'discount');
			return [...d.slabs.map((s) => `- ${inr(s.from)}${s.to ? ` to ${inr(s.to)}` : ' and above'}: ${s.pct}% off${s.extraPct ? `, then a further ${s.extraPct}% off the net` : ''}`), d.note ? `- ${d.note}` : ''].filter(Boolean).join('\n');
		}
		case 'kalyan_prices': {
			const k = await getMaster(orgId, 'kalyan_prices');
			const label: Record<string, string> = { '1Y': '1 year', FY: '5 years', LM: 'Life member' };
			const rows = Object.entries(k.prices).filter(([, v]) => v !== null).map(([t, v]) => `- ${label[t] || t}: ${inr(Number(v))}`);
			return [rows.length ? rows.join('\n') : '- Prices not yet entered in Master data.', k.note ? `- ${k.note}` : ''].filter(Boolean).join('\n');
		}
		case 'links': {
			const l = purchaseLinks(org.settings as any);
			return [l.website && `- Website: ${l.website}`, l.amazon && `- Amazon: ${l.amazon}`].filter(Boolean).join('\n') || '- No ordering links set.';
		}
		case 'sets': {
			const rows = await q<any>(`select set_code, title_en, title_hi, codes, copies from book_sets where org_id=$1 and source='combo' order by set_code`, [orgId]);
			return rows.length ? rows.map((r) => `- ${r.set_code}: ${r.title_en || ''}${r.title_hi ? ` / ${r.title_hi}` : ''} = ${r.copies > 1 ? `${r.copies} copies of ${r.codes[0]}` : `books ${r.codes.join(', ')}`}`).join('\n') : '- No set list yet (Master data → Sets, prices and postage).';
		}
		case 'corrections': {
			const rows = await q<any>('select subject, from_category, to_category, to_sub_tag, note, created_by, created_at from classification_corrections where org_id=$1 and active order by created_at desc limit 30', [orgId]);
			const lab = (g: string) => GROUPS.find((x) => x.key === g)?.label || g;
			return rows.length ? rows.map((r) => `- "${String(r.subject || '').slice(0, 90)}": ${lab(r.to_category)}${r.to_sub_tag ? ` (${r.to_sub_tag})` : ''}, not ${lab(r.from_category)}${r.note ? ` — ${r.note}` : ''}`).join('\n') : '- No corrections yet.';
		}
		default: return '';
	}
}

// ── reading ─────────────────────────────────────────────────────────────────
const cache = new Map<number, { at: number; rows: any[] }>();
async function activeEntries(orgId: number) {
	const c = cache.get(orgId);
	if (c && Date.now() - c.at < 30_000) return c.rows;
	let rows = await q<any>('select * from kb_entries where org_id=$1 and active order by kind desc, id', [orgId]).catch(() => null);
	// pre-fill on first use, so Claude has the skills before anyone opens Settings
	if (rows && !rows.length && !(await one<any>('select 1 as x from kb_entries where org_id=$1 limit 1', [orgId]))) {
		await ensureKb(orgId);
		rows = await q<any>('select * from kb_entries where org_id=$1 and active order by kind desc, id', [orgId]);
	}
	rows = rows || [];
	cache.set(orgId, { at: Date.now(), rows });
	return rows;
}
export const invalidateKb = (orgId: number) => cache.delete(orgId);

/** A skill's text when it is switched on (e.g. the categories or the reply rules), else null. */
export async function activeSkill(orgId: number, key: string): Promise<string | null> {
	const e = (await activeEntries(orgId)).find((r) => r.key === key);
	return e?.body?.trim() || null;
}
/** Whether a live entry (e.g. corrections) is switched on; true when the knowledge base is not set up. */
export async function liveOn(orgId: number, key: string): Promise<boolean> {
	const all = await q<any>('select active from kb_entries where org_id=$1 and key=$2', [orgId, key]).catch(() => []);
	return !all.length || !!all[0].active;
}

export interface KnowledgeContext { purpose: 'analysis' | 'compose' | 'enhance'; group?: string | null; subTags?: string[]; text?: string }

/**
 * The active skills and relevant knowledge for one Claude call. The categories skill and the reply rules are used
 * in place of the built-in text by the caller (activeSkill), so they are not repeated here; corrections go into
 * the analysis as examples.
 */
export async function knowledgeForPrompt(orgId: number, ctx: KnowledgeContext): Promise<string> {
	const rows = await activeEntries(orgId);
	const purpose: Purpose = ctx.purpose === 'analysis' ? 'analysis' : 'compose';
	const skip = new Set(['categories', 'reply_rules', 'corrections']);
	const fits = (r: any) => !skip.has(r.key) && (r.purposes || []).includes(purpose) && (!r.groups?.length || !ctx.group || r.groups.includes(ctx.group));
	const skills = rows.filter((r) => r.kind === 'skill' && fits(r));
	const know = rows.filter((r) => r.kind === 'knowledge' && fits(r));
	const out: string[] = [];
	for (const s of skills) out.push(`## Skill: ${s.name}${s.applies_when ? ` (applies when: ${s.applies_when})` : ''}\n${String(s.body || '').trim()}`);
	for (const k of know) {
		const body = k.live ? await liveBody(orgId, k.live) : String(k.body || '').trim();
		if (body) out.push(`## Knowledge (${k.category || 'other'}): ${k.name}\n${body}`);
	}
	// the whole set fits comfortably (about 25,000 characters); the cap only guards against runaway entries
	return out.join('\n\n').slice(0, 36000);
}

// ── editing ─────────────────────────────────────────────────────────────────
export async function listKb(orgId: number) {
	await ensureKb(orgId);
	const rows = await q<any>(`select e.*, (select count(*)::int from kb_versions v where v.entry_id=e.id) as versions from kb_entries e where e.org_id=$1 order by e.kind desc, e.id`, [orgId]);
	for (const r of rows) if (r.live) { r.body = await liveBody(orgId, r.live); r.liveSource = LIVE_SOURCES[r.live]; }
	return rows;
}

const clean = (b: any) => ({
	name: b.name !== undefined ? String(b.name).trim().slice(0, 120) : undefined,
	applies_when: b.applies_when !== undefined ? String(b.applies_when || '').trim().slice(0, 300) || null : undefined,
	groups: Array.isArray(b.groups) ? b.groups.map(String).filter((g: string) => GROUPS.some((x) => x.key === g)) : undefined,
	purposes: Array.isArray(b.purposes) ? b.purposes.filter((p: string) => p === 'analysis' || p === 'compose') : undefined,
	category: b.category !== undefined ? ((KNOWLEDGE_CATEGORIES as readonly string[]).includes(b.category) ? b.category : 'other') : undefined,
	body: b.body !== undefined ? String(b.body).slice(0, 20000) : undefined,
	active: b.active !== undefined ? !!b.active : undefined,
});

async function snapshot(id: number, by: string, note: string | null) {
	const e = await one<any>('select * from kb_entries where id=$1', [id]);
	const v = (await one<any>('select coalesce(max(version),0)+1 as v from kb_versions where entry_id=$1', [id]))!.v;
	await q(`insert into kb_versions (entry_id, version, name, applies_when, groups, purposes, body, active, changed_by, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		[id, v, e.name, e.applies_when, e.groups, e.purposes, e.body, e.active, by, note]);
	return v;
}

export async function createKb(orgId: number, by: string, b: any) {
	const c = clean(b);
	const kind: Kind = b.kind === 'skill' ? 'skill' : 'knowledge';
	if (!c.name) throw new HttpError(400, 'Give it a name');
	if (!c.body?.trim()) throw new HttpError(400, 'Write the text');
	const r = await one<any>(`insert into kb_entries (org_id, kind, category, name, applies_when, groups, purposes, body, source, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,'user',$9) returning id`,
		[orgId, kind, kind === 'knowledge' ? c.category || 'other' : null, c.name, c.applies_when ?? null, c.groups || [], c.purposes?.length ? c.purposes : ['compose'], c.body, by]);
	await snapshot(r!.id, by, 'Created');
	invalidateKb(orgId);
	return r!.id as number;
}

export async function updateKb(orgId: number, by: string, id: number, b: any) {
	const e = await one<any>('select * from kb_entries where id=$1 and org_id=$2', [id, orgId]);
	if (!e) throw new HttpError(404, 'Entry not found');
	const c = clean(b);
	if (e.live && (c.body !== undefined || c.name !== undefined)) throw new HttpError(400, `This entry is linked to ${LIVE_SOURCES[e.live]}: change it there. Here it can only be switched on or off.`);
	if (c.name !== undefined && !c.name) throw new HttpError(400, 'Give it a name');
	await q(`update kb_entries set name=coalesce($3,name), applies_when=case when $4 then $5 else applies_when end, groups=coalesce($6,groups), purposes=coalesce($7,purposes),
	           category=coalesce($8,category), body=coalesce($9,body), active=coalesce($10,active), updated_at=now(), updated_by=$11 where id=$1 and org_id=$2`,
		[id, orgId, c.name ?? null, c.applies_when !== undefined, c.applies_when ?? null, c.groups ?? null, c.purposes?.length ? c.purposes : null, c.category ?? null, c.body ?? null, c.active ?? null, by]);
	if (e.live === 'corrections' && c.active !== undefined) invalidateKb(orgId);
	const v = e.live ? null : await snapshot(id, by, b.note ? String(b.note).slice(0, 200) : c.active !== undefined && c.body === undefined && c.name === undefined ? (c.active ? 'Switched on' : 'Switched off') : 'Edited');
	invalidateKb(orgId);
	return { version: v };
}

export async function deleteKb(orgId: number, id: number) {
	const e = await one<any>('select source from kb_entries where id=$1 and org_id=$2', [id, orgId]);
	if (!e) throw new HttpError(404, 'Entry not found');
	if (e.source === 'seed') throw new HttpError(400, 'Entries Gita Mail pre-filled cannot be deleted; switch them off instead');
	await q('delete from kb_entries where id=$1', [id]);
	invalidateKb(orgId);
}

export async function versions(orgId: number, id: number) {
	const e = await one<any>('select id from kb_entries where id=$1 and org_id=$2', [id, orgId]);
	if (!e) throw new HttpError(404, 'Entry not found');
	return q<any>('select version, name, applies_when, groups, purposes, body, active, changed_by, changed_at, note from kb_versions where entry_id=$1 order by version desc', [id]);
}

export async function restoreVersion(orgId: number, by: string, id: number, version: number) {
	const v = await one<any>('select v.* from kb_versions v join kb_entries e on e.id=v.entry_id where v.entry_id=$1 and e.org_id=$2 and v.version=$3', [id, orgId, version]);
	if (!v) throw new HttpError(404, 'Version not found');
	await q('update kb_entries set name=$2, applies_when=$3, groups=$4, purposes=$5, body=$6, updated_at=now(), updated_by=$7 where id=$1', [id, v.name, v.applies_when, v.groups, v.purposes, v.body, by]);
	const nv = await snapshot(id, by, `Restored version ${version}`);
	invalidateKb(orgId);
	return { version: nv };
}

/** Line diff (longest common subsequence) for "Enhance with Claude". */
export function lineDiff(a: string, b: string): { type: 'same' | 'add' | 'del'; text: string }[] {
	const x = a.split('\n'), y = b.split('\n');
	const n = x.length, m = y.length;
	const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
	const out: { type: 'same' | 'add' | 'del'; text: string }[] = [];
	let i = 0, j = 0;
	while (i < n && j < m) {
		if (x[i] === y[j]) { out.push({ type: 'same', text: x[i] }); i++; j++; }
		else if (L[i + 1][j] >= L[i][j + 1]) out.push({ type: 'del', text: x[i++] });
		else out.push({ type: 'add', text: y[j++] });
	}
	while (i < n) out.push({ type: 'del', text: x[i++] });
	while (j < m) out.push({ type: 'add', text: y[j++] });
	return out;
}
