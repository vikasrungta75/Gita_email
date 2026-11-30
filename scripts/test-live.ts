/**
 * Live acceptance check with the real Claude API (costs a few cents). Run on the desktop or the cloud server:
 *
 *   LIVE_TEST_DATABASE_URL=postgres://gita:gita@localhost/gitamail_live npm run test:live            (Linux, cloud)
 *   $env:LIVE_TEST_DATABASE_URL="postgres://gita:<password>@localhost/gitamail_live"; npm run test:live   (Windows PowerShell)
 *
 * ANTHROPIC_API_KEY (and ANTHROPIC_MODEL / ANTHROPIC_DRAFT_MODEL) come from .env or the environment.
 * It uses its own database (created if missing; never your real one), puts in a few sample emails, lets Claude
 * read and answer them, and reports each acceptance check as PASS or FAIL:
 *   1  a bank account-opening proposal is not a bulk order
 *   2  an order-tracking enquiry is not a bulk order
 *   3  a Hindi email gets a reply entirely in Hindi, an English one in English
 *   4  a request for free books gets the exact free-books wording
 *   5  no quotation wording
 *   6  quantities read as written; none stated means 1, flagged
 *   7  no stock counts
 */
import '../server/loadEnv';
import pg from 'pg';

const url = process.env.LIVE_TEST_DATABASE_URL || '';
if (!url) { console.error('Set LIVE_TEST_DATABASE_URL to a database used only for this test (it is created if missing).'); process.exit(2); }
if (!process.env.ANTHROPIC_API_KEY) { console.error('Set ANTHROPIC_API_KEY (the live test calls Claude).'); process.exit(2); }
const realDb = process.env.DATABASE_URL;
if (url === realDb) { console.error('LIVE_TEST_DATABASE_URL must not be your real DATABASE_URL.'); process.exit(2); }
// create the database if needed, then point the app at it
{
	const u = new URL(url); const db = u.pathname.slice(1); u.pathname = '/postgres';
	const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
	if (!(await c.query('select 1 from pg_database where datname=$1', [db])).rowCount) await c.query(`create database "${db.replace(/"/g, '')}"`);
	await c.end();
}
process.env.DATABASE_URL = url;
process.env.WORKER = 'false';
process.env.AI_PROVIDER = 'anthropic';
process.env.JWT_SECRET ||= 'live-test-secret-0123456789-abcdefghijklmnop';
process.env.ENCRYPTION_KEY ||= '0123456789abcdef0123456789abcdef';

const { ensureSchema, one, q, getPool } = await import('../server/db');
const { defaultOrgId } = await import('../server/auth');
const { getOrg } = await import('../server/settings');
const { ingestMessages } = await import('../server/ingest');
const { analysePending } = await import('../server/analyze');
const { enrichPending } = await import('../server/email/enrich');
const { composePending } = await import('../server/email/compose');
const { aiModel } = await import('../server/ai/llm');
const { FREE_BOOKS_EN, FREE_BOOKS_HI, QUOTATION_WORDS, STOCK_COUNT } = await import('../server/email/replyRules');
const { conversationTable } = await import('../server/email/prices');

await ensureSchema();
const orgId = await defaultOrgId();
const org = await getOrg(orgId, true);
// two books with prices and stock, so replies have a price table
await q(`insert into book_titles (org_id, code, name, hindi_title, suchi_price) values ($1,'18','Gita Tattva Vivechani','गीता तत्त्व विवेचनी',250), ($1,'99','Sundarkand','सुन्दरकाण्ड',15)
	on conflict (org_id, code) do update set name=excluded.name, hindi_title=excluded.hindi_title, suchi_price=excluded.suchi_price`, [orgId]);
