/**
 * Tests for the rebuild: pricing rules, the book list (Suchi), Kalyan customer uploads, email classification,
 * facts, questions and completeness, standing answers, the send queue (never automatic), bulk quotes and
 * "delete emails". Needs DATABASE_URL to a test database: npm test
 */
import assert from 'node:assert/strict';
// the tests drive analysis themselves; the background worker would race them
process.env.WORKER = 'false';
import fs from 'node:fs';
import { ensureSchema, getPool, one, q } from '../server/db';
import { defaultOrgId, issueSession } from '../server/auth';
import { getOrg } from '../server/settings';
import { ingestMessages } from '../server/ingest';
import { analysePending } from '../server/analyze';
import { DEFAULTS, postageFor, postageRule, discountFor, quoteTotals, saveMaster, getMaster } from '../server/master/values';
import { toEntry, parseSuchiPdf, applySuchi, parseSuchiTable, SUCHI_COLUMNS, suchiRows } from '../server/master/suchi';
import { stateByPrefix, checkHeader } from '../server/kalyan/customers';
import { startBatch, addRows, finishBatch, confirmBatch, processBatches } from '../server/uploads/batches';
import { enrichPending, enrichConversation, orderIdsIn, custnosIn, booksWithQty, markAllForEnrich } from '../server/email/enrich';
import { saveEmailConfig, emailConfig } from '../server/email/config';
import { queueSend, cancelSend, runSendQueue } from '../server/email/sendQueue';
import { priceTable, tableText, PRICE_TOKEN } from '../server/email/prices';
import { checkComposed } from '../server/email/compose';
import { FREE_BOOKS_EN, FREE_BOOKS_HI, QUOTATION_WORDS, STOCK_COUNT } from '../server/email/replyRules';
import { outgoingFor } from '../server/email/signature';
import { forgetStock } from '../server/stock/stock';
import { writeXlsx } from '../server/xlsx';
import { handle } from '../server/api';
import { composeOutgoing, splitBody, signatureSettings, DEFAULT_SIGNATURE_HI } from '../server/email/signature';
import { HEAD_OFFICE } from '../server/branding';
import { aiProvider, aiModel } from '../server/ai/llm';
import { loadAiConfig, aiConfig } from '../server/ai/config';
import { analysisCoverage } from '../server/analyze';
import { migrations } from '../server/migrations';
import { rulesRequested, clearAiPause } from '../server/ai/llm';
import { encrypt } from '../server/crypto';
import { sanitizeEmailHtml } from '../server/email/html';

/** A stand-in for Claude in tests: answers /v1/messages with a record_analysis tool call. */
const isClaude = (url: any) => String(url).includes('api.anthropic.com');
function claudeAnswer(gita: any = {}, extra: any = {}) {
	return new Response(JSON.stringify({
		content: [{ type: 'tool_use', name: 'record_analysis', input: { requires_reply: true, business_category: 'book_orders', summary: 'Stand-in analysis', gita: { category: 'others', confidence: 0.9, language: 'en', ...gita }, ...extra } }],
		usage: { input_tokens: 10, output_tokens: 5 },
	}), { status: 200 });
}

// ── pricing rules ──
const F = DEFAULTS.freight, D = DEFAULTS.discount;
assert.equal(postageFor(F, 100), 40);
assert.equal(postageFor(F, 101), 70);
assert.equal(postageFor(F, 300), 70);
assert.equal(postageFor(F, 700), 150);
assert.equal(postageFor(F, 1000), 200);
assert.equal(postageFor(F, 1001), 0, 'free above ₹1,000');
assert.equal(discountFor(D, 2000).amount, 0);
assert.equal(discountFor(D, 2001).pct, 10);
assert.equal(discountFor(D, 5000).pct, 10);
assert.equal(discountFor(D, 5001).pct, 20);
assert.equal(discountFor(D, 15000).pct, 20);
assert.equal(discountFor(D, 20000).net, 15200, '20% then 5% on the net');
const t1 = quoteTotals(D, F, 900, { discount: true });
assert.equal(t1.postage, 200);
assert.equal(t1.total, 1100);
const t2 = quoteTotals(D, F, 2500, { discount: true });
assert.equal(t2.discount.amount, 250);
assert.equal(t2.postage, null, 'rule 1: with a discount, postage is extra at actuals');
assert.equal(t2.postageMode, 'actuals');
assert.equal(t2.total, 2250, 'the total is for the books; postage is extra');
assert.equal(quoteTotals(D, F, 2500, { discount: false }).total, 2500, 'no discount on retail lines');
// rule 2: no discount, above ₹1,000 and below ₹5,000 → free; from ₹5,000 → at actuals; up to ₹1,000 → slabs
assert.equal(postageRule(F, 1001).mode, 'free');
assert.equal(postageRule(F, 4999.5).mode, 'free');
assert.equal(postageRule(F, 5000).mode, 'actuals');
assert.equal(postageRule(F, 1000).amount, 200);
assert.equal(postageRule(F, 3000, 300).mode, 'actuals', 'any discount → at actuals');
assert.equal(postageRule({ ...F, actualsWithDiscount: false }, 3000, 300).mode, 'free', 'rule 1 can be switched off');
assert.equal(quoteTotals(D, F, 20000, { discount: true }).postageMode, 'actuals');
assert.equal(quoteTotals(D, F, 20000, { discount: true }).total, 15200);

// ── book list (Suchi) ──
const e6 = toEntry('6', 'गीता साधक संजीवनी (परिशिष्ट सहित) Hardbound · Best Seller · Marathi 7 · English 1080-1081', 'ग्रन्थाकार Large', '1296', '16', '₹450');
assert.equal(e6.price, 450);
assert.equal(e6.sizeEn, 'Large');
assert.equal(e6.pages, 1296);
assert.ok(e6.bestSeller);
assert.deepEqual(e6.editions.find((x) => x.language === 'English')?.codes, ['1080-1081']);
const e26 = toEntry('26', 'श्रीमद्भागवत महापुराण (प्रथम खण्ड) Hardbound SET (2 VOLUMES) — codes 26, 27 · Set Code CB003', 'ग्रन्थाकार Large', '1024', '20', '₹440');
assert.deepEqual(e26.set, { setCode: 'CB003', codes: ['26', '27'], volumes: 2 });
assert.equal(toEntry('2385', 'Srimadbhagavadgita Deluxe Edition', 'Large', '240', '—', '₹300').carton, null, '— means not known');
assert.equal(toEntry('1012', 'पञ्चामृत Best Seller', 'स्टीकर Sticker', '—', '4000', '₹3').sizeEn, 'Sticker');
const pdf = process.env.SUCHI_PDF || '/mnt/user-data/uploads/cde615b0-Final_Gita_Press_Suchi_Codewise_Oct_2026_V8.pdf';
if (fs.existsSync(pdf)) {
	const r = await parseSuchiPdf(new Uint8Array(fs.readFileSync(pdf)));
	assert.equal(r.entries.length, 1911, 'every title in the October 2026 Suchi');
	assert.equal(r.entries.filter((e) => e.price === null).length, 0, 'every title has a price');
	assert.equal(r.entries.find((e) => e.code === '6')?.price, 450);
	assert.equal(r.entries.find((e) => e.code === '26')?.set?.setCode, 'CB003');
	// the Excel layout Gita Mail downloads reads back the same
	const back = parseSuchiTable(writeXlsx([{ name: 'Suchi', header: SUCHI_COLUMNS, rows: suchiRows(r.entries.slice(0, 50)) }]), 'suchi.xlsx').entries;
	assert.equal(back.length, 50);
	assert.equal(back.find((e) => e.code === '26')?.set?.setCode, 'CB003');
	console.log(`  Suchi PDF read with ${r.reader}: ${r.entries.length} titles`);
}

// ── text lookups ──
assert.deepEqual(orderIdsIn('Where is my order GPHO_351981 and gpho 351980?'), ['GPHO_351981', 'GPHO_351980']);
assert.deepEqual(custnosIn('मेरी कल्याण ग्राहक संख्या 345262 है'), ['345262']);
assert.deepEqual(custnosIn('Kalyan customer no. 4670'), ['4670']);
assert.deepEqual(custnosIn('मेरी कल्याण ग्राहक संख्या 1 है।'), ['1'], 'short Kalyan numbers');
assert.deepEqual(booksWithQty('code 6 x 10, 1388 - 2'), [{ code: '6', qty: 10 }, { code: '1388', qty: 2 }]);
assert.equal(stateByPrefix('UTTAR PRAD'), 'Uttar Pradesh');
const { greetingName } = await import('../server/email/enrich');
assert.equal(greetingName('Shri Krishna Seva Trust'), '', 'no first name for a trust');
assert.equal(greetingName('Dr. N.R. Rao'), 'N.R.');
assert.equal(greetingName('Smt Sita Devi'), 'Sita');
assert.equal(greetingName('anita mishra'), 'Anita');
assert.equal(stateByPrefix('WEST BENGA'), 'West Bengal');
assert.equal(stateByPrefix('MADHYA PRA'), 'Madhya Pradesh');
assert.deepEqual(checkHeader('kalyan_current', ['Duration', 'No', 'Name', 'Address', 'Location', 'State', 'Country', 'Post code', '', '']).slice(8), ['Receipt no', 'Payment date']);
assert.throws(() => checkHeader('kalyan_master', ['Name', 'City']), /customer number column/);

// ── database ──
await ensureSchema();
const orgId = await defaultOrgId();
await q(`update organisations set internal_domains='{gitapress.org}' where id=$1`, [orgId]);
const org = await getOrg(orgId, true);
// start clean (a run that stopped half way leaves its test rows)
await q(`delete from kalyan_customer_years where org_id=$1 and custno like '9900%'`, [orgId]);
await q(`delete from kalyan_customers where org_id=$1 and custno like '9900%'`, [orgId]);
await q(`delete from kalyan_dispatches where org_id=$1 and custno like '9900%'`, [orgId]);
await q(`delete from orders where org_id=$1 and order_key like 'GPHO_9900%'`, [orgId]);
await q(`delete from conversations where org_id=$1 and id in (select conversation_id from emails where from_address like '%.rb@%' or from_address='newsletter@shop.example.com')`, [orgId]);
await q(`delete from emails where org_id=$1 and (from_address like '%.rb@%' or from_address='newsletter@shop.example.com')`, [orgId]);
await q(`delete from standing_answers where org_id=$1 and question_key='intl_shipping'`, [orgId]);
const admin = (await one<any>(`select id from users where org_id=$1 and role='admin' limit 1`, [orgId])) || (await one<any>(`insert into users (org_id, email, full_name, role) values ($1,'rb-admin@gitapress.org','Admin','admin') returning id`, [orgId]));
const user = { id: admin.id, orgId, email: 'rb-admin@gitapress.org', fullName: 'Admin', role: 'admin', allMailboxes: true, sessionId: 't', authProvider: 'local', timezone: 'Asia/Kolkata' } as any;

// master data: values validated and kept with history
await assert.rejects(saveMaster(orgId, admin.id, 'bank', { ...DEFAULTS.bank, ifsc: 'BAD' }), /IFSC/);
await saveMaster(orgId, admin.id, 'freight', { ...DEFAULTS.freight, international: 'By registered air mail: ₹1,200 for up to 2 kg' });
assert.equal((await getMaster(orgId, 'freight')).international, 'By registered air mail: ₹1,200 for up to 2 kg');
assert.ok((await one<any>(`select count(*)::int n from master_history where org_id=$1 and key='freight'`, [orgId])).n >= 1);
await saveMaster(orgId, admin.id, 'freight', DEFAULTS.freight);

// books: two codes from the Suchi with prices and links
await applySuchi(orgId, admin.id, 'test.pdf', new Uint8Array([1]), [
	toEntry('9901', 'परीक्षा गीता Hardbound', 'ग्रन्थाकार Large', '400', '20', '₹450'),
	toEntry('9902', 'परीक्षा भजन', 'पुस्तकाकार Medium', '200', '100', '₹80'),
]);
await q(`update book_titles set name = case code when '9901' then 'Test Gita Tattva Vivechani' else 'Test Bhajan Sangrah' end, gitapress_url='https://gitapress.org/product/test-' || code, amazon_url='https://www.amazon.in/dp/TEST' || code, in_links=true where org_id=$1 and code in ('9901','9902')`, [orgId]);
assert.equal((await one<any>(`select suchi_price::float p from book_titles where org_id=$1 and code='9901'`, [orgId])).p, 450);
// stock at Gorakhpur (Main + Retail)
const up = await one<any>(`insert into stock_uploads (org_id, scope, file_name, period_from, period_to, locations, row_count) values ($1,'hq','test.xlsx','2026-11-04','2026-11-06','{gorakhpur}',2) returning id`, [orgId]);
await q(`insert into stock_rows (upload_id, org_id, location, godown, godown_kind, code, name, language, batch, price, closing_qty) values
	($1,$2,'gorakhpur','Main Stock Location','main','9901','Test Gita','Hindi','9901_Rs.450',450,100), ($1,$2,'gorakhpur','Retail Dispatch Stock Location','retail','9901','Test Gita','Hindi','9901_Rs.450',450,20),
	($1,$2,'gorakhpur','Main Stock Location','main','9902','Test Bhajan','Hindi','9902_Rs.80',80,30)`, [up.id, orgId]);
forgetStock(orgId);
// an order and a Kalyan customer with a registered-post dispatch
await q(`insert into orders (org_id, order_key, order_id, customer_name, email, email_ok, total, subtotal, postage, status_code, status_label, payment_status, ordered_at, tracking_id, tracking_ok, partner)
	values ($1,'GPHO_990001','GPHO_990001','Asha Verma','asha.rb@gmail.com',true,115,75,40,'4','Shipped','4','2026-11-10T10:00:00Z','EE123456789IN',true,'India Post') on conflict do nothing`, [orgId]);
await q(`insert into kalyan_dispatches (org_id, custno, from_issue, to_issue, dispdate, mode, barcode, subperiod) values ($1,'990001',11,11,'2026-11-05','REGISTERED','MP273300182IN','1Y') on conflict do nothing`, [orgId]);

// ── Kalyan customer uploads: master, then current year (additive, net new into master) ──
const master = await startBatch(orgId, admin.id, { kind: 'kalyan_master', fileName: 'master.xlsx', header: ['BookID', 'CustNo', 'SubPeriod', 'Custtype', 'title', 'firstname', 'midname', 'lastname', 'add1', 'city', 'pin', 'state', 'country', 'regdate', 'DispMode', 'DeadCustomer', 'CREATEDBY'] });
await addRows(orgId, master.id, { start: 0, rows: [
	['KK', '990001', '1Y', 'S', 'SRI', 'RAM', '', 'SHARMA', 'GANDHI NAGAR', 'JAIPUR', '302015', 'RAJASTHAN', 'INDIA', '1997-10-27 00:00:00', 'REGISTERED', 'N', 'clerk'],
	['KK', '990002', 'FY', 'S', 'SMT', 'SITA', '', 'DEVI', 'CIVIL LINES', 'BHOPAL', '462001', 'MADHYA PRADESH', 'INDIA', '1998-08-25 00:00:00', 'ORDINARY', 'N', 'clerk'],
	['KK', '', '1Y', 'S', '', 'NO', '', 'NUMBER', '', '', '', '', '', '', '', '', ''],
] });
let mb = await finishBatch(orgId, master.id, { rows: 3 });
assert.equal(mb.status, 'review', 'nothing applied before the check summary is confirmed');
assert.equal(mb.review.customers, 2);
assert.equal(mb.review.newToMaster >= 0, true);
assert.equal(mb.rows_rejected, 1, 'row without a customer number rejected');
await confirmBatch(orgId, master.id, {});
await processBatches(orgId);
const k1 = await one<any>(`select * from kalyan_customers where org_id=$1 and custno='990001'`, [orgId]);
assert.equal(k1.name, 'SRI RAM SHARMA');
assert.equal(k1.state_norm, 'Rajasthan');
assert.equal(k1.regdate, '1997-10-27');
assert.ok(!('createdby' in (k1.extra || {})), 'unneeded columns are not kept');
const cur = await startBatch(orgId, admin.id, { kind: 'kalyan_current', fileName: 'current.xlsx', header: ['Duration', 'No', 'Name', 'Address', 'Location', 'State', 'Country', 'Post code', '', ''] });
await addRows(orgId, cur.id, { start: 0, rows: [
	['1Y', '990001', 'SRI RAM SHARMA', 'GANDHI NAGAR JAIPUR', 'JAIPUR', 'RAJASTHAN', 'INDIA', '302015', '19339', '17/10/2026'],
	['1Y', '990003', 'SRI J.P. TIWARI', 'SHARDA SADAN FAIZABAD', 'FAIZABAD', 'UTTAR PRAD', 'INDIA', '224001', '19340', '01/11/2026'],
] });
const cb = await finishBatch(orgId, cur.id, { rows: 2 });
assert.equal(cb.review.year, 2026, 'year from the latest payment date');
assert.equal(cb.review.newToMaster, 1);
await confirmBatch(orgId, cur.id, {});
await processBatches(orgId);
const k3 = await one<any>(`select * from kalyan_customers where org_id=$1 and custno='990003'`, [orgId]);
assert.ok(k3 && k3.in_master && k3.source === 'current', 'net new customer added to the master database');
const y1 = await one<any>(`select receipt_no, paid_on::text as paid_on, state from kalyan_customer_years where org_id=$1 and custno='990001' and year=2026`, [orgId]);
assert.equal(y1.receipt_no, '19339');
assert.equal(y1.paid_on, '2026-10-17');
assert.equal((await one<any>(`select state from kalyan_customer_years where org_id=$1 and custno='990003'`, [orgId])).state, 'Uttar Pradesh', 'cut-short state from the PIN');
assert.ok((await one<any>(`select 1 as x from kalyan_customers where org_id=$1 and custno='990002'`, [orgId])), 'additive: master customers not in the current file stay');

// ── emails: classification, facts, questions, completeness ──
await saveEmailConfig(orgId, { kalyanYearStartMonth: 1 });
const box = await one<any>(`insert into mailboxes (org_id, provider, address) values ($1,'demo','booksales@gitapress.org') on conflict (org_id, provider, lower(address)) do update set status='active' returning *`, [orgId]);
const base = { threadId: null, inReplyTo: null, references: [], cc: [], hasAttachments: false, importance: null, webLink: null, folder: 'inbox' as const, isAutomated: false, to: [{ address: 'booksales@gitapress.org', name: '' }] };
let n = 0;
const send = async (from: string, name: string, subject: string, body: string, extra: any = {}) => {
	n++;
	await ingestMessages(org, box, [{ ...base, providerMessageId: `rb${n}-${Date.now()}`, internetMessageId: `<rb${n}-${Date.now()}@x>`, from: { address: from, name }, subject, bodyText: body, sentAt: new Date(Date.now() - 3600_000), ...extra }]);
	return one<any>(`select id from conversations where org_id=$1 and subject=$2 order by id desc limit 1`, [orgId, subject]);
};
const cOrder = await send('asha.rb@gmail.com', 'Asha Verma', 'Where is my order GPHO_990001', 'Namaste, I placed order GPHO_990001 last week. Please share the tracking status of my order.');
const cKalyan = await send('ram.rb@gmail.com', 'Ram Sharma', 'कल्याण का अंक नहीं मिला', 'मेरी कल्याण ग्राहक संख्या 990001 है। नवंबर का अंक अभी तक नहीं मिला है। कृपया बताएं कब भेजा गया।');
const cBulk = await send('trust.rb@example.org', 'Shri Ram Trust', 'Quotation for 20 copies of code 9901', 'Our trust needs code 9901 x 20 and code 9902 x 50 for distribution. Please send a quotation with discount.');
const cIntl = await send('dev.rb@example.com', 'Dev Patel', 'Books to USA', 'I live in the USA, New Jersey. Please send code 9901 x 2 by post to United States. What is the shipping cost?');
const cNews = await send('newsletter@shop.example.com', 'Shop', 'Weekly newsletter', 'Our weekly offers. Unsubscribe here.', { isAutomated: true });
await analysePending(orgId, 50);
await enrichPending(orgId, Date.now() + 60_000);
const get = (id: number) => one<any>('select * from conversations where id=$1', [id]);
const draftOf = (id: number) => one<any>('select * from reply_drafts where conversation_id=$1', [id]);

const o = await get(cOrder.id);
assert.ok(o.primary_group === 'order_status' || (o.primary_group === 'order_issues' && o.sub_tags[0] === 'not_received'), `order group: ${o.primary_group}/${o.sub_tags} from ${o.business_category}/${o.subcategory}`);
assert.equal(o.completeness, 100, `order complete: ${JSON.stringify(o.facts)}`);
assert.equal(o.reply_status, 'ready');
const od = await draftOf(cOrder.id);
assert.match(od.body, /\[\[ok: GPHO_990001\]\]/, 'found facts are marked green');
assert.match(od.body, /EE123456789IN/);
assert.match(od.body, /indiapost/);
assert.ok(!/\[\[provide:/.test(od.body), 'nothing left to answer');

const kc = await get(cKalyan.id);
assert.equal(kc.primary_group, 'kalyan', `kalyan group ${kc.business_category}`);
assert.deepEqual(kc.sub_tags, ['delivery_status']);
assert.equal(kc.reader_language, 'hi');
const kd = await draftOf(cKalyan.id);
assert.match(kd.body, /MP273300182IN/, 'registered post number in the reply');
assert.match(kd.body, /आदरणीय/, 'Hindi reply to a Hindi email');
assert.equal(kc.completeness, 100, JSON.stringify(kc.facts));

const bk = await get(cBulk.id);
assert.equal(bk.primary_group, 'bulk_order', `bulk group ${bk.business_category} ${bk.purposes}`);
const bd = await draftOf(cBulk.id);
assert.ok(bd.body.includes(PRICE_TOKEN), 'the reply has the price table');
const bulkOut = await outgoingFor(orgId, cBulk.id, bd.body);
assert.match(bulkOut.text, /13,000\.00/, 'book value 20×450 + 50×80');
assert.match(bulkOut.text, /20%/, 'bulk discount');
assert.match(bulkOut.text, /10,400\.00/, 'amount for the books after 20% discount');
assert.match(bulkOut.text, /Postage \(extra, at actual cost/, 'rule 1: a discount → postage extra at actuals');
assert.match(bulkOut.html, /<table[^>]*>.*Unit price \(₹\).*Grand total for the books \(postage extra, at actual cost\).*10,400\.00/s, 'an HTML table in the email');
assert.ok(!bulkOut.text.includes(PRICE_TOKEN) && !bulkOut.html.includes(PRICE_TOKEN), 'the token is replaced');
assert.match(bd.body, /305201010035092/, 'bank details in a payment reply');
assert.ok(!QUOTATION_WORDS.test(bd.body) && !QUOTATION_WORDS.test(bulkOut.text), 'acceptance 5: no quotation wording, even when the reader asked for a quotation');
assert.match(bd.body, /Available/, 'availability as words');
assert.ok(!STOCK_COUNT.test(bd.body) && !/\b(120|30)\b/.test(bulkOut.text.replace(/\d[\d,]*\.\d\d/g, '')), 'acceptance 7: no stock counts');
assert.match(bd.body, /https:\/\/www\.gitapress\.org/, 'the website link in a purchase reply');
assert.equal(bk.completeness, 100, JSON.stringify(bk.facts));
const bulkReq = await one<any>('select * from bulk_requests where conversation_id=$1', [cBulk.id]);
assert.equal(bulkReq.stage, 'received');
assert.equal(Number(bulkReq.value), 10400);

const it = await get(cIntl.id);
assert.equal(it.primary_group, 'international');
// the country (USA) is read from the email and the weight estimated from the book's size (Large, 400 pages)
assert.equal(it.completeness, 100, `postage estimated at once: ${JSON.stringify(it.open_questions)}`);
const estOut = await outgoingFor(orgId, cIntl.id, (await draftOf(cIntl.id)).body);
assert.match(estOut.text, /Postage by India Post (ITPS|Air Parcel|EMS) to USA \(about [\d.]+ kg; estimated from the book sizes, confirmed at dispatch\)\s+about [\d,]+\.\d\d/, estOut.text);
assert.match(estOut.text, /Grand total \(about; postage confirmed at dispatch\)\s+about /, 'the total is an estimate too');
assert.match((await draftOf(cIntl.id)).body, /SWIFT/, 'international payment details include SWIFT');
// a book with neither a weight nor a size: the parcel weight is asked
await q("update book_titles set size_en=null where org_id=$1 and code='9901'", [orgId]);
await q('update conversations set needs_enrich=true where id=$1', [cIntl.id]);
await enrichPending(orgId, Date.now() + 60_000);
assert.ok((await get(cIntl.id)).open_questions.some((x: any) => x.key === 'parcel_weight'), 'no size or weight: the parcel weight is asked');
await q("update book_titles set size_en='Large' where org_id=$1 and code='9901'", [orgId]);
await q(`insert into standing_answers (org_id, question_key, question, answer) values ($1,'kalyan_modes','Kalyan dispatch modes','Ordinary post or registered post') on conflict (org_id, question_key) do update set answer=excluded.answer`, [orgId]);
// India Post international tariff by weight, from the reader's country and the book weights
await q(`update conversations set answers = coalesce(answers,'{}'::jsonb) || '{"country":"USA"}'::jsonb where id=$1`, [cIntl.id]);
await q("update book_titles set weight_g=450 where org_id=$1 and code='9901'", [orgId]);
await markAllForEnrich(orgId);
await enrichPending(orgId, Date.now() + 60_000);
const it2 = await get(cIntl.id);
assert.equal(it2.completeness, 100, `postage worked out: ${JSON.stringify(it2.open_questions)}`);
const intlOut = await outgoingFor(orgId, cIntl.id, (await draftOf(cIntl.id)).body);
// 2 × 450 g + 200 g packing = 1,100 g to the USA: the 1,001–1,100 g band, ITPS, ₹1,340 to add (no GST on top)
assert.match(intlOut.text, /Postage by India Post ITPS to USA \(1\.1 kg\)\s+1,340\.00/, intlOut.text);
assert.match(intlOut.text, /Grand total \(amount to pay\)\s+2,240\.00/, 'books 900 + postage');
// the parcel weight can be answered on the email instead
await q(`update conversations set answers = answers || '{"parcel_weight":"2.1 kg"}'::jsonb where id=$1`, [cIntl.id]);
await q('update conversations set needs_enrich=true where id=$1', [cIntl.id]);
await enrichPending(orgId, Date.now() + 60_000);
assert.match((await outgoingFor(orgId, cIntl.id, (await draftOf(cIntl.id)).body)).text, /2\.1 kg/);

const nw = await get(cNews.id);
assert.equal(nw.not_for_reply, true, 'automated mail goes to Not for reply');

// a lookup answered on the email (the order number) re-runs the lookups
const cNoOrder = await send('meera.rb@gmail.com', 'Meera', 'My order has not arrived', 'I ordered books two weeks ago and they have not arrived. Please check.');
await analysePending(orgId, 10);
await enrichPending(orgId, Date.now() + 60_000);
const nb = await get(cNoOrder.id);
assert.equal(nb.primary_group, 'order_issues', `${nb.business_category}/${nb.subcategory}`);
assert.ok(nb.open_questions.some((x: any) => x.fact === 'order_number'), 'order not found → question');
assert.equal(nb.reply_status, 'pending');
await q(`update conversations set answers = '{"order":"GPHO_990001"}' where id=$1`, [cNoOrder.id]);
await enrichConversation(cNoOrder.id);
assert.equal((await get(cNoOrder.id)).completeness, 100, 'order number typed by staff completes the facts');

// criticality: base level and waiting past the SLA
const cfg = await emailConfig(orgId);
const { criticality } = await import('../server/email/enrich');
assert.equal(criticality(cfg, 'order_issues', ['damaged_wrong'], {}, '', 0), 'critical');
assert.equal(criticality(cfg, 'retail_order', [], {}, '', 0), 'medium');
assert.equal(criticality(cfg, 'retail_order', [], {}, '', 2.5), 'high', 'past the SLA');
assert.equal(criticality(cfg, 'others', [], {}, '', 5), 'critical', 'past twice the SLA');
assert.equal(criticality(cfg, 'order_issues', ['not_received'], {}, 'I paid ₹500 and the money was deducted', 0), 'critical', 'money taken, not received');

// ── send queue: only Send puts a reply in the queue; undo; send later; nothing automatic ──
assert.equal(await runSendQueue(), 0, 'no queued replies, nothing is sent');
await q('update reply_drafts set send_mailbox_id=$2 where id=$1', [od.id, box.id]); // the demo mailbox stands in for Gmail
await assert.rejects(saveEmailConfig(orgId, { autoSend: { enabled: true } }), /cannot be switched on/);
const q1 = await queueSend({ user }, user, od.id, {});
assert.ok(q1.undoSeconds === 30);
assert.equal((await draftOf(cOrder.id)).status, 'queued');
await cancelSend({ user }, user, od.id);
assert.equal((await draftOf(cOrder.id)).status, 'draft', 'undo within 30 seconds');
await assert.rejects(queueSend({ user }, user, od.id, {}, new Date(Date.now() - 1000).toISOString()), /at least a minute/);
await assert.rejects(queueSend({ user }, user, (await draftOf(cIntl.id)).id ?? 0, { body: 'x [[provide: y]]' }), /yellow/);
await queueSend({ user }, user, od.id, {});
await q(`update reply_drafts set send_at = now() - interval '1 second' where id=$1`, [od.id]);
await runSendQueue();
const after = await draftOf(cOrder.id);
assert.equal(after.status, 'draft', 'a send that fails (no Gmail here) goes back to draft');
assert.ok(after.last_error);

// ── price table ──
const priced = await priceTable(orgId, [{ code: '9901', qty: 20, qty_stated: true }, { code: '9902', qty: 50, qty_stated: true }], { kind: 'bulk' });
assert.equal(priced.total, 10400); assert.equal(priced.bookValue, 13000); assert.equal(priced.discount?.pct, 20);
assert.ok(priced.lines.every((l) => l.available === true), 'Gorakhpur main + retail stock');
const retailT = await priceTable(orgId, [{ code: '9902', qty: 2, qty_stated: false }], { kind: 'retail' });
assert.equal(retailT.discount, null, 'no discount on retail'); assert.equal(retailT.postage, 70); assert.equal(retailT.total, 230);
assert.deepEqual(retailT.defaultQty, ['9902'], 'a quantity not stated is flagged');
const txt = tableText(priced, false);
assert.match(txt, /Book\s+Quantity\s+Unit price \(₹\)\s+Total \(₹\)/); assert.match(txt, /Grand total for the books \(postage extra, at actual cost\)\s+10,400\.00/);
assert.match(tableText(priced, true), /कुल देय राशि/, 'Hindi headings for a Hindi reply');
// unavailable books say so, without counts; a branch in the reader's own city that has the book is named
await q(`insert into book_titles (org_id, code, name, suchi_price) values ($1,'9903','Test Out Of Stock',25) on conflict do nothing`, [orgId]);
const oos = await priceTable(orgId, [{ code: '9903', qty: 1, qty_stated: true }], { kind: 'retail' });
assert.equal(oos.lines[0].available, false);

// ── API ──
const { token } = await issueSession(admin.id, { ip: '', ua: 'test' } as any);
const call = async (method: string, path: string, body?: any) => {
	const res = await handle(new Request(`http://x${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
	return { status: res.status, data: await res.json().catch(() => null) };
};
const list = await call('GET', '/api/emails?tab=all');
assert.equal(list.status, 200);
assert.ok(list.data.rows.some((r: any) => r.id === cBulk.id));
const tabs = await call('GET', '/api/emails?tab=kalyan');
assert.ok(tabs.data.rows.every((r: any) => r.primary_group === 'kalyan'));
const oq = await call('GET', '/api/open-questions');
assert.equal(oq.status, 200);
const dash = await call('GET', '/api/kalyan/insight?scope=current&year=2026');
assert.equal(dash.status, 200, JSON.stringify(dash.data));
assert.ok(dash.data.current.active >= 2);
assert.ok(dash.data.current.new >= 2);

// ── customer dashboard arithmetic: A 2091-93, B 2092, C 2093, D 2091 and 2093 ──
for (const [c, st, ys] of [['T91A', 'Rajasthan', [2091, 2092, 2093]], ['T91B', 'Rajasthan', [2092]], ['T91C', 'Bihar', [2093]], ['T91D', 'Bihar', [2091, 2093]]] as const) {
	await q('insert into kalyan_customers (org_id, custno, name, state, state_norm, sub_type, regdate) values ($1, $2, $2, $3, $3, $4, $5) on conflict do nothing', [orgId, c, st, '1Y', `${ys[0]}-04-01`]);
	for (const y of ys) await q('insert into kalyan_customer_years (org_id, custno, year, sub_type, paid_on, state) values ($1, $2, $3, $4, $5, $6) on conflict do nothing', [orgId, c, y, '1Y', `${y}-04-02`, st]);
}
const flow = await call('GET', '/api/kalyan/insight?scope=current&year=2093');
assert.equal(flow.status, 200);
assert.deepEqual(
	(({ active, new: n, renewed, came_back, lost, retention }) => ({ active, n, renewed, came_back, lost, retention }))(flow.data.current),
	{ active: 3, n: 1, renewed: 1, came_back: 1, lost: 1, retention: 50 });
const y92 = flow.data.years.find((r: any) => r.year === 2092);
assert.equal(y92.active, 2); assert.equal(y92.new, 1); assert.equal(y92.lost, 1);
assert.equal(flow.data.previous.year, 2092);
const all = await call('GET', '/api/kalyan/insight?scope=all&year=2093');
assert.ok(all.data.all.total >= 4);
const geoRes = await call('GET', '/api/kalyan/geo?scope=current&year=2093');
assert.equal(geoRes.status, 200);
const raj = geoRes.data.states.find((s: any) => s.k === 'Rajasthan');
const bih = geoRes.data.states.find((s: any) => s.k === 'Bihar');
assert.equal(raj.active[2092], 2); assert.equal(raj.lost[2093], 1); assert.equal(bih.active[2093], 2); assert.equal(bih.new[2093], 1); assert.equal(bih.renewed[2093] || 0, 0);
assert.ok(geoRes.data.years.includes(2093));
const geoState = await call('GET', '/api/kalyan/geo?scope=all&year=2093&state=Bihar');
assert.equal(geoState.data.state, 'Bihar');
await q("delete from kalyan_customer_years where org_id = $1 and custno like 'T91%'", [orgId]);
await q("delete from kalyan_customers where org_id = $1 and custno like 'T91%'", [orgId]);

// ── full-data tables and dashboards ──
const sets = await call('GET', '/api/datasets');
assert.deepEqual(sets.data.map((d: any) => d.name).sort(), ['kalyan_dispatch', 'links', 'orders', 'stock_branch', 'stock_hq', 'suchi']);
for (const d of sets.data) {
	const r = await call('GET', `/api/datasets/${d.name}/rows?limit=5`);
	assert.equal(r.status, 200, `${d.name}: ${JSON.stringify(r.data)}`);
	const f = d.cols.find((c: any) => c.facet);
	assert.equal((await call('GET', `/api/datasets/${d.name}/facet/${f.key}`)).status, 200, `${d.name} facet`);
}
const suchiData = await call('GET', '/api/datasets/suchi/rows?sort=price&dir=desc&limit=3');
assert.ok(suchiData.data.total > 0);
assert.ok(suchiData.data.rows[0].price >= suchiData.data.rows[suchiData.data.rows.length - 1].price, 'sorted by price, highest first');
const filtered = await call('GET', `/api/datasets/suchi/rows?f.code=${encodeURIComponent(suchiData.data.rows[0].code)}`);
assert.equal(filtered.data.total, 1);
assert.equal((await call('GET', '/api/datasets/suchi/rows?sort=nosuchcolumn;drop')).status, 200, 'unknown sort falls back');
assert.equal((await call('GET', '/api/datasets/nope/rows')).status, 404);
assert.equal((await call('GET', '/api/datasets/suchi/facet/nope')).status, 400);
const xl = await handle(new Request('http://x/api/datasets/suchi/rows?format=xlsx', { headers: { authorization: `Bearer ${token}` } }));
assert.equal(xl.status, 200);
assert.match(xl.headers.get('content-type') || '', /spreadsheet/);
for (const path of ['/api/insight/stock?scope=hq', '/api/insight/stock?scope=branch', '/api/insight/orders', '/api/insight/orders?days=30', '/api/insight/kalyan-dispatch', '/api/insight/suchi', '/api/insight/links']) {
	const r = await call('GET', path);
	assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.data)}`);
}
assert.equal((await one<any>("select pin_state('273005') as s")).s, 'Uttar Pradesh');

// ── signature: the logo beside the signature lines, the closing line kept in the text ──
{
	const sigSet = signatureSettings({ replySignature: 'Regards,\nCustomer Service\nGita Press, Gorakhpur' });
	const body = 'Dear Ram ji,\n\nYour order is on its way: https://www.indiapost.gov.in\n\nRegards,\nCustomer Service\nGita Press, Gorakhpur';
	const out = composeOutgoing(body, sigSet, HEAD_OFFICE, 'Gita Press, Gorakhpur');
	assert.match(out.html, /Regards,<table/, 'closing stays in the text, block follows');
	assert.match(out.html, /<img src="cid:gitapress-logo"[^>]*>.*Customer Service/s, 'logo beside the signature lines');
	assert.match(out.html, /P\.O\. Gita Press, Gorakhpur 273005/);
	assert.match(out.html, /<a href="https:\/\/www\.indiapost\.gov\.in"/, 'links in the reply are clickable');
	assert.equal((out.html.match(/Gita Press, Gorakhpur<\//g) || []).length, 1, 'the signature already names the head office, so it is not repeated');
	assert.equal(out.inline.length, 1);
	assert.ok(out.text.startsWith(body) && out.text.includes('273005'), 'plain text keeps the same words');
	const noLogo = composeOutgoing(body, { ...sigSet, logo: false }, HEAD_OFFICE);
	assert.ok(!noLogo.html.includes('cid:') && noLogo.inline.length === 0);
	const bare = composeOutgoing(body, { ...sigSet, footer: false }, null);
	assert.match(bare.html, /cid:gitapress-logo/); assert.ok(!bare.html.includes('273005'));
	const edited = composeOutgoing('Dear Ram ji,\n\nThank you.\nShyam', sigSet, HEAD_OFFICE);
	assert.match(edited.html, /Thank you\.<br>Shyam<div style="margin-top:18px/, 'signature edited out: logo and address go under the reply');
	const hi = splitBody(`आदरणीय जी,\n\nधन्यवाद।\n\n${DEFAULT_SIGNATURE_HI}`, [sigSet.en, sigSet.hi]);
	assert.equal(hi?.closing, 'सादर,'); assert.deepEqual(hi?.lines, ['ग्राहक सेवा', 'गीताप्रेस, गोरखपुर']);
	const esc = composeOutgoing('Hi <b>x</b>\n\nRegards,\nA & B', { ...sigSet, en: 'Regards,\nA & B' }, null);
	assert.ok(esc.html.includes('&lt;b&gt;') && esc.html.includes('A &amp; B'), 'text is escaped');
}
const sigPrev = await call('POST', '/api/settings/signature/preview', { replySignature: 'Regards,\nKalyan Office', replyLogo: true, hindi: false });
assert.equal(sigPrev.status, 200);
assert.match(sigPrev.data.html, /\/brand\/gitapress-logo\.png/); assert.match(sigPrev.data.html, /Kalyan Office/);
const anyDraft = await one<any>('select id from reply_drafts where org_id=$1 order by id limit 1', [orgId]);
if (anyDraft) {
	const dp = await call('GET', `/api/drafts/${anyDraft.id}/preview`);
	assert.equal(dp.status, 200); assert.match(dp.data.html, /gitapress-logo\.png/);
}
const patched = await call('PATCH', '/api/settings', { settings: { replySignatureHi: 'सादर,\nकल्याण कार्यालय', replyLogo: false } });
assert.equal(patched.status, 200, JSON.stringify(patched.data));
const os = (await getOrg(orgId, true)).settings as any;
assert.equal(os.replySignatureHi, 'सादर,\nकल्याण कार्यालय'); assert.equal(os.replyLogo, false);
await call('PATCH', '/api/settings', { settings: { replySignatureHi: '', replyLogo: true } });

// ── Settings → AI: Claude only, a model for reading and one for replies, encrypted key; .env is the fallback ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	process.env.AI_PROVIDER = 'heuristic'; delete process.env.ANTHROPIC_API_KEY;
	const fakeKey = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
	assert.equal((await call('PUT', '/api/settings/ai', { provider: 'gemini' })).status, 400, 'Gemini is no longer offered');
	assert.equal((await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicModel: 'bad model!' })).status, 400, 'model names are checked');
	assert.equal((await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicKey: 'short' })).status, 400, 'obviously wrong keys are refused');
	// Claude chosen without a key: no AI, not a failing call
	await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicModel: 'claude-haiku-5-5' });
	assert.equal(aiProvider(), 'heuristic');
	const t = await call('POST', '/api/settings/ai/test', {});
	assert.equal(t.data.ok, false); assert.match(t.data.message, /No API key/);
	const saved = await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicModel: 'claude-haiku-5-5', draftModel: 'claude-sonnet-5-5', anthropicKey: fakeKey });
	assert.equal(saved.status, 200, JSON.stringify(saved.data));
	assert.equal(saved.data.effective.provider, 'anthropic'); assert.equal(saved.data.effective.model, 'claude-haiku-5-5'); assert.equal(saved.data.effective.draftModel, 'claude-sonnet-5-5');
	assert.ok(!JSON.stringify(saved.data).includes(fakeKey), 'the key is never sent back'); assert.equal(saved.data.keys.anthropic.hint, '…abcd');
	assert.equal(saved.data.keys.gemini, undefined, 'no Gemini key');
	const raw = (await one<any>("select value::text as v from app_settings where key='ai'")).v;
	assert.ok(!raw.includes(fakeKey), 'the key is stored encrypted');
	assert.equal(aiProvider(), 'anthropic'); assert.equal(aiModel(), 'claude-haiku-5-5'); assert.equal(aiModel('draft'), 'claude-sonnet-5-5');
	const audits = await one<any>("select count(*)::int n from audit_log where action='settings.ai' and details::text like $1", [`%${fakeKey}%`]).catch(() => ({ n: 0 }));
	assert.equal(audits.n, 0, 'the key is not in the audit log');
	// defaults: Haiku reads, Sonnet writes
	await call('PUT', '/api/settings/ai', { anthropicModel: '', draftModel: '' });
	assert.equal(aiModel(), 'claude-haiku-5-5'); assert.equal(aiModel('draft'), 'claude-sonnet-5-5');
	// an installation that had chosen Gemini falls back to .env
	await q(`update app_settings set value = value || '{"provider":"gemini"}'::jsonb where key='ai'`); await loadAiConfig(true);
	assert.equal(aiConfig().provider, 'env');
	// remove the saved key and go back to .env
	await call('PUT', '/api/settings/ai', { provider: 'env', anthropicKey: null, anthropicModel: '' });
	const back = await call('GET', '/api/settings/ai');
	assert.equal(back.data.keys.anthropic.set, false); assert.equal(back.data.provider, 'env');
	assert.equal(aiProvider(), 'heuristic');
	process.env.ANTHROPIC_API_KEY = 'sk-ant-ENV-key-0000000000000000000000';
	process.env.AI_PROVIDER = 'anthropic';
	await loadAiConfig(true);
	assert.equal(aiProvider(), 'anthropic', '.env still works when Settings says "as in .env"');
	assert.equal((await call('GET', '/api/settings/ai')).data.keys.anthropic.source, 'env');
	process.env.AI_PROVIDER = 'gemini';
	assert.equal(aiProvider(), 'anthropic', 'AI_PROVIDER=gemini in an old .env uses Claude when its key is there');
	for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
	await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
}