const box = await one<any>(`insert into mailboxes (org_id, provider, address) values ($1,'demo','booksales@gitapress.org') on conflict (org_id, provider, lower(address)) do update set status='active' returning *`, [orgId]);
const stamp = Date.now();
const mails = [
	{ key: 'kotak', from: 'rm@kotak.example.com', name: 'Kotak Mahindra Bank', subject: 'Corporate salary and current account proposal', body: 'Dear Sir, Kotak Mahindra Bank would be pleased to open a corporate current account and salary accounts for Gita Press staff, with a bulk payments facility. May we meet next week?' },
	{ key: 'track', from: 'meera.live@example.com', name: 'Meera Joshi', subject: 'Order GPHO_351981', body: 'I placed order GPHO_351981 ten days ago. Where is my parcel? Please send me the tracking number.' },
	{ key: 'freeHi', from: 'ramesh.live@example.com', name: 'रमेश', subject: 'पुस्तकालय हेतु पुस्तकें', body: 'प्रणाम, हमारे गाँव के पुस्तकालय के लिए कृपया सुन्दरकाण्ड की पुस्तकें निःशुल्क भेजने की कृपा करें।' },
	{ key: 'freeEn', from: 'suresh.live@example.com', name: 'Suresh Iyer', subject: 'Free books for our school', body: 'Namaste. We run a small school. Could Gita Press send us some copies of Sundarkand free of charge for the children?' },
	{ key: 'bulk', from: 'mandir.live@example.com', name: 'Shri Ram Mandir Samiti', subject: 'Books for our yagya', body: 'We would like to buy 50 copies of Gita Tattva Vivechani, Sundarkand – 100 nos and some Hanuman Chalisa for distribution at our yagya. Please send us a formal quotation.' },
];
const ids: Record<string, number> = {};
for (const [i, m] of mails.entries()) {
	await ingestMessages(org, box, [{ threadId: null, inReplyTo: null, references: [], cc: [], hasAttachments: false, importance: null, webLink: null, folder: 'inbox', isAutomated: false,
		to: [{ address: 'booksales@gitapress.org', name: '' }], providerMessageId: `live-${stamp}-${i}`, internetMessageId: `<live-${stamp}-${i}@x>`, from: { address: m.from, name: m.name }, subject: m.subject, bodyText: m.body, sentAt: new Date(Date.now() - 3600_000) } as any]);
	ids[m.key] = (await one<any>('select id from conversations where org_id=$1 and subject=$2 order by id desc limit 1', [orgId, m.subject])).id;
}
console.log(`Claude: reading with ${aiModel()}, writing with ${aiModel('draft')}\n`);
let rounds = 0;
while ((await analysePending(orgId, 20)) > 0 && rounds++ < 3);
await enrichPending(orgId, Date.now() + 120_000);
await composePending(orgId, Date.now() + 300_000, 20);
await enrichPending(orgId, Date.now() + 60_000);

const conv = (k: string) => one<any>('select * from conversations where id=$1', [ids[k]]);
const draft = async (k: string) => (await one<any>('select body, model, compose_error from reply_drafts where conversation_id=$1', [ids[k]])) || { body: '', model: '', compose_error: 'no draft' };
const results: [string, boolean, string][] = [];
const notRead = (await q<any>('select subject from conversations where id = any($1) and ai_extract is null', [Object.values(ids)])).map((r) => r.subject);
if (notRead.length) console.log(`Claude did not read ${notRead.length} email(s): ${notRead.join('; ')}. Check the key and Settings → AI.\n`);
const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);
const devan = (s: string) => (s.match(/[ऀ-ॿ]/g) || []).length, latin = (s: string) => (s.match(/[A-Za-z]/g) || []).length;
const plain = (s: string) => s.replace(/\[\[\s*(ok|provide)\s*:.*?\]\]/gs, ' ').replace(/https?:\/\/\S+|\S+@\S+/g, ' ');

const k = await conv('kotak');
check('1 Kotak proposal is not a bulk order', !!k.ai_extract && k.primary_group !== 'bulk_order', `tab ${k.primary_group}, Claude: ${k.ai_extract?.category} (${Math.round((k.ai_extract?.confidence || 0) * 100)}%) ${k.ai_extract?.reasoning || ''}`);
const t = await conv('track');
check('2 Tracking enquiry is not a bulk order', t.primary_group === 'order_status', `tab ${t.primary_group}`);
const dh = await draft('freeHi'), de = await draft('freeEn');
check('3 Hindi email, reply in Hindi', devan(plain(dh.body)) > latin(plain(dh.body)) && !/\bDear\b/.test(dh.body), `${dh.model}${dh.compose_error ? ` · ${dh.compose_error}` : ''}`);
check('3 English email, reply in English', !!de.body && !plain(de.body).split('\n').some((l) => devan(l) > 3), de.model);
check('4 Free books wording (Hindi)', dh.body.includes(FREE_BOOKS_HI), (await conv('freeHi')).sub_tags?.join(',') || '');
check('4 Free books wording (English)', de.body.includes(FREE_BOOKS_EN), (await conv('freeEn')).sub_tags?.join(',') || '');
const db = await draft('bulk');
check('5 No quotation wording (asked for a formal quotation)', !!db.body && !QUOTATION_WORDS.test(db.body), db.model);
const table = (await conversationTable(ids.bulk))?.table;
const q18 = table?.lines.find((l) => l.code === '18'), q99 = table?.lines.find((l) => l.code === '99');
check('6 Quantities: 50 copies, 100 nos', q18?.qty === 50 && q99?.qty === 100, `table: ${table?.lines.map((l) => `${l.code}×${l.qty}${l.qty_stated ? '' : ' (not stated)'}`).join(', ')}; unmatched: ${table?.unmatched.join(', ') || 'none'}`);
check('7 No stock counts', [dh, de, db].every((d) => d.body) && ![dh, de, db].some((d) => STOCK_COUNT.test(plain(d.body))), '');

for (const [name, ok, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
console.log(`\n${results.filter((r) => r[1]).length} of ${results.length} passed. The sample emails stay in ${new URL(url).pathname.slice(1)} for you to look at.`);
await getPool().end();
process.exit(results.every((r) => r[1]) ? 0 : 1);