// ── threads the rules engine analysed are analysed again by the AI (a stand-in Claude answers here) ──
{
	const realFetch = globalThis.fetch;
	let calls = 0, fail = false;
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		calls++;
		if (fail) return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 400 });
		return claudeAnswer();
	};
	try {
		await q("update conversations set analysis_model='remail-heuristic-v1', ai_retry_at=null, needs_analysis=false where org_id=$1 and message_count > 0", [orgId]);
		const auto = await one<any>('select id from conversations where org_id=$1 and message_count > 0 order by id limit 1', [orgId]);
		await q('update conversations set is_automated=true where id=$1', [auto.id]);
		const before = await analysisCoverage(orgId);
		assert.equal(before.aiOn, false, 'no AI yet'); assert.ok(before.by_rules > 0);
		assert.equal(await analysePending(orgId, 50), 0, 'without an AI nothing is analysed again');
		// switch to Claude in Settings, automated mail excluded
		assert.equal((await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicModel: 'claude-haiku-5-5', anthropicKey: 'sk-ant-TEST-not-a-real-key-1234567890abcd', analyseAll: false })).status, 200);
		const cov = await call('GET', '/api/settings/ai/coverage');
		assert.equal(cov.data.aiOn, true); const autoCount = (await one<any>('select count(*)::int n from conversations where org_id=$1 and message_count > 0 and is_automated', [orgId])).n;
		assert.ok(autoCount >= 1); assert.equal(cov.data.waiting_for_ai, cov.data.by_rules - autoCount, 'automated threads wait only when analyseAll is on');
		const n1 = await analysePending(orgId, 100);
		assert.ok(n1 > 0 && calls > 0, 'rules threads were analysed by the AI');
		const left = await one<any>("select count(*) filter (where analysis_model like 'remail-heuristic%')::int as rules, count(*) filter (where analysis_model = 'claude-haiku-5-5')::int as ai from conversations where org_id=$1 and message_count > 0", [orgId]);
		assert.equal(left.rules, autoCount, 'only the automated threads stay with the rules'); assert.ok(left.ai >= n1);
		assert.equal((await one<any>('select analysis_model from conversations where id=$1', [auto.id])).analysis_model, 'remail-heuristic-v1');
		// automated mail too
		await call('PUT', '/api/settings/ai', { analyseAll: true });
		await analysePending(orgId, 100);
		assert.equal((await one<any>('select analysis_model from conversations where id=$1', [auto.id])).analysis_model, 'claude-haiku-5-5', 'automated mail is analysed by the AI when switched on');
		// a failing AI does not loop: each thread is tried once, then waits 30 minutes
		await q("update conversations set analysis_model='remail-heuristic-v1', ai_retry_at=null where org_id=$1 and message_count > 0", [orgId]);
		fail = true; calls = 0;
		const n2 = await analysePending(orgId, 100);
		const tried = calls;
		assert.ok(n2 > 0);
		assert.equal(await analysePending(orgId, 100), 0, 'not picked again straight away');
		assert.equal(calls, tried);
		const queued = await call('POST', '/api/settings/ai/reanalyse', {});
		assert.equal(queued.status, 200); assert.ok(queued.data.queued > 0, 'the button queues them again at once');
		fail = false;
	} finally {
		(globalThis as any).fetch = realFetch;
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}

// ── the mail trail includes replies sent from Gita Mail that Gmail has not synced back yet, once ──
{
	const conv = await one<any>("select c.id, (select mailbox_id from emails e where e.conversation_id=c.id limit 1) as mb from conversations c where c.org_id=$1 and c.message_count > 0 order by c.id limit 1", [orgId]);
	await q("update conversations set needs_analysis=false, analysis_model='claude-haiku-5-5' where id=$1", [conv.id]);
	const d = await one<any>(`insert into reply_drafts (org_id, conversation_id, body, generated_body, status, sent_at, provider_message_id, send_mailbox_id, to_addresses, subject)
		values ($1, $2, 'Dear reader,\nYour books were sent.\nRegards', '', 'sent', now(), 'trail-test-1', $3, '{reader@example.com}', 'Re: test') returning id`, [orgId, conv.id, conv.mb]);
	const t1 = await call('GET', `/api/emails/${conv.id}`);
	const app = t1.data.emails.filter((e: any) => e.from_app);
	assert.equal(app.length, 1, 'the sent reply is in the trail'); const times = t1.data.emails.map((e: any) => new Date(e.sent_at).getTime());
	assert.deepEqual(times, [...times].sort((a, b) => a - b), 'in date order');
	await q(`insert into emails (org_id, mailbox_id, conversation_id, provider_message_id, direction, from_address, subject, body_text, body_clean, sent_at, dedup_key, content_hash)
		values ($1, $2, $3, 'trail-test-1', 'outbound', 'books@gitapress.org', 'Re: test', 'Dear reader', 'Dear reader', now(), 'trail-test-1', 'trail-test-1')`, [orgId, conv.mb, conv.id]).catch((e) => { throw new Error(`insert email: ${e.message}`); });
	const t2 = await call('GET', `/api/emails/${conv.id}`);
	assert.equal(t2.data.emails.filter((e: any) => e.from_app).length, 0, 'once Gmail has it, it is shown once');
	await q("delete from emails where provider_message_id='trail-test-1'"); await q('delete from reply_drafts where id=$1', [d.id]);
}

// ── AI only: the rules engine is not used unless chosen; waiting emails are not in the Emails tabs ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	let fail = false;
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		if (fail) return new Response(JSON.stringify({ error: { message: 'model overloaded' } }), { status: 400 });
		return claudeAnswer();
	};
	try {
		// the one-time clean-up: rules analysis and its untouched drafts go, edited drafts stay, the emails wait for the AI
		const convs = await q<any>('select id from conversations where org_id=$1 and message_count > 0 order by id limit 2', [orgId]);
		await q("update conversations set analysis_model='remail-heuristic-v1', needs_analysis=false where id = any($1)", [convs.map((c: any) => c.id)]);
		await q("delete from reply_drafts where conversation_id = any($1)", [convs.map((c: any) => c.id)]);
		await q(`insert into reply_drafts (org_id, conversation_id, body, generated_body, model, edited, status) values ($1, $2, 'rules draft', '', 'remail-heuristic-v1', false, 'draft'), ($1, $3, 'my edits', '', 'remail-heuristic-v1', true, 'draft')`, [orgId, convs[0].id, convs[1].id]);
		const m018 = migrations.find((m) => m.id === '018_ai_only_remove_rules_analysis')!;
		await q(m018.sql);
		const after = await q<any>('select c.id, c.needs_analysis, c.analysis_model, (select count(*)::int from reply_drafts d where d.conversation_id=c.id) as drafts from conversations c where c.id = any($1) order by c.id', [convs.map((c: any) => c.id)]);
		assert.ok(after.every((r: any) => r.needs_analysis && r.analysis_model === null), 'rules analysis removed, waiting for the AI');
		assert.equal(after[0].drafts, 0, 'untouched rules draft removed'); assert.equal(after[1].drafts, 1, 'edited draft kept');

		// no AI set up and the rules engine not chosen: nothing is analysed, everything waits, nothing shows in Emails
		delete process.env.AI_PROVIDER; delete process.env.ANTHROPIC_API_KEY;
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		assert.equal(rulesRequested(), false);
		await q('update conversations set needs_analysis=true, ai_retry_at=null where org_id=$1 and message_count > 0', [orgId]);
		assert.equal(await analysePending(orgId, 100), 0, 'no rules analysis without being asked');
		assert.equal((await one<any>("select count(*)::int n from conversations where org_id=$1 and analysis_model like 'remail-heuristic%' and not needs_analysis", [orgId])).n, 0);
		const listNone = await call('GET', '/api/emails?tab=all&showSent=1');
		assert.equal(listNone.data.total, 0, 'waiting emails are not in the Emails tabs');
		const metaNone = await call('GET', '/api/emails/meta');
		assert.equal(metaNone.data.counts.length, 0, 'nor in the counts'); assert.equal(metaNone.data.waitingForAi, undefined, 'no waiting tab');
		assert.equal((await call('GET', '/api/emails/waiting')).status, 404, 'no list of waiting emails in Emails');
		const waitingOne = await one<any>("select id, analysis_pending_reason from conversations where org_id=$1 and needs_analysis order by id limit 1", [orgId]);
		assert.match(waitingOne.analysis_pending_reason, /No AI is set up/);
		const one1 = await call('GET', `/api/emails/${waitingOne.id}`);
		assert.equal(one1.status, 404, 'a waiting email cannot be opened'); assert.match(one1.data.error, /not been analysed by the AI/);
		const covNone = await call('GET', '/api/settings/ai/coverage');
		assert.ok(covNone.data.waiting_for_ai > 0, 'Settings → AI shows how many are waiting');

		// the AI fails: still waiting (not rules), tried again later (failing before saving: saving starts the worker)
		fail = true;
		await call('PUT', '/api/settings/ai', { provider: 'anthropic', anthropicModel: 'claude-haiku-5-5', anthropicKey: 'sk-ant-TEST-not-a-real-key-1234567890abcd', analyseAll: true });
		await q('update conversations set ai_retry_at=null where org_id=$1', [orgId]);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
		await analysePending(orgId, 3);
		assert.equal((await one<any>("select count(*)::int n from conversations where org_id=$1 and analysis_model like 'remail-heuristic%'", [orgId])).n, 0, 'a failed AI call never leaves a rules analysis');
		assert.equal((await call('GET', '/api/emails?tab=all&showSent=1')).data.total, 0);
		fail = false;

		// the AI analyses them: they appear in Emails with their reply
		await q('update conversations set ai_retry_at=null where org_id=$1', [orgId]);
		await clearAiPause();
		let rounds = 0;
		while ((await analysePending(orgId, 100)) > 0 && rounds++ < 5);
		await enrichPending(orgId);
		const listAi = await call('GET', '/api/emails?tab=all&showSent=1');
		assert.ok(listAi.data.total > 0, 'analysed by the AI: shown');
		assert.equal((await call('GET', '/api/settings/ai/coverage')).data.waiting_for_ai, 0, 'nothing waiting');
		const shown = await call('GET', `/api/emails/${listAi.data.rows[0].id}`);
		assert.equal(shown.status, 200); assert.equal(shown.data.ready, true);
		// Rules only, when chosen, works as before
		await call('PUT', '/api/settings/ai', { provider: 'heuristic' });
		assert.equal(rulesRequested(), true);
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}
// ── acceptance 1 and 2: Claude sorts emails (a stand-in Claude answers here); corrections and Needs review ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	const prompts: { system: string; user: string }[] = [];
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		const body = JSON.parse(init.body);
		const system = (Array.isArray(body.system) ? body.system.map((x: any) => x.text).join('\n') : body.system) || '';
		const user = String(body.messages?.[0]?.content || '');
		prompts.push({ system, user });
		const msgs = user.slice(user.indexOf('Messages (oldest first)'));
		if (/Kotak/i.test(msgs)) return claudeAnswer({ category: 'vendor', confidence: 0.95, reasoning: 'A bank offering to open accounts for Gita Press; not a book order.' }, { business_category: 'sales_proposal' });
		if (/where is my parcel/i.test(msgs)) return claudeAnswer({ category: 'order_status', confidence: 0.9, order_numbers: ['GPHO 990001'], reasoning: 'Asks where an order already placed is.' });
		if (/free of charge/i.test(msgs)) return claudeAnswer({ category: 'retail_order', sub_tag: 'free_books', confidence: 0.9, books: [{ title: 'Sundarkand', code: '', qty: 1, qty_stated: false }] });
		if (/copies of Sundarkand/i.test(msgs)) return claudeAnswer({ category: 'bulk_order', confidence: 0.92, books: [{ title: 'Sundarkand', code: '', qty: 50, qty_stated: true }, { title: 'Hanuman Chalisa', code: '', qty: 0, qty_stated: false }] });
		return claudeAnswer({ category: 'bulk_order', confidence: 0.4, needs_review: true, review_reason: 'Mentions books and a temple but does not clearly ask to buy.' });
	};
	try {
		process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true); await clearAiPause();
		await q('update conversations set needs_analysis=false where org_id=$1', [orgId]);
		const kotak = await send('rm.corporate@kotak.example.com', 'Kotak Mahindra Bank', 'Proposal: corporate account opening for Gita Press', 'Dear Sir, Kotak Mahindra Bank would like to propose a corporate current account and salary accounts for your staff. We can also offer a bulk payment solution for your orders. Please share a convenient time.');
		const track = await send('meera.track@example.com', 'Meera', 'Order GPHO_990001', 'Namaste, I ordered books last week (order GPHO_990001). Where is my parcel? Please send the tracking number.');
		const free = await send('free.books@example.com', 'Suresh', 'Books for our village library', 'Please send Sundarkand free of charge for our village library.');
		const bulk = await send('mandir.bulk@example.com', 'Ram Mandir Samiti', 'Order for our yagya', 'We need 50 copies of Sundarkand and some Hanuman Chalisa for the yagya. Please tell us the cost.');
		const unsure = await send('unsure@example.com', 'Gopal', 'Temple event', 'We are holding a big event at our temple next month with many devotees and Gita Press books.');
		await clearAiPause();
		let rounds = 0;
		while ((await analysePending(orgId, 50)) > 0 && rounds++ < 5);
		await enrichPending(orgId, Date.now() + 60_000);
		assert.ok(prompts.length >= 5, 'Claude was asked');
		assert.match(prompts[0].system, /There must be an explicit request to purchase books in bulk/, 'the bulk-order rule is in every analysis');
		assert.match(prompts[0].system, /banks \(account opening/, 'vendors are defined');

		const k = await get(kotak.id);
		assert.equal(k.primary_group, 'vendor', 'acceptance 1: the Kotak Bank proposal is a vendor, not a bulk order');
		assert.equal(k.not_for_reply, true, 'vendors are not for reply');
		assert.ok(!(await one<any>('select 1 as x from bulk_requests where conversation_id=$1', [kotak.id])), 'and not in Bulk orders');
		assert.ok((await call('GET', '/api/emails?tab=vendor')).data.rows.some((r: any) => r.id === kotak.id), 'it is in the Vendor tab');
		assert.ok(!(await call('GET', '/api/emails?tab=bulk_order')).data.rows.some((r: any) => r.id === kotak.id));

		const t2 = await get(track.id);
		assert.equal(t2.primary_group, 'order_status', 'acceptance 2: a tracking enquiry is Order status / tracking, not a bulk order');
		assert.equal(t2.ai_extract.order_numbers[0], 'GPHO 990001'); assert.equal(t2.ai_extract.language, 'en');
		const f2 = await get(free.id);
		assert.equal(f2.primary_group, 'retail_order'); assert.deepEqual(f2.sub_tags, ['free_books'], 'free-book requests are a retail sub-tag');
		const b2 = await get(bulk.id);
		assert.equal(b2.primary_group, 'bulk_order');
		assert.deepEqual(b2.ai_extract.books.map((x: any) => [x.title, x.qty, x.qty_stated]), [['Sundarkand', 50, true], ['Hanuman Chalisa', 1, false]], 'quantities read; none stated means 1, flagged');

		// Needs review: Claude's reason is shown; one click corrects it and the correction becomes an example
		const u = await get(unsure.id);
		assert.equal(u.needs_review, true); assert.match(u.review_reason, /does not clearly ask to buy/);
		const rv = await call('GET', '/api/emails?tab=needs_review');
		assert.ok(rv.data.rows.some((r: any) => r.id === unsure.id && /clearly/.test(r.review_reason)), 'in the Needs review tab with the reason');
		assert.ok((await call('GET', '/api/emails/meta')).data.needsReview >= 1);
		assert.equal((await call('PATCH', `/api/emails/${unsure.id}`, { primary_group: 'others', sub_tags: [] })).status, 200);
		const u2 = await get(unsure.id);
		assert.equal(u2.needs_review, false); assert.equal(u2.primary_group, 'others'); assert.equal(u2.group_locked, true);
		const corr = await one<any>('select * from classification_corrections where conversation_id=$1', [unsure.id]);
		assert.equal(corr.from_category, 'bulk_order'); assert.equal(corr.to_category, 'others');
		assert.ok(!(await call('GET', '/api/emails?tab=needs_review')).data.rows.some((r: any) => r.id === unsure.id), 'out of Needs review');
		// "Claude is right" also clears it, without a correction
		await q('update conversations set needs_review=true where id=$1', [b2.id]);
		await call('PATCH', `/api/emails/${b2.id}`, { reviewed: true });
		assert.equal((await get(b2.id)).needs_review, false);
		assert.equal((await one<any>('select count(*)::int n from classification_corrections where conversation_id=$1', [b2.id])).n, 0);

		// unanswered emails are read again by a new version of the analysis, and stay visible meanwhile; corrections go in the prompt
		await q('update conversations set analysis_version=1, ai_retry_at=null where id=$1', [track.id]);
		assert.ok((await call('GET', '/api/emails?tab=order_status')).data.rows.some((r: any) => r.id === track.id), 'still shown while waiting to be read again');
		prompts.length = 0;
		await analysePending(orgId, 50);
		assert.equal((await get(track.id)).analysis_version, 2, 'read again');
		const p2 = prompts.find((x) => /where is my parcel/i.test(x.user));
		assert.ok(p2 && /Corrections made by Gita Press staff/.test(p2.user) && /Temple event/.test(p2.user), 'corrections are examples in the prompt');
		assert.equal((await get(unsure.id)).primary_group, 'others', 'a tab set by hand is not changed by Claude');
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}

// ── acceptance 3–7 and the editable price table: Claude composes from the facts (a stand-in Claude answers here) ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	const composeCalls: { system: string; user: string; model: string }[] = [];
	let composeMode: 'good' | 'english' | 'quotation' = 'good';
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		const body = JSON.parse(init.body);
		const system = (Array.isArray(body.system) ? body.system.map((x: any) => x.text).join('\n') : body.system) || '';
		const user = String(body.messages?.[0]?.content || '');
		if (!body.tools) {
			composeCalls.push({ system, user, model: body.model });
			const facts = user.split('item and the {{PRICE_TABLE}} line):\n')[1] || '';
			const hindi = /Reader's language: Hindi/.test(user);
			const lines = facts.split('\n');
			const extra = composeMode === 'english' ? 'We are glad to help you with your order today, dear reader.' : composeMode === 'quotation' ? 'Please find our formal quotation below.' : hindi ? 'आपकी सहायता करके हमें प्रसन्नता होगी।' : 'We are glad to help.';
			const text = [lines[0], '', extra, ...lines.slice(1)].join('\n');
			return new Response(JSON.stringify({ content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
		}
		const msgs = user.slice(user.indexOf('Messages (oldest first)'));
		if (/पुस्तकालय/.test(msgs)) return claudeAnswer({ category: 'retail_order', sub_tag: 'free_books', language: 'hi', confidence: 0.9, books: [{ title: 'Test Bhajan Sangrah', code: '', qty: 1, qty_stated: false }] });
		if (/library free/i.test(msgs)) return claudeAnswer({ category: 'retail_order', sub_tag: 'free_books', language: 'en', confidence: 0.9, books: [{ title: 'Test Bhajan Sangrah', code: '', qty: 1, qty_stated: false }] });
		if (/satsang/i.test(msgs)) return claudeAnswer({ category: 'bulk_order', language: 'en', confidence: 0.9, books: [
			{ title: 'Test Gita Tattva Vivechani', code: '9901', qty: 50, qty_stated: true }, { title: 'Test Bhajan Sangrah', code: '', qty: 100, qty_stated: true },
			{ title: 'परीक्षा', code: '9903', qty: 20, qty_stated: true }, { title: 'Test Bhajan Sangrah', code: '9902', qty: 0, qty_stated: false }] });
		if (/मूल्य बताएं/.test(msgs)) return claudeAnswer({ category: 'retail_order', language: 'hi', confidence: 0.9, books: [{ title: 'Test Gita Tattva Vivechani', code: '9901', qty: 2, qty_stated: true }] });
		return claudeAnswer({ category: 'others', confidence: 0.9 });
	};
	try {
		process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true); await clearAiPause();
		await q('update conversations set needs_analysis=false where org_id=$1', [orgId]);
		const freeHi = await send('free.hi@example.com', 'रमेश', 'पुस्तकालय हेतु पुस्तकें', 'नमस्ते, कृपया हमारे गाँव के पुस्तकालय के लिए परीक्षा भजन की पुस्तकें निःशुल्क भेजें।');
		const freeEn = await send('free.en@example.com', 'Ramesh', 'Books for a library', 'Please send Test Bhajan Sangrah to our village library free of charge.');
		const qty = await send('satsang@example.com', 'Satsang Mandal', 'Books for satsang', 'For our satsang we need 50 copies of Test Gita Tattva Vivechani, Test Bhajan Sangrah – 100 nos, code 9903 २० प्रति, and some more Bhajan Sangrah.');
		const hiPrice = await send('mulya@example.com', 'सुरेश शर्मा', 'पुस्तक का मूल्य', 'कृपया तत्त्व विवेचनी की दो प्रतियों का मूल्य बताएं।');
		let rounds = 0;
		while ((await analysePending(orgId, 50)) > 0 && rounds++ < 5);
		await enrichPending(orgId, Date.now() + 60_000);
		const composed = await (await import('../server/email/compose')).composePending(orgId, Date.now() + 60_000, 20);
		assert.ok(composed >= 4, `Claude composed the replies (${composed})`);
		assert.ok(composeCalls.every((c) => c.model === 'claude-sonnet-5-5'), 'replies are written with the draft model');
		assert.match(composeCalls[0].system, /Never use the words "quotation"/); assert.match(composeCalls[0].system, /Never state stock counts/);

		// acceptance 3: Hindi in, Hindi out; English in, English out
		const dHi = await draftOf(hiPrice.id), dEn = await draftOf(freeEn.id);
		assert.match(dHi.model, /^compose:/); assert.match(dHi.body, /आपकी सहायता करके हमें प्रसन्नता होगी।/);
		assert.match(dHi.body, /^आदरणीय/, 'Hindi greeting'); assert.ok(!/\bDear\b|Thank you|Payment can be made/.test(dHi.body), 'no English sentences in a Hindi reply');
		assert.match(dEn.body, /^Dear/); assert.ok(!/आदरणीय|धन्यवाद/.test(dEn.body), 'no Hindi in an English reply');
		assert.ok(checkComposed('आदरणीय जी,\n\nनमस्ते।', 'Dear Sir,\n\nThank you for writing to us.', { hindi: true, freeBooks: false }).some((p) => /Hindi/.test(p)), 'an English reply to a Hindi email is refused');
		// acceptance 4: the exact free-books wording, in each language
		assert.ok(dEn.body.includes(FREE_BOOKS_EN), 'English free-books wording');
		assert.ok((await draftOf(freeHi.id)).body.includes(FREE_BOOKS_HI), 'Hindi free-books wording');
		assert.ok(checkComposed(`Dear Sir,\n\n${FREE_BOOKS_EN}`, 'Dear Sir,\n\nWe cannot send free books.', { hindi: false, freeBooks: true }).length > 0, 'a reply without the exact wording is refused');
		// acceptance 5: quotation wording is refused
		composeMode = 'quotation';
		const rq = await (await import('../server/email/compose')).composeDraft(qty.id);
		assert.equal(rq.ok, false); assert.ok(rq.problems.some((p) => /quotation/.test(p)));
		assert.ok(!QUOTATION_WORDS.test((await draftOf(qty.id)).body), 'the reply built from the records is kept');
		composeMode = 'english';
		const rh = await (await import('../server/email/compose')).composeDraft(hiPrice.id);
		assert.equal(rh.ok, false, 'an English reply to a Hindi email is not used'); assert.match((await draftOf(hiPrice.id)).compose_error, /Hindi/);
		composeMode = 'good';

		// acceptance 6: quantities as the reader wrote them; none given → 1, flagged
		const qc = await get(qty.id);
		assert.equal(qc.primary_group, 'bulk_order');
		const items = Object.fromEntries((qc.price_items as any[]).map((i) => [i.code, i]));
		assert.equal(items['9901'].qty, 50, '"50 copies of …"'); assert.equal(items['9901'].qty_stated, true);
		assert.equal(items['9902'].qty, 101, '"– 100 nos" (matched by title) plus one more without a quantity');
		assert.equal(items['9903'].qty, 20, '"२० प्रति"');
		const flagT = (await call('GET', `/api/emails/${hiPrice.id}`)).data.prices;
		assert.equal(flagT.lines[0].qty, 2);
		const free1 = (await call('GET', `/api/emails/${freeEn.id}`)).data.prices;
		assert.deepEqual(free1.defaultQty, ['9902'], 'quantity not stated → 1 and flagged for the UI');
		// acceptance 7: availability words, never counts
		const qOut = await outgoingFor(orgId, qty.id, (await draftOf(qty.id)).body);
		assert.match((await draftOf(qty.id)).body, /Test Out Of Stock: \[\[ok: Currently unavailable\]\]/);
		assert.ok(!STOCK_COUNT.test(qOut.text) && !/\b120\b|\b30 copies/.test(qOut.text));

		// the price table: edit books and quantities; prices come from the book list; Recompose uses the table
		const ed = await call('PUT', `/api/emails/${qty.id}/price-items`, { items: [{ code: '9901', qty: 7, unit: 1 }, { code: '9902', qty: 3 }] });
		assert.equal(ed.status, 200, JSON.stringify(ed.data));
		assert.equal(ed.data.lines[0].unit, 450, 'the unit price is the book list price, whatever is sent');
		assert.equal(ed.data.bookValue, 7 * 450 + 3 * 80); assert.equal(ed.data.edited, true);
		const found = await call('GET', '/api/books/search?q=Bhajan');
		assert.ok(found.data.some((b: any) => b.code === '9902' && b.price === 80), 'catalogue search by title');
		assert.ok((await call('GET', '/api/books/search?q=9901')).data[0].code === '9901', 'and by code');
		composeCalls.length = 0;
		const rc = await call('POST', `/api/emails/${qty.id}/recompose`, { instructions: 'Mention that we can send the books by registered post.' });
		assert.equal(rc.status, 200, JSON.stringify(rc.data)); assert.equal(rc.data.ok, true, JSON.stringify(rc.data.problems));
		assert.match(composeCalls[0].user, /Mention that we can send the books by registered post\./, 'the instructions go to Claude');
		assert.match(composeCalls[0].user, /Test Gita Tattva Vivechani \(code 9901\)\s+7\s+450\.00\s+3,150\.00/, 'Claude sees the edited table');
		assert.equal(rc.data.draft.instructions, 'Mention that we can send the books by registered post.', 'the instructions stay with the reply');
		const out2 = await outgoingFor(orgId, qty.id, rc.data.draft.body);
		assert.match(out2.text, /3,150\.00/); assert.ok(!/9903/.test(out2.text), 'removed books are gone');
		// back to the books in the email
		const back = await call('PUT', `/api/emails/${qty.id}/price-items`, { reset: true });
		assert.equal(back.data.edited, false); assert.ok(back.data.lines.some((l: any) => l.code === '9903'));
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}

// ── acceptance 9: standard documents attached to a reply go out with it; instructions stay in their box ──
{
	const docs = await call('GET', '/api/documents');
	assert.deepEqual(docs.data.slice(0, 4).map((d: any) => d.name), ['Payment information', 'Branch details', 'Discount structure', 'Book list with prices'], 'the four standard documents');
	const pay = docs.data.find((d: any) => d.key === 'payment');
	assert.equal(pay.has_file, true, 'made from Master data the first time'); assert.equal(pay.generated, true);
	const pdfB64 = Buffer.from('%PDF-1.4\n% payment details\n').toString('base64');
	assert.equal((await call('PUT', `/api/documents/${pay.id}`, { fileName: 'notes.txt', data: Buffer.from('hello').toString('base64') })).status, 400, 'only PDFs');
	assert.equal((await call('PUT', `/api/documents/${pay.id}`, { fileName: 'Gita Press payment.pdf', type: 'application/pdf', data: pdfB64 })).status, 200);
	assert.equal((await call('PUT', `/api/documents/${pay.id}`, { name: 'Payment information (bank and UPI)' })).status, 200, 'rename');
	const extra = await call('POST', '/api/documents', { name: 'Kalyan subscription form', fileName: 'kalyan-form.pdf', data: pdfB64 });
	assert.equal(extra.status, 200);
	const conv = (await one<any>(`select d.conversation_id from reply_drafts d join conversations c on c.id=d.conversation_id where d.org_id=$1 and d.status='draft' and d.body not like '%[[provide:%' and cardinality(d.to_addresses) > 0 order by d.id limit 1`, [orgId])).conversation_id;
	const branchDoc = docs.data.find((d: any) => d.key === 'branches');
	await call('DELETE', `/api/documents/${branchDoc.id}`);
	assert.equal((await call('GET', '/api/documents')).data.find((d: any) => d.key === 'branches').has_file, false, 'a deleted PDF is not made again by itself');
	assert.equal((await call('PUT', `/api/emails/${conv}/attachments`, { documentIds: [branchDoc.id] })).status, 400, 'a document without a PDF cannot be attached');
	const att = await call('PUT', `/api/emails/${conv}/attachments`, { documentIds: [pay.id, extra.data.id] });
	assert.equal(att.status, 200); assert.deepEqual(att.data.attachments.map((a: any) => a.name), ['Payment information (bank and UPI)', 'Kalyan subscription form']);
	const shown = await call('GET', `/api/emails/${conv}`);
	assert.equal(shown.data.draft.attachments.length, 2, 'shown as chips on the draft');
	// remove one, as the ✕ on its chip does
	await call('PUT', `/api/emails/${conv}/attachments`, { documentIds: [pay.id] });
	// sending: the PDF goes with the email (Gmail stands in here)
	const gmb = await one<any>(`insert into mailboxes (org_id, provider, address, credentials_enc) values ($1,'gmail','send-test@gitapress.org',$2)
		on conflict (org_id, provider, lower(address)) do update set credentials_enc=excluded.credentials_enc returning id`, [orgId, encrypt(JSON.stringify({ refresh_token: 'test-refresh' }))]);
	await q('update reply_drafts set send_mailbox_id=$2, status=\'draft\' where conversation_id=$1', [conv, gmb.id]);
	const realFetch = globalThis.fetch;
	let raw = '';
	(globalThis as any).fetch = async (url: any, init: any) => {
		const u = String(url);
		if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
		if (u.endsWith('/messages/send')) { raw = Buffer.from(JSON.parse(init.body).raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(); return new Response(JSON.stringify({ id: 'sent-1', threadId: 't' }), { status: 200 }); }
		return realFetch(url, init);
	};
	try {
		const { sendDraft } = await import('../server/drafts');
		const d = await draftOf(conv);
		const res = await sendDraft({ user }, user, d.id, {});
		assert.equal(res.success, true);
		assert.match(raw, /filename="?Gita Press payment\.pdf/, 'the chosen document is attached');
		assert.ok(raw.includes(pdfB64.slice(0, 20)), 'with its content');
		assert.ok(!/kalyan-form\.pdf/.test(raw), 'a removed document is not');
	} finally {
		(globalThis as any).fetch = realFetch;
		await q('delete from mailboxes where id=$1', [gmb.id]).catch(() => {});
	}
	// deleting a document takes it off drafts; a standard one keeps its entry
	await call('DELETE', `/api/documents/${extra.data.id}`);
	assert.equal((await call('GET', '/api/documents')).data.some((d: any) => d.id === extra.data.id), false);
	await call('DELETE', `/api/documents/${pay.id}`);
	const payAfter = (await call('GET', '/api/documents')).data.find((d: any) => d.key === 'payment');
	assert.equal(payAfter.has_file, false); assert.equal(payAfter.name, 'Payment information (bank and UPI)');

	// the four documents made from Master data in the Gita Press style
	const made = await call('POST', '/api/documents/generate', {});
	assert.equal(made.status, 200); assert.equal(made.data.made.length, 4);
	const all4 = (await call('GET', '/api/documents')).data.filter((d: any) => d.key);
	assert.ok(all4.every((d: any) => d.has_file && d.generated), 'all four made');
	const payPdf = await handle(new Request(`http://x/api/documents/${payAfter.id}/file`, { headers: { authorization: `Bearer ${token}` } }));
	const bytes = Buffer.from(await payPdf.arrayBuffer());
	assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
	const { makeStandardPdf } = await import('../server/email/docgen');
	assert.ok((await makeStandardPdf(orgId, 'booklist')).length > 1000);
	assert.equal((await call('POST', '/api/documents/generate', { key: 'kalyan' })).status, 400, 'only the four');
	// Master data changes → the made document is made again; an uploaded PDF is never replaced
	const before = (await one<any>(`select generated_at from documents where org_id=$1 and key='discount'`, [orgId])).generated_at;
	const { refreshGenerated } = await import('../server/email/docgen');
	await new Promise((r) => setTimeout(r, 20));
	await refreshGenerated(orgId, ['discount']);
	assert.ok((await one<any>(`select generated_at from documents where org_id=$1 and key='discount'`, [orgId])).generated_at > before, 'made again');
	const disc = all4.find((d: any) => d.key === 'discount');
	await call('PUT', `/api/documents/${disc.id}`, { fileName: 'our-discount.pdf', data: pdfB64 });
	assert.equal((await one<any>(`select generated from documents where id=$1`, [disc.id])).generated, false, 'an upload replaces the made one');
	await refreshGenerated(orgId, ['discount']);
	assert.equal((await one<any>(`select filename from documents where id=$1`, [disc.id])).filename, 'our-discount.pdf', 'and is not replaced by Master data changes');
}

// ── from the Gita Press operations skills: sets as one line, price change log first, India Post, skills loaded ──
{
	const { ensureSkillData, forgetLoaded } = await import('../server/master/skillData');
	forgetLoaded(orgId); await ensureSkillData(orgId);
	const ops = await call('GET', '/api/master/ops');
	assert.equal(ops.status, 200);
	assert.equal(ops.data.sets.filter((x: any) => x.source === 'combo').length, 55, 'the 55 sets and combos from the skill');
	assert.ok(ops.data.priceChanges.rows > 500, 'the price change log'); assert.ok(ops.data.tariff.countries >= 219, 'India Post tariff');
	const cb48 = ops.data.sets.find((x: any) => x.code === 'CB048');
	assert.deepEqual([cb48.codes, cb48.copies], [['787'], 3], 'a pack of 3 copies');
	// a set made of test books, priced as the sum, one line, available only when every book is
	await q(`insert into book_sets (org_id, set_code, codes, copies, kind, title_en, title_hi, source) values ($1,'CB990',$2,1,'Multi-volume set','Test Set – 2 Volumes','परीक्षा सेट','combo') on conflict (org_id, set_code) do update set codes=excluded.codes`, [orgId, ['9901', '9902']]);
	await q(`insert into book_sets (org_id, set_code, codes, copies, kind, title_en, source) values ($1,'CB991',$2,3,'Quantity pack','Test pack of 3','combo') on conflict (org_id, set_code) do update set codes=excluded.codes, copies=3`, [orgId, ['9902']]);
	const st = await priceTable(orgId, [{ code: 'CB990', qty: 2, qty_stated: true }, { code: 'cb991', qty: 1, qty_stated: true }, { code: '9903', qty: 1, qty_stated: true }], { kind: 'retail' });
	assert.equal(st.lines.length, 3, 'each set is one line');
	assert.equal(st.lines[0].unit, 450 + 80, 'set price = sum of its books'); assert.deepEqual(st.lines[0].parts!.map((x) => x.code), ['9901', '9902']);
	assert.equal(st.lines[0].available, true); assert.equal(st.lines[1].unit, 240, 'pack of 3 = 3 × the book');
	const txt = tableText(st, false);
	assert.match(txt, /Test Set – 2 Volumes \(code CB990\)\s+2\s+530\.00\s+1,060\.00\n\s+Books: 9901 .*; 9902 /, txt);
	assert.match(txt, /3 copies of .*\(9902\)/);
	// a set is unavailable when one of its books is out
	await q(`insert into book_sets (org_id, set_code, codes, copies, source) values ($1,'CB992',$2,1,'combo') on conflict (org_id, set_code) do update set codes=excluded.codes`, [orgId, ['9901', '9903']]);
	assert.equal((await priceTable(orgId, [{ code: 'CB992', qty: 1, qty_stated: true }], { kind: 'retail' })).lines[0].available, false, 'not available: book 9903 is out of stock');
	// the price change log wins over the Suchi
	await q(`insert into price_changes (org_id, code, changed_on, name, prev, cur) values ($1,'9902','2026-11-01','Test Bhajan Sangrah',80,95) on conflict do nothing`, [orgId]);
	const pc = await priceTable(orgId, [{ code: '9902', qty: 1, qty_stated: true }], { kind: 'retail' });
	assert.equal(pc.lines[0].unit, 95); assert.equal(pc.lines[0].priceFrom, 'price change log');
	await q(`delete from price_changes where org_id=$1 and code='9902'`, [orgId]);
	assert.equal((await call('GET', '/api/books/search?q=CB990')).data[0].code, 'CB990', 'sets can be added to the price table by code');
	// postage calculator and uploads
	const pst = await call('GET', '/api/master/ops/postage?country=UK&grams=1200');
	assert.equal(pst.data.country, 'United Kingdom'); assert.equal(pst.data.net, 920); assert.equal(pst.data.total, 920); assert.deepEqual(pst.data.services, ['ITPS']);
	const big = await call('GET', '/api/master/ops/postage?country=Nepal&grams=25000');
	assert.equal(big.data.total, 5930); assert.equal(big.data.packages, 2, 'the tariff gives the packages'); assert.deepEqual(big.data.services, ['Air Parcel']);
	assert.equal((await call('GET', '/api/master/ops/postage?country=Pakistan&grams=500')).data.available, false, 'Pakistan: not available');
	const huge = await call('GET', '/api/master/ops/postage?country=USA&grams=150000');
	assert.equal(huge.data.shipments.length, 2, 'above 100 kg: more than one shipment');
	assert.equal((await call('GET', '/api/master/ops/postage?country=Great%20Britain&grams=1200')).data.country, 'United Kingdom', 'the India Post name finds the country');
	assert.equal((await call('GET', '/api/master/ops/postage?country=Atlantis&grams=1200')).status, 404);
	const { countryInText } = await import('../server/email/postage');
	assert.equal(countryInText('Books to USA\nPlease send 2 copies'), 'USA', 'the country named in the email is used for the postage');
	assert.equal(countryInText('I live in Dubai'), 'UAE');
	assert.equal(countryInText('Sent from London, family in Canada'), null, 'two countries: ask instead of guessing');
	assert.equal(countryInText('Jordan wants Gita'), null);
	const { writeXlsx } = await import('../server/xlsx');
	const b64 = (sheets: any) => Buffer.from(writeXlsx(sheets)).toString('base64');
	const w = await call('POST', '/api/master/ops/weights/upload', { fileName: 'w.xlsx', data: b64([{ name: 'Sheet1', header: ['Book code', 'Book weight (g)'], rows: [['9902', 210]] }]) });
	assert.equal(w.data.books, 1); assert.equal((await one<any>(`select weight_g from book_titles where org_id=$1 and code='9902'`, [orgId])).weight_g, 210);
	const pcu = await call('POST', '/api/master/ops/price-changes/upload', { fileName: 'p.xlsx', data: b64([{ name: 'From March 1, 2026', header: ['Date', 'Code No.', 'Book Name', 'Previous Price', 'Current Price'], rows: [['15-11-2026', '9901', 'Test', 450, 460]] }]) });
	assert.equal(pcu.data.rows, 1);
	assert.equal((await priceTable(orgId, [{ code: '9901', qty: 1, qty_stated: true }], { kind: 'retail' })).lines[0].unit, 460, 'an uploaded change is used at once');
	await q(`delete from price_changes where org_id=$1 and code='9901'`, [orgId]);
	assert.equal((await call('POST', '/api/master/ops/tariff/upload', { fileName: 't.xlsx', data: b64([{ name: 'x', header: ['a'], rows: [['b']] }]) })).status, 400, 'a wrong file is refused');
	// the operations skill is used for every email; the full playbooks are kept, switched off
	const kb = (await call('GET', '/api/kb')).data.entries;
	const ops2 = kb.find((e: any) => e.key === 'ops_playbook');
	assert.ok(ops2.active && ops2.purposes.includes('analysis') && ops2.purposes.includes('compose') && !ops2.groups.length);
	assert.match(ops2.body, /Emails from Amazon itself/);
	assert.match(kb.find((e: any) => e.key === 'sets').body, /CB003: .*books 26, 27/, 'the set list is live knowledge');
	assert.equal(kb.find((e: any) => e.key === 'ref_ops_playbook').active, false); assert.match(kb.find((e: any) => e.key === 'ref_ops_playbook').body, /VC \(Direct Fulfilment\)/);
	const { knowledgeForPrompt } = await import('../server/kb/context');
	(await import('../server/kb/kb')).invalidateKb(orgId);
	const kp = await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'international' });
	assert.match(kp, /Gita Press operations/); assert.match(kp, /India Post postage abroad/);
	assert.ok(!/India Post postage abroad/.test(await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'kalyan' })), 'India Post knowledge only for international emails');
	// the Amazon playbook: its relevant part for every email; SKUs read into the price table; old combo codes kept
	const amz = kb.find((e: any) => e.key === 'amazon_ops');
	assert.ok(amz.active && !amz.groups.length && amz.purposes.includes('analysis') && amz.purposes.includes('compose'), 'Amazon knowledge for every email');
	assert.match(amz.body, /8541 catalogue conflict/); assert.match(amz.body, /full cartons/);
	assert.match(await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'retail_order' }), /Amazon \(from the Amazon inventory playbook\)/);
	assert.ok((await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'international' })).length < 36000, 'nothing is cut off');
	assert.deepEqual(ops.data.sets.filter((x: any) => x.source === 'legacy').map((x: any) => x.code).slice(0, 2), ['CB036', 'CB037'], 'old Amazon combo codes are recognised');
	const { matchTitles, parseSku } = await import('../server/email/prices');
	assert.deepEqual(parseSku('695_pack of 5_PK_5'), { codes: ['695'], pack: 5 }); assert.deepEqual(parseSku('GITAPRESS_1112_D'), { codes: ['1112'], pack: 1 });
	assert.equal(parseSku('Gita Sadhak Sanjivani'), null); assert.equal(parseSku('1112'), null);
	const mt = await matchTitles(orgId, [{ title: '', code: 'GITAPRESS_9901_D', qty: 2, qty_stated: true }, { title: '9901-9902_D', code: '', qty: 1, qty_stated: true }, { title: '9902_pack of 3_PK_3', code: '', qty: 2, qty_stated: true }]);
	assert.deepEqual(mt.items.map((i) => [i.code, i.qty]), [['9901', 2], ['CB990', 1], ['CB991', 2]], `Amazon SKUs → a book, a set, a pack: ${JSON.stringify(mt)}`);
	// a pack with no set code is that many copies of the book
	assert.deepEqual((await matchTitles(orgId, [{ title: '9901_pack of 4_PK_4', code: '', qty: 1, qty_stated: true }])).items.map((i) => [i.code, i.qty]), [['9901', 4]]);
	// the Amazon master playbook: its knowledge for every email, ASINs and ISBNs read into the price table, CB071 learned
	const amm = kb.find((e: any) => e.key === 'amazon_master');
	assert.ok(amm.active && !amm.groups.length, 'Amazon master knowledge for every email'); assert.match(amm.body, /Cocoblu/);
	assert.equal(kb.find((e: any) => e.key === 'ref_amazon_master').active, false); assert.match(kb.find((e: any) => e.key === 'ref_amazon_master').body, /T7b\. PO balance/);
	assert.ok(ops.data.asins.n >= 389, 'ASINs from the playbook');
	assert.deepEqual(ops.data.sets.find((x: any) => x.code === 'CB071')?.codes, ['987'], 'CB071 = 2 × 987, learned from invoices');
	const { isbn13to10, asinsIn } = await import('../server/email/prices');
	assert.equal(isbn13to10('978-81-293-0099-0'), '8129300990');
	assert.deepEqual(asinsIn('https://www.amazon.in/dp/B0FNLGF2N2?ref=x'), ['B0FNLGF2N2']);
	await q(`insert into asin_codes (org_id, asin, code, sku, source) values ($1,'B0TEST9901','9901','9901_D1','test'), ($1,'B0TESTPK03','9902','9902_D1_PK_3','test') on conflict (org_id, asin) do update set code=excluded.code, sku=excluded.sku`, [orgId]);
	const ma = await matchTitles(orgId, [{ title: 'https://www.amazon.in/dp/B0TEST9901', code: '', qty: 1, qty_stated: true }, { title: 'Bhajan pack B0TESTPK03', code: '', qty: 1, qty_stated: true }]);
	assert.deepEqual(ma.items.map((i) => [i.code, i.qty]), [['9901', 1], ['CB991', 1]], `ASIN → book, ASIN of a pack → the pack set: ${JSON.stringify(ma)}`);
	const up = await call('POST', '/api/master/ops/asins/upload', { fileName: 'a.xlsx', data: b64([{ name: 'Master', header: ['GP code', 'ASIN'], rows: [['9903', 'B0TEST9903']] }]) });
	assert.equal(up.data.asins, 1); assert.equal((await one<any>(`select code from asin_codes where org_id=$1 and asin='B0TEST9903'`, [orgId])).code, '9903');
	// books per carton for bulk orders
	await q("update book_titles set carton=20 where org_id=$1 and code='9901'", [orgId]);
	assert.equal((await priceTable(orgId, [{ code: '9901', qty: 45, qty_stated: true }], { kind: 'bulk' })).lines[0].carton, 20);
	await q(`delete from book_sets where org_id=$1 and set_code in ('CB990','CB991','CB992')`, [orgId]);
}

// ── counts beside the Settings and Master data menus ──
{
	const nb = await call('GET', '/api/nav/badges');
	assert.equal(nb.status, 200);
	for (const k of ['kbProposals', 'openQuestions', 'mailboxErrors', 'docsMissing']) assert.equal(typeof nb.data[k], 'number', `${k} is a count`);
}

// ── the price table: every figure editable, saved or finalised; the two postage rules ──
{
	const { tableText: tt, conversationTable: ct } = await import('../server/email/prices');
	// a retail order of ₹1,000–5,000 with no discount: postage free (rule 2)
	const retail2 = await priceTable(orgId, [{ code: '9902', qty: 20, qty_stated: true }], { kind: 'retail' });
	assert.equal(retail2.bookValue, 1600); assert.equal(retail2.postageMode, 'free'); assert.equal(retail2.total, 1600);
	// ₹5,000 or more with no discount: at actuals, not in the total
	const retail5 = await priceTable(orgId, [{ code: '9901', qty: 12, qty_stated: true }], { kind: 'retail' });
	assert.equal(retail5.postageMode, 'actuals'); assert.equal(retail5.total, 5400); assert.match(tt(retail5, false), /at actuals/);
	// a hand discount on a retail table makes postage extra at actuals (rule 1)
	const hd = await priceTable(orgId, [{ code: '9902', qty: 20, qty_stated: true }], { kind: 'retail', overrides: { discount: { pct: 10 } } });
	assert.equal(hd.discount!.amount, 160); assert.equal(hd.postageMode, 'actuals'); assert.equal(hd.total, 1440);
	// staff change a unit price, the discount and the postage on the bulk email, then save
	await q(`update conversations set primary_group='bulk_order', group_locked=true where id=$1`, [cBulk.id]);
	const s1 = await call('PUT', `/api/emails/${cBulk.id}/price-items`, { items: [{ code: '9901', qty: 20 }, { code: '9902', qty: 50 }], units: { '9902': 75 }, discount: { amount: 2000 }, postage: { mode: 'charge', amount: 350 }, note: 'agreed by phone', action: 'save' });
	assert.equal(s1.status, 200, JSON.stringify(s1.data));
	assert.equal(s1.data.status, 'saved'); assert.equal(s1.data.lines.find((l: any) => l.code === '9902').unit, 75); assert.equal(s1.data.lines.find((l: any) => l.code === '9902').handPrice, true);
	assert.equal(s1.data.bookValue, 9000 + 3750); assert.equal(s1.data.discount.amount, 2000); assert.equal(s1.data.postage, 350); assert.equal(s1.data.total, 12750 - 2000 + 350);
	assert.equal(s1.data.note, 'agreed by phone');
	assert.match(tt((await ct(cBulk.id))!.table, false), /Grand total \(amount to pay\)\s+11,100\.00/, 'the reply uses the saved table');
	// finalise: locked; prices kept even if the book list changes
	const fin = await call('PUT', `/api/emails/${cBulk.id}/price-items`, { action: 'finalize' });
	assert.equal(fin.data.status, 'final'); assert.ok(fin.data.finalAt);
	assert.equal((await call('PUT', `/api/emails/${cBulk.id}/price-items`, { units: { '9901': 1 } })).status, 409, 'a final table cannot be changed');
	await q(`insert into price_changes (org_id, code, changed_on, name, prev, cur) values ($1,'9901','2026-12-01','Test Gita',450,500) on conflict do nothing`, [orgId]);
	assert.equal((await ct(cBulk.id))!.table.lines.find((l) => l.code === '9901')!.unit, 450, 'final prices do not move with the price log');
	const reo = await call('PUT', `/api/emails/${cBulk.id}/price-items`, { action: 'reopen' });
	assert.equal(reo.data.status, 'saved'); assert.equal(reo.data.lines.find((l: any) => l.code === '9901').unit, 500, 'reopened: the current price again');
	await q(`delete from price_changes where org_id=$1 and code='9901' and changed_on='2026-12-01'`, [orgId]);
	// back to the rules: no hand discount or postage → the slab discount and postage at actuals
	const back = await call('PUT', `/api/emails/${cBulk.id}/price-items`, { units: { '9902': null }, discount: null, postage: null, action: 'save' });
	assert.equal(back.data.discount.label, '20%'); assert.equal(back.data.postageMode, 'actuals'); assert.equal(back.data.total, 10400);
	assert.equal((await call('PUT', `/api/emails/${cBulk.id}/price-items`, { discount: { pct: 120 } })).status, 400);
	// abroad: the country can be set in the table; countries come from the India Post tariff
	const ic = await call('GET', '/api/intl-countries');
	assert.ok(ic.data.includes('USA') && ic.data.length >= 200);
	await q(`update conversations set primary_group='international', group_locked=true where id=$1`, [cIntl.id]);
	const uk = await call('PUT', `/api/emails/${cIntl.id}/price-items`, { country: 'United Kingdom', parcelGrams: 1200, action: 'save' });
	assert.equal(uk.data.abroad.tariffCountry, 'United Kingdom'); assert.equal(uk.data.abroad.postage, 920); assert.equal(uk.data.abroad.service, 'ITPS');
	const pk = await call('PUT', `/api/emails/${cIntl.id}/price-items`, { country: 'Pakistan', action: 'save' });
	assert.equal(pk.data.abroad.notAvailable, true); assert.equal(pk.data.total, null);
	await call('PUT', `/api/emails/${cIntl.id}/price-items`, { country: null, parcelGrams: null, action: 'save' });
}

// ── customer database (email is the key), dashboard and targeted marketing ──
{
	await q(`insert into orders (org_id, order_key, order_id, customer_name, email, email_ok, phone10, total, status_label, ordered_at, ship_city, ship_pin)
		values ($1,'GPHO_990002','GPHO_990002','Asha Verma','asha.rb@gmail.com',true,'9876500001',620,'Order Placed', now() - interval '3 days','Jaipur','302015'),
		       ($1,'GPHO_990003','GPHO_990003','Asha Verma','ASHA.rb@gmail.com',true,'9876500001',300,'Delivered', now() - interval '40 days','Jaipur','302015'),
		       ($1,'GPHO_990004','GPHO_990004','Old Reader','old.rb@example.com',true,null,900,'Shipped', now() - interval '400 days','Pune','411001') on conflict do nothing`, [orgId]);
	await q(`insert into kalyan_subscribers (org_id, custno, name, city, pin, email, email_ok, sub_type, mode, last_dispatch, renewal_est)
		values ($1,'990101','Asha Verma','Jaipur','302015','asha.rb@gmail.com',true,'1Y','REGISTERED', current_date - 20, current_date + 30),
		       ($1,'990102','Kalyan Reader','Agra','282001','kr.rb@example.com',true,'1Y','ORDINARY', current_date - 400, current_date - 30) on conflict do nothing`, [orgId]);
	await q(`update conversations set primary_group='order_status', is_automated=false, is_internal=false where id=$1`, [cOrder.id]);
	const rf = await call('POST', '/api/people/refresh');
	assert.equal(rf.status, 200); assert.ok(rf.data.profiles >= 5, JSON.stringify(rf.data));
	const asha = await call('GET', `/api/people/${encodeURIComponent('asha.rb@gmail.com')}`);
	assert.equal(asha.status, 200);
	assert.equal(asha.data.orders_count, 3, 'orders under the same email in any case');
	assert.equal(asha.data.gp_customer, true); assert.equal(asha.data.kalyan_customer, true); assert.deepEqual(asha.data.kalyan_custnos, ['990101']);
	assert.ok(asha.data.unfulfilled >= 1, 'one order not shipped (and her open query)'); assert.match(asha.data.unfulfilled_why.join(), /not yet shipped/);
	assert.ok(asha.data.order_queries >= 1, 'she asked where her order is'); assert.ok(asha.data.sources.includes('email') && asha.data.sources.includes('orders') && asha.data.sources.includes('kalyan'));
	assert.equal(asha.data.phone, '9876500001'); assert.equal(asha.data.orders.length, 3); assert.ok(asha.data.conversations.length >= 1);
	const dev = await call('GET', `/api/people/${encodeURIComponent('dev.rb@example.com')}`);
	assert.equal(dev.data.international, true, 'an international email'); assert.equal(dev.data.enquiries_no_order, true); assert.equal(dev.data.lifecycle, 'prospect');
	assert.equal((await call('GET', `/api/people/${encodeURIComponent('newsletter@shop.example.com')}`)).status, 404, 'automated senders are not customers');
	const list = async (p: Record<string, string>) => (await call('GET', `/api/people?${new URLSearchParams(p)}`)).data;
	assert.ok((await list({ kind: 'both' })).rows.some((r: any) => r.email === 'asha.rb@gmail.com'));
	assert.ok((await list({ kind: 'kalyan_only' })).rows.some((r: any) => r.email === 'kr.rb@example.com'));
	assert.ok((await list({ international: 'yes' })).rows.every((r: any) => r.international));
	assert.ok((await list({ ordersMin: '3' })).rows.every((r: any) => r.orders_count >= 3));
	assert.ok((await list({ unfulfilled: 'yes' })).rows.some((r: any) => r.email === 'asha.rb@gmail.com'));
	assert.ok((await list({ query: 'yes' })).rows.every((r: any) => r.order_queries > 0));
	assert.equal((await list({ q: '990101' })).rows[0]?.email, 'asha.rb@gmail.com', 'search by Kalyan number');
	assert.ok((await list({ lifecycle: 'lapsed' })).rows.some((r: any) => r.email === 'old.rb@example.com'));
	assert.ok((await list({ renewal: 'due' })).rows.some((r: any) => r.email === 'asha.rb@gmail.com'));
	const dash = await call('GET', '/api/people/dashboard');
	assert.equal(dash.status, 200); assert.ok(dash.data.kpi.total >= 5); assert.ok(dash.data.kpi.both >= 1); assert.ok(dash.data.freq.length >= 1);
	const exp = await call('GET', '/api/people?format=csv&kind=both');
	assert.equal(exp.status, 200);
	// marketing groups, messages filled in per person, do not contact
	const segs = await call('GET', '/api/marketing/segments');
	assert.ok(segs.data.length >= 12);
	const kl = segs.data.find((s: any) => s.key === 'kalyan_lapsed'); assert.ok(kl.n >= 1);
	const aud = await call('GET', '/api/marketing/segments/kalyan_lapsed/audience');
	assert.ok(aud.data.rows.some((r: any) => r.email === 'kr.rb@example.com' && /990102/.test(r.mail_body) && /Kalyan Reader/.test(r.mail_body)), 'the message is filled in');
	await call('PATCH', `/api/people/${encodeURIComponent('kr.rb@example.com')}`, { do_not_contact: true, tags: 'test tag, kalyan' });
	assert.ok(!(await call('GET', '/api/marketing/segments/kalyan_lapsed/audience')).data.rows.some((r: any) => r.email === 'kr.rb@example.com'), 'do not contact is left out');
	assert.ok((await list({ tag: 'test tag' })).rows.some((r: any) => r.email === 'kr.rb@example.com'));
	const ed = await call('PUT', '/api/marketing/segments/loyal_buyers', { subject: 'Thank you {name}', body: 'Dear {name}, {orders} orders!', subject_hi: 'धन्यवाद', body_hi: 'आदरणीय {name}' });
	assert.equal(ed.data.subject, 'Thank you {name}'); assert.equal(ed.data.edited, true);
	const la = await call('GET', '/api/marketing/segments/loyal_buyers/audience');
	assert.ok(la.data.rows.some((r: any) => r.email === 'asha.rb@gmail.com' && r.mail_body === 'Dear Asha Verma, 3 orders!'));
	assert.equal((await call('PUT', '/api/marketing/segments/loyal_buyers', { reset: true })).data.edited, false);
	const camp = await call('POST', '/api/marketing/campaigns', { segment: 'loyal_buyers' });
	assert.equal(camp.status, 200); assert.ok(camp.data.audience >= 1);
	assert.equal((await call('GET', '/api/marketing/campaigns')).data[0].segment, 'loyal_buyers');
	assert.equal((await call('GET', '/api/marketing/segments/xyz/audience')).status, 404);
	await q(`delete from orders where org_id=$1 and order_key in ('GPHO_990002','GPHO_990003','GPHO_990004')`, [orgId]);
	await q(`delete from kalyan_subscribers where org_id=$1 and custno in ('990101','990102')`, [orgId]);
	await q(`delete from customer_marketing where org_id=$1; delete from marketing_campaigns where org_id=$1`.split(';')[0], [orgId]);
	await q(`delete from marketing_campaigns where org_id=$1`, [orgId]);
}

// ── book sizes and weights: a range per size, a book placed in it by pages; postage abroad as an estimate ──
{
	const { estimateGrams, SIZE_DEFAULTS } = await import('../server/master/sizeWeights');
	const med = { ...SIZE_DEFAULTS[1], size_hi: null };
	assert.equal(estimateGrams(med, 16, { lo: 16, hi: 516, median: 128, books: 10 }), 250, 'the thinnest book weighs the bottom of the range');
	assert.equal(estimateGrams(med, 266, { lo: 16, hi: 516, median: 128, books: 10 }), 630, 'half way by pages: half way in the range (to 10 g)');
	assert.equal(estimateGrams(med, 2000, { lo: 16, hi: 516, median: 128, books: 10 }), 1000, 'a very thick book weighs the top, not more');
	assert.equal(estimateGrams(med, null, { lo: 16, hi: 516, median: 128, books: 10 }), 630, 'no pages: the middle');
	assert.equal(estimateGrams({ ...SIZE_DEFAULTS[4], size_hi: null }, 300), 100, 'Tiny: one weight');
	assert.equal(estimateGrams(undefined, 100), null);
	const ops = await call('GET', '/api/master/ops');
	assert.deepEqual(ops.data.sizes.slice(0, 4).map((r: any) => [r.size, r.from_g, r.to_g]), [['Small', 50, 250], ['Medium', 250, 1000], ['Large', 1000, 3000], ['Jumbo', 3000, 5000]], 'the four sizes as given');
	assert.deepEqual(ops.data.sizes.slice(4).map((r: any) => r.size), ['Tiny', 'Matchbox', 'Sticker']);
	assert.equal(ops.data.sizes[0].size_hi, 'पॉकेट');
	// editable: a bad range is refused; a good one is saved and used at once
	const rows = ops.data.sizes.map((r: any) => ({ ...r }));
	rows[2] = { ...rows[2], from_g: 3000, to_g: 1000 };
	assert.equal((await call('PUT', '/api/master/ops/sizes', { rows })).status, 400, '"from" more than "to" is refused');
	rows[2] = { ...rows[2], from_g: 1200, to_g: 1200 };
	const saved = await call('PUT', '/api/master/ops/sizes', { rows });
	assert.equal(saved.status, 200); assert.equal(saved.data[2].from_g, 1200);
	await q("update book_titles set weight_g=null where org_id=$1 and code='9901'", [orgId]);
	const pt = await priceTable(orgId, [{ code: '9901', qty: 2, qty_stated: true }], { kind: 'international', place: { country: 'USA' } as any });
	assert.equal(pt.lines[0].weight, 1200); assert.equal(pt.lines[0].weightFrom, 'size');
	assert.equal(pt.abroad!.grams, 2600); assert.equal(pt.abroad!.estimated, true);
	// a book's own weight comes first and is not an estimate
	await q("update book_titles set weight_g=450 where org_id=$1 and code='9901'", [orgId]);
	const pk = await priceTable(orgId, [{ code: '9901', qty: 2, qty_stated: true }], { kind: 'international', place: { country: 'USA' } as any });
	assert.equal(pk.abroad!.grams, 1100, 'the books and 200 g of packing'); assert.equal(pk.abroad!.estimated, false);
	assert.match(tableText(pk, false), /Grand total \(amount to pay\)\s+2,240\.00/);
	assert.match(tableText(pt, true), /लगभग/, 'the estimate in Hindi');
	// staff can give the weighed parcel on the email; clearing it goes back to the estimate
	const cAbroad = await send('kiran.rb@example.com', 'Kiran', 'Books to Canada', 'I live in Toronto, Canada. Please send code 9901 x 2. What is the postage?');
	await analysePending(orgId, 10);
	await enrichPending(orgId, Date.now() + 60_000);
	const intl = await one<any>(`select id, primary_group from conversations where id=$1`, [cAbroad.id]);
	assert.equal(intl.primary_group, 'international');
	const pw = await call('PUT', `/api/emails/${intl.id}/price-items`, { parcelGrams: 1300 });
	assert.equal(pw.status, 200); assert.equal(pw.data.abroad.grams, 1300); assert.equal(pw.data.abroad.given, true); assert.equal(pw.data.abroad.estimated, false);
	assert.equal((await call('PUT', `/api/emails/${intl.id}/price-items`, { parcelGrams: -5 })).status, 400);
	const cl = await call('PUT', `/api/emails/${intl.id}/price-items`, { parcelGrams: null });
	assert.equal(cl.data.abroad.given, false);
	// the discount PDF shows the weights by size
	rows[2] = { ...rows[2], from_g: 1000, to_g: 3000 };
	await call('PUT', '/api/master/ops/sizes', { rows });
	const { makeStandardPdf } = await import('../server/email/docgen');
	const pdfFile = `/tmp/gm-discount-${process.pid}.pdf`;
	fs.writeFileSync(pdfFile, await makeStandardPdf(orgId, 'discount'));
	const pdfText = (await import('node:child_process')).execFileSync('pdftotext', ['-layout', pdfFile, '-']).toString();
	assert.match(pdfText, /Approximate weight of a book, by size/); assert.match(pdfText, /Large.*1 kg – 3 kg/);
	fs.unlinkSync(pdfFile);
}

// ── acceptance 8: the original email shows as sent (HTML table, Hindi), safely; attachments are listed and open ──
{
	const clean = sanitizeEmailHtml('<p onclick="x()">नमस्ते</p><script>alert(1)</script><iframe src="https://evil"></iframe><a href="javascript:alert(1)">x</a><img src="https://track.example/p.gif" width="1" height="1"><img src="https://cdn.example/logo.png"><table><tr><td>Sundarkand</td><td>100</td></tr></table>');
	assert.ok(!/script|iframe|onclick|javascript:/i.test(clean.html), 'scripts, frames, handlers and javascript: links removed');
	assert.ok(!/track\.example|cdn\.example/.test(clean.html), 'remote images and tracking pixels blocked');
	assert.ok(clean.html.includes('<table>') && clean.html.includes('नमस्ते'), 'tables and Hindi kept');
	assert.ok(clean.blockedImages >= 1, 'blocked images are counted so they can be shown on request');
	assert.ok(sanitizeEmailHtml('<img src="https://cdn.example/logo.png">', { remoteImages: true }).html.includes('cdn.example'), 'shown when asked');

	const conv = await one<any>("select id from conversations where org_id=$1 and message_count > 0 order by id limit 1", [orgId]);
	const gmb = await one<any>(`insert into mailboxes (org_id, provider, address, credentials_enc) values ($1,'gmail','html-test@gitapress.org',$2)
		on conflict (org_id, provider, lower(address)) do update set credentials_enc=excluded.credentials_enc returning id`, [orgId, encrypt(JSON.stringify({ refresh_token: 'test-refresh' }))]);
	const em = await one<any>(`insert into emails (org_id, mailbox_id, conversation_id, provider_message_id, direction, from_address, subject, body_text, body_clean, sent_at, dedup_key, content_hash, attachments)
		values ($1, $2, $3, 'html-test-1', 'inbound', 'reader@example.com', 'Order list', 'Sundarkand 100', 'Sundarkand 100', now(), 'html-test-1', 'html-test-1', '[]') returning id`, [orgId, gmb.id, conv.id]);
	const b64 = (x: string | Buffer) => Buffer.from(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
	const pdfBytes = Buffer.from('%PDF-1.4\n% test\n');
	const realFetch = globalThis.fetch;
	let full = 0;
	(globalThis as any).fetch = async (url: any, init: any) => {
		const u = String(url);
		if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
		if (u.includes('/messages/html-test-1/attachments/att-pdf')) return new Response(JSON.stringify({ data: b64(pdfBytes) }), { status: 200 });
		if (u.includes('/messages/html-test-1')) {
			full++;
			return new Response(JSON.stringify({ id: 'html-test-1', payload: { mimeType: 'multipart/mixed', parts: [
				{ mimeType: 'multipart/alternative', parts: [
					{ mimeType: 'text/plain', body: { data: b64('Sundarkand 100') } },
					{ mimeType: 'text/html', body: { data: b64('<div>प्रणाम</div><table border="1"><tr><th>Book</th><th>Qty</th></tr><tr><td>Sundarkand</td><td>100</td></tr></table><script>steal()</script>') } }] },
				{ mimeType: 'application/pdf', filename: 'order-list.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="order-list.pdf"' }], body: { attachmentId: 'att-pdf', size: pdfBytes.length } },
			] } }), { status: 200 });
		}
		return realFetch(url, init);
	};
	try {
		const v = await call('GET', `/api/emails/message/${em.id}/view`);
		assert.equal(v.status, 200, JSON.stringify(v.data));
		assert.equal(v.data.html, true, 'the HTML version is fetched from Gmail');
		assert.ok(v.data.doc.includes('<table') && v.data.doc.includes('<td>Sundarkand</td>') && v.data.doc.includes('प्रणाम'), 'table and Hindi shown as sent');
		assert.ok(!/steal\(\)|<script/i.test(v.data.doc), 'no scripts');
		const pdfA = v.data.attachments.find((a: any) => a.filename === 'order-list.pdf');
		assert.ok(pdfA && pdfA.mimeType === 'application/pdf' && !pdfA.inline, 'the PDF attachment is listed');
		await call('GET', `/api/emails/message/${em.id}/view`);
		assert.equal(full, 1, 'fetched once, then kept');
		const res = await handle(new Request(`http://x/api/emails/attachment/${em.id}/${pdfA.idx}`, { headers: { authorization: `Bearer ${token}` } }));
		assert.equal(res.status, 200);
		assert.match(res.headers.get('content-type') || '', /application\/pdf/);
		assert.match(res.headers.get('content-disposition') || '', /^inline/, 'PDFs open in the preview');
		assert.match(res.headers.get('content-security-policy') || '', /sandbox/);
		assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdfBytes, 'the PDF opens');
		assert.equal((await call('GET', '/api/emails/message/abc/view')).status, 404);
	} finally {
		(globalThis as any).fetch = realFetch;
		await q('delete from emails where id=$1', [em.id]); await q('delete from mailboxes where id=$1', [gmb.id]);
	}
}

// ── Master data → Skills & Knowledge: pre-filled, on/off, versions, restore, Enhance with Claude; every call uses them ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	const calls: { system: string; user: string; tools: boolean }[] = [];
	let enhanceText = '';
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		const body = JSON.parse(init.body);
		const system = (Array.isArray(body.system) ? body.system.map((x: any) => x.text).join('\n') : body.system) || '';
		const user = String(body.messages?.[0]?.content || '');
		calls.push({ system, user, tools: !!body.tools });
		if (body.tools) return claudeAnswer({ category: /Kalyan/i.test(user.slice(user.indexOf('Messages (oldest first)'))) ? 'kalyan' : 'retail_order', confidence: 0.9 });
		if (/You improve the/.test(system)) return new Response(JSON.stringify({ content: [{ type: 'text', text: enhanceText }], usage: {} }), { status: 200 });
		const facts = user.split('item and the {{PRICE_TABLE}} line):\n')[1] || 'ok';
		return new Response(JSON.stringify({ content: [{ type: 'text', text: facts }], usage: {} }), { status: 200 });
	};
	try {
		process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true); await clearAiPause();
		const kb = await call('GET', '/api/kb');
		assert.equal(kb.status, 200);
		const by = (k: string) => kb.data.entries.find((e: any) => e.key === k);
		assert.match(by('categories').body, /There must be an explicit request to purchase books in bulk/, 'pre-filled from the rules in the code');
		assert.match(by('reply_rules').body, /Never use the words "quotation"/);
		for (const k of ['tone', 'order_issues', 'kalyan_replies', 'free_books', 'bulk', 'policy_prices', 'branches', 'payment', 'freight', 'discount', 'kalyan_prices', 'links', 'corrections']) assert.ok(by(k), `pre-filled: ${k}`);
		assert.match(by('payment').body, /305201010035092/, 'payment details linked to Master data'); assert.equal(by('payment').live, 'bank');
		assert.match(by('branches').body, /Gorakhpur \(head office\)/);
		assert.equal((await call('PUT', `/api/kb/${by('payment').id}`, { body: 'changed' })).status, 400, 'linked entries are read-only');

		// edit the categories skill: a new version, and Claude reads it
		await q('update conversations set needs_analysis=false where org_id=$1', [orgId]);
		const e1 = await call('PUT', `/api/kb/${by('categories').id}`, { body: `${by('categories').body}\n- TESTRULE: a printing-press job enquiry is vendor.`, note: 'Added printing presses' });
		assert.equal(e1.status, 200); assert.equal(e1.data.version, 2);
		const kc = await send('kb.kalyan@example.com', 'Shyam', 'Kalyan renewal', 'Please tell me when my Kalyan subscription ends.');
		calls.length = 0;
		await analysePending(orgId, 10);
		const an = calls.find((c) => c.tools)!;
		assert.match(an.system, /TESTRULE: a printing-press job enquiry is vendor/, 'the edited skill is used');
		assert.match(an.system, /Skills and knowledge from Gita Press/); assert.match(an.system, /Kalyan facts/, 'knowledge for reading emails');
		assert.ok(!/Branch addresses/.test(an.system), 'knowledge for replies only is not sent with the analysis');
		// versions and restore
		const vs = await call('GET', `/api/kb/${by('categories').id}/versions`);
		assert.equal(vs.data.length, 2); assert.equal(vs.data[0].note, 'Added printing presses'); assert.ok(vs.data[0].changed_by, 'who changed it');
		const rs = await call('POST', `/api/kb/${by('categories').id}/restore`, { version: 1 });
		assert.equal(rs.data.version, 3);
		assert.ok(!/TESTRULE/.test((await call('GET', '/api/kb')).data.entries.find((e: any) => e.key === 'categories').body), 'restored');

		// compose: the skills for that tab are sent; a skill switched off is not; knowledge for one tab only goes with that tab
		const extra = await call('POST', '/api/kb', { kind: 'knowledge', category: 'kalyan', name: 'Kalyan office hours', body: 'KALYAN-HOURS: the Kalyan office answers the phone from 10 to 5.', groups: ['kalyan'], purposes: ['compose'] });
		assert.equal(extra.status, 200);
		await call('PUT', `/api/kb/${by('tone').id}`, { active: false });
		await enrichPending(orgId, Date.now() + 60_000);
		calls.length = 0;
		await (await import('../server/email/compose')).composeDraft(kc.id);
		const cp = calls.find((c) => !c.tools)!;
		assert.ok(cp, 'Claude was asked to compose');
		assert.match(cp.system, /KALYAN-HOURS/, 'knowledge for the Kalyan tab'); assert.match(cp.system, /Answering Kalyan enquiries/);
		assert.ok(!/Answering order problems/.test(cp.system), 'skills for other tabs are not sent');
		assert.ok(!/Tone and greeting/.test(cp.system), 'a skill switched off is not sent');
		assert.match(cp.system, /Branch addresses/); assert.match(cp.system, /305201010035092/, 'live knowledge is current');
		await call('PUT', `/api/kb/${by('tone').id}`, { active: true });
		// any other Claude call (here: Mail Sage) gets them too
		calls.length = 0;
		const { askLLM } = await import('../server/ai/llm');
		await askLLM(orgId, 'You answer questions about the email.', 'How many emails today?');
		assert.match(calls[0].system, /Skills and knowledge from Gita Press/);

		// Enhance with Claude: a proposal as a diff; nothing changes until approved
		enhanceText = `${by('free_books').body}\n- Suggest the nearest branch, where the books can be bought.`;
		const en = await call('POST', `/api/kb/${by('free_books').id}/enhance`, { request: 'Mention branches' });
		assert.equal(en.status, 200, JSON.stringify(en.data));
		assert.ok(en.data.diff.some((d: any) => d.type === 'add' && /nearest branch/.test(d.text)), 'the change is shown as added lines');
		assert.deepEqual(en.data.warnings, [], 'every figure and quoted sentence kept');
		assert.ok(!/nearest branch/.test((await call('GET', '/api/kb')).data.entries.find((e: any) => e.key === 'free_books').body), 'not applied before approval');
		await call('PUT', `/api/kb/${by('free_books').id}`, { body: en.data.after, note: 'Enhanced with Claude: Mention branches' });
		assert.match((await call('GET', '/api/kb')).data.entries.find((e: any) => e.key === 'free_books').body, /nearest branch/, 'applied once approved');
		enhanceText = 'Books are free.';
		const bad = await call('POST', `/api/kb/${by('free_books').id}/enhance`, {});
		assert.ok(bad.data.warnings.length > 0, 'a proposal that drops the exact wording is flagged');
		// corrections switched off: no examples in the analysis
		await call('PUT', `/api/kb/${by('corrections').id}`, { active: false });
		await q("update conversations set analysis_version=0, ai_retry_at=null where id=$1", [kc.id]);
		calls.length = 0;
		await analysePending(orgId, 10);
		assert.ok(calls.filter((c) => c.tools).every((c) => !/Corrections made by Gita Press staff/.test(c.user)));
		await call('PUT', `/api/kb/${by('corrections').id}`, { active: true });
		assert.equal((await call('DELETE', `/api/kb/${by('tone').id}`)).status, 400, 'pre-filled entries are switched off, not deleted');
		assert.equal((await call('DELETE', `/api/kb/${extra.data.id}`)).status, 200);
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}

// ── learning from sent replies: weekly or now; learned entries, proposals, personal details kept out ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	const prompts: string[] = [];
	let lesson: any = null;
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		const body = JSON.parse(init.body);
		const user = String(body.messages?.[0]?.content || '');
		if (body.tools?.[0]?.name === 'record_lessons') {
			prompts.push(user);
			return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'record_lessons', input: lesson(user) }], usage: {} }), { status: 200 });
		}
		if (body.tools) return claudeAnswer({ category: 'retail_order', confidence: 0.9 });
		return new Response(JSON.stringify({ content: [{ type: 'text', text: (user.split('item and the {{PRICE_TABLE}} line):\n')[1] || 'ok') }], usage: {} }), { status: 200 });
	};
	try {
		process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true); await clearAiPause();
		await call('GET', '/api/kb');
		const retail = await q<any>(`select id, mailbox_id from conversations c join lateral (select mailbox_id from emails e where e.conversation_id=c.id limit 1) m on true where c.org_id=$1 and c.primary_group='retail_order' order by id limit 3`, [orgId]);
		assert.ok(retail.length >= 2, 'retail threads to learn from');
		let k = 0;
		for (const c of retail) {
			k++;
			await q(`insert into emails (org_id, mailbox_id, conversation_id, provider_message_id, direction, from_address, subject, body_text, body_clean, sent_at, dedup_key, content_hash, attachments)
				values ($1,$2,$3,$4,'outbound','booksales@gitapress.org','Re: books',$5,$5, now() - interval '1 hour', $4, $4, '[]')`,
				[orgId, c.mailbox_id, c.id, `learn-out-${k}`, `Dear Sir,\n\nThank you. The book is available; the price is in the table. Postage is extra.\n\nRegards,\nGita Press`]);
		}
		await q(`update reply_drafts set status='sent', edited=true, generated_body='Old draft text that staff changed', sent_at=now() - interval '1 hour' where conversation_id=$1`, [retail[0].id]);
		lesson = () => ({
			observations: 'Good replies confirm availability and give the price table; some forgot to say postage is extra.',
			skill: { applies_when: 'A reader asks the price or wants to buy a few books', body: '- Confirm availability in words.\n- Give the price table and say postage is extra.\n- Call 9235400244 for help.\n- Write to asha.rb@gmail.com' },
			knowledge: [{ name: 'Postage is extra on retail orders', category: 'shipping', body: '- Postage is added to the price of the books.' }],
			proposals: [{ key: 'tone', body: '- Be warm and brief.\n- Thank the reader first.', why: 'Most replies thank the reader first.' }],
		});
		const r1 = await call('POST', '/api/kb/learning/run', { days: 30, wait: true });
		assert.equal(r1.status, 200, JSON.stringify(r1.data));
		assert.ok(r1.data.replies >= 2); assert.ok(r1.data.created >= 2, r1.data.summary); assert.equal(r1.data.proposed, 1);
		const pr = prompts.find((x) => /New order — retail/.test(x))!;
		assert.ok(pr, 'Claude read the retail replies');
		assert.match(pr, /What staff actually sent \(they edited it\)/, 'staff edits of drafts are the clearest lesson');
		const learned = await one<any>(`select * from kb_entries where org_id=$1 and key='learned:retail_order'`, [orgId]);
		assert.equal(learned.source, 'learned'); assert.deepEqual(learned.groups, ['retail_order']);
		assert.match(learned.body, /postage is extra/); assert.ok(!/9235400244|asha\.rb/.test(learned.body), 'personal details are not learned');
		assert.match((await one<any>('select note from kb_versions where entry_id=$1 order by version desc limit 1', [learned.id])).note, /Learned from \d+ sent replies/);
		assert.ok(await one<any>(`select 1 as x from kb_entries where org_id=$1 and key like 'learned-k:%' and category='shipping'`, [orgId]), 'learned knowledge');
		// the learned skill goes to Claude for retail replies only
		const { knowledgeForPrompt } = await import('../server/kb/context');
		const { invalidateKb } = await import('../server/kb/kb');
		invalidateKb(orgId);
		assert.match(await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'retail_order' }), /How Gita Press answers: New order — retail/);
		assert.ok(!/How Gita Press answers: New order — retail/.test(await knowledgeForPrompt(orgId, { purpose: 'compose', group: 'kalyan' })));
		// changes to pre-filled entries wait for approval
		const lr = await call('GET', '/api/kb/learning');
		const prop = lr.data.proposals.find((x: any) => /Thank the reader first/.test(x.body));
		assert.ok(prop && prop.diff.some((d: any) => d.type === 'add'), 'shown as a diff');
		assert.equal(lr.data.runs[0].status, 'done'); assert.ok(lr.data.sent.total >= 2);
		assert.ok(!/Thank the reader first/.test((await one<any>(`select body from kb_entries where org_id=$1 and key='tone'`, [orgId])).body), 'not applied before approval');
		assert.equal((await call('POST', `/api/kb/proposals/${prop.id}`, { approve: true })).status, 200);
		assert.match((await one<any>(`select body from kb_entries where org_id=$1 and key='tone'`, [orgId])).body, /Thank the reader first/, 'applied when approved');
		// a learned entry someone edited is not overwritten: the next lesson is proposed
		await call('PUT', `/api/kb/${learned.id}`, { body: `${learned.body}\n- Staff addition.` });
		lesson = () => ({ observations: 'x', skill: { applies_when: 'x', body: '- A newer lesson.' }, knowledge: [], proposals: [] });
		const r2 = await call('POST', '/api/kb/learning/run', { days: 30, wait: true });
		assert.ok(r2.data.proposed >= 1); assert.match((await one<any>('select body from kb_entries where id=$1', [learned.id])).body, /Staff addition/);
		// "apply at once" off: learned changes are proposed too
		await call('PUT', '/api/kb/learning', { autoApply: false });
		lesson = () => ({ observations: 'x', skill: { applies_when: 'x', body: '- Another lesson.' }, knowledge: [{ name: 'A new fact', category: 'other', body: '- Something new.' }], proposals: [] });
		const r3 = await call('POST', '/api/kb/learning/run', { days: 30, wait: true });
		assert.equal(r3.data.created, 0); assert.ok(r3.data.proposed >= 2);
		assert.ok(!(await one<any>(`select 1 as x from kb_entries where org_id=$1 and key='learned-k:a-new-fact'`, [orgId])));
		// weekly: at the chosen day and hour (India time), once a week
		const ist = new Date(Date.now() + 5.5 * 3600_000);
		await call('PUT', '/api/kb/learning', { enabled: true, weekday: ist.getUTCDay(), hour: 0, autoApply: true });
		await q('update kb_learning set last_weekly_at=null where org_id=$1', [orgId]);
		const { maybeWeeklyLearning } = await import('../server/kb/learn');
		const runsBefore = (await one<any>('select count(*)::int n from kb_learn_runs where org_id=$1', [orgId])).n;
		await maybeWeeklyLearning(orgId);
		await maybeWeeklyLearning(orgId);
		const weekly = await q<any>(`select * from kb_learn_runs where org_id=$1 and trigger='weekly'`, [orgId]);
		assert.equal(weekly.length, 1, 'one weekly run'); assert.equal((await one<any>('select count(*)::int n from kb_learn_runs where org_id=$1', [orgId])).n, runsBefore + 1);
		assert.ok(new Date(weekly[0].period_to).getTime() - new Date(weekly[0].period_from).getTime() <= 8 * 86400_000, 'over the past week');
		await call('PUT', '/api/kb/learning', { weekday: (ist.getUTCDay() + 1) % 7 });
		await q('update kb_learning set last_weekly_at=null where org_id=$1', [orgId]);
		await maybeWeeklyLearning(orgId);
		assert.equal((await q<any>(`select 1 from kb_learn_runs where org_id=$1 and trigger='weekly'`, [orgId])).length, 1, 'not on another day');
		assert.equal((await call('PUT', '/api/kb/learning', { enabled: false })).data.enabled, false);
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
		await q("update ai_state set paused_until=null where id=1").catch(() => {});
	}
}

// ── Delete emails: AI-analysed, not AI-analysed, or both; nothing else is touched ──
{
	const convs = await q<any>('select id from conversations where org_id=$1 and message_count > 0 order by id', [orgId]);
	assert.ok(convs.length >= 3);
	await q("update conversations set analysis_model='claude-haiku-5-5', needs_analysis=false where id = any($1)", [convs.slice(0, 2).map((c: any) => c.id)]);
	await q("update conversations set analysis_model=null, needs_analysis=true where org_id=$1 and not (id = any($2))", [orgId, convs.slice(0, 2).map((c: any) => c.id)]);
	const allThreads = (await one<any>('select count(*)::int n from conversations where org_id=$1', [orgId])).n;
	const counts = await call('GET', '/api/system/delete-emails');
	assert.equal(counts.status, 200); assert.equal(counts.data.ai.threads, 2); assert.equal(counts.data.not_ai.threads, allThreads - 2);
	const keep = { kc: (await one<any>('select count(*)::int n from kalyan_customers where org_id=$1', [orgId])).n, bt: (await one<any>('select count(*)::int n from book_titles where org_id=$1', [orgId])).n,
		or: (await one<any>('select count(*)::int n from orders where org_id=$1', [orgId])).n, st: (await one<any>('select count(*)::int n from stock_uploads where org_id=$1', [orgId])).n };
	assert.equal((await call('POST', '/api/system/delete-emails', { which: 'not_ai', confirm: 'NO' })).status, 400, 'DELETE must be typed');
	assert.equal((await call('POST', '/api/system/delete-emails', { which: 'everything', confirm: 'DELETE' })).status, 400, 'only the two parts');
	const d1 = await call('POST', '/api/system/delete-emails', { which: 'not_ai', confirm: 'DELETE', haveBackup: true });
	assert.equal(d1.status, 200, JSON.stringify(d1.data)); assert.equal(d1.data.threads, allThreads - 2);
	assert.equal((await one<any>('select count(*)::int n from conversations where org_id=$1', [orgId])).n, 2, 'the AI-analysed emails stay');
	assert.equal((await one<any>('select count(*)::int n from emails where org_id=$1 and conversation_id is null', [orgId])).n, 0, 'no orphaned emails');
	const d2 = await call('POST', '/api/system/delete-emails', { which: 'ai', confirm: 'DELETE', haveBackup: true, readAgain: true, sync: false });
	assert.equal(d2.status, 200); assert.equal(d2.data.threads, 2); assert.equal(d2.data.readAgain, true);
	assert.equal((await one<any>('select count(*)::int n from emails where org_id=$1', [orgId])).n, 0);
	assert.equal((await one<any>("select count(*)::int n from mailboxes where org_id=$1 and sync_state <> '{}'::jsonb", [orgId])).n, 0, 'mailboxes will be read again');
	// nothing else deleted
	assert.equal((await one<any>('select count(*)::int n from kalyan_customers where org_id=$1', [orgId])).n, keep.kc, 'Kalyan customers kept');
	assert.equal((await one<any>('select count(*)::int n from book_titles where org_id=$1', [orgId])).n, keep.bt, 'book list kept');
	assert.equal((await one<any>('select count(*)::int n from orders where org_id=$1', [orgId])).n, keep.or, 'orders kept');
	assert.equal((await one<any>('select count(*)::int n from stock_uploads where org_id=$1', [orgId])).n, keep.st, 'stock kept');
	assert.ok((await one<any>('select count(*)::int n from standing_answers where org_id=$1', [orgId])).n >= 1, 'standing answers kept');
	assert.ok((await one<any>('select count(*)::int n from mailboxes where org_id=$1', [orgId])).n >= 1, 'mailboxes kept');
	assert.equal((await call('GET', '/api/system/reset')).status, 404, 'delete everything is gone');
}

// ── Start again: learn from the sent replies first, delete every email, keep Skills & Knowledge ──
{
	const envBefore = { p: process.env.AI_PROVIDER, a: process.env.ANTHROPIC_API_KEY };
	const realFetch = globalThis.fetch;
	(globalThis as any).fetch = async (url: any, init: any) => {
		if (!isClaude(url)) return realFetch(url, init);
		const body = JSON.parse(init.body);
		if (body.tools?.[0]?.name === 'record_lessons') return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'record_lessons', input: { observations: 'x', skill: { applies_when: 'Kalyan', body: '- RESTART-LESSON: give the dispatch date.' }, knowledge: [], proposals: [] } }], usage: {} }), { status: 200 });
		return claudeAnswer({ category: 'kalyan', confidence: 0.9 });
	};
	try {
		process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'sk-ant-TEST-not-a-real-key-1234567890abcd';
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true); await clearAiPause();
		const a = await send('restart1@example.com', 'Hari', 'Kalyan issue', 'My Kalyan issue has not come.');
		const b2 = await send('restart2@example.com', 'Gopi', 'Kalyan renewal', 'When does my Kalyan end?');
		await analysePending(orgId, 10);
		await enrichPending(orgId, Date.now() + 60_000);
		const mb = (await one<any>('select mailbox_id from emails where conversation_id=$1 limit 1', [a.id])).mailbox_id;
		for (const [i, c] of [a, b2].entries()) await q(`insert into emails (org_id, mailbox_id, conversation_id, provider_message_id, direction, from_address, subject, body_text, body_clean, sent_at, dedup_key, content_hash, attachments)
			values ($1,$2,$3,$4,'outbound','kalyan@gitapress.org','Re',$5,$5, now(), $4, $4, '[]')`, [orgId, mb, c.id, `restart-out-${i}`, 'The November issue was sent on 5 November by ordinary post.']);
		const kbBefore = (await one<any>('select count(*)::int n from kb_entries where org_id=$1', [orgId])).n;
		const corrBefore = (await one<any>('select count(*)::int n from classification_corrections where org_id=$1', [orgId])).n;
		const pre = await call('GET', '/api/system/delete-emails');
		assert.ok(pre.data.keep.some((x: string) => /Skills & Knowledge/.test(x)), 'the page says Skills & Knowledge are kept'); assert.equal(pre.data.claude, true);
		const r = await call('POST', '/api/system/delete-emails', { which: 'both', confirm: 'DELETE', haveBackup: true, learnFirst: true, readAgain: true, sync: false });
		assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.learned, /sent replies read/);
		assert.equal((await one<any>('select count(*)::int n from emails where org_id=$1', [orgId])).n, 0, 'every email deleted');
		assert.ok((await one<any>('select count(*)::int n from kb_entries where org_id=$1', [orgId])).n >= kbBefore, 'skills and knowledge kept');
		assert.match((await one<any>(`select body from kb_entries where org_id=$1 and key='learned:kalyan'`, [orgId])).body, /RESTART-LESSON/, 'and what the deleted replies taught is in them');
		assert.equal((await one<any>('select count(*)::int n from classification_corrections where org_id=$1', [orgId])).n, corrBefore, 'corrections kept');
		assert.ok((await one<any>(`select count(*)::int n from documents where org_id=$1`, [orgId])).n >= 4, 'documents kept');
		assert.equal((await one<any>("select count(*)::int n from mailboxes where org_id=$1 and sync_state <> '{}'::jsonb", [orgId])).n, 0, 'mailboxes read again');
	} finally {
		(globalThis as any).fetch = realFetch;
		for (const [k, v] of [['AI_PROVIDER', envBefore.p], ['ANTHROPIC_API_KEY', envBefore.a]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
		await q("delete from app_settings where key='ai'"); await loadAiConfig(true);
	}
}

console.log('All rebuild tests passed');
await getPool().end();
