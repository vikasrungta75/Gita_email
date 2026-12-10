/**
 * The customer database: one row per email address (the primary key), built from everything Gita Mail holds about
 * that address:
 *  - book orders (the Gita Press shipping export): how many, how much, when, status, sites, payment, address;
 *  - Kalyan dispatches (the Kalyan tracking export, which has email): subscriber numbers, type, last dispatch,
 *    renewal; and Kalyan subscribers linked to the same person by mobile number (customers.id);
 *  - email: what they wrote about (the tab Claude put each email in), order queries and issues, open issues,
 *    bulk requests, books asked about, language, the country and city Claude read in the email.
 * A Kalyan customer with no email address cannot be in this list; the Kalyan customer files stay in their own
 * section (Customer database → Kalyan customers), never merged.
 *
 * What staff add (tags, notes, "do not contact") lives in customer_marketing and survives every rebuild.
 */
import { one, q, tx } from '../db';
import { countryInText } from '../email/postage';

const EMAIL_RE = `'^[a-z0-9._%+''-]+@[a-z0-9.-]+\\.[a-z]{2,}$'`;
/** An order still to be sent: the status says nothing about shipped, delivered, cancelled or returned. */
export const UNFULFILLED_SQL = `coalesce(o.status_label, '') !~* '(ship|deliver|dispatch|complete|cancel|return|refund|rto|fail)'`;

const running = new Map<number, Promise<any>>();

/** Rebuilds the profiles for an organisation (a few seconds for a year of orders, Kalyan and mail). */
export function refreshPeople(orgId: number) {
	const cur = running.get(orgId);
	if (cur) return cur;
	const p = build(orgId).finally(() => running.delete(orgId));
	running.set(orgId, p);
	return p;
}

/** The profiles when they are older than `maxAgeHours` (or missing): rebuilt in the background, or awaited when empty. */
export async function ensurePeople(orgId: number, maxAgeHours = 6) {
	const r = await one<any>('select count(*)::int n, max(refreshed_at) as at from customer_profiles where org_id=$1', [orgId]);
	if (!r?.n) { await refreshPeople(orgId); return; }
	if (Date.now() - new Date(r.at).getTime() > maxAgeHours * 3600_000) refreshPeople(orgId).catch((e) => console.error('[people]', e.message));
}

async function build(orgId: number) {
	const started = Date.now();
	// staff and Gita Press addresses are not customers
	const own = (await q<any>(`select distinct lower(split_part(address, '@', 2)) as d from mailboxes where org_id=$1 and address like '%@%'`, [orgId])).map((r) => r.d).filter(Boolean);
	const org = await one<any>('select internal_domains from organisations where id=$1', [orgId]);
	const domains = [...new Set([...own, ...(org?.internal_domains || []).map((d: string) => d.toLowerCase()), 'gitapress.org'])];
	const n = await tx(async (c) => {
		// ── email: inbound mail from real people (not automated, not internal, not vendors or notifications) ──
		await c.query(`create temp table pe on commit drop as
			select lower(trim(e.from_address)) as email, e.conversation_id, e.sent_at, nullif(trim(e.from_name), '') as from_name
			  from emails e join conversations c on c.id = e.conversation_id
			 where e.org_id=$1 and e.direction='inbound' and not e.is_duplicate
			   and not coalesce(c.is_automated, false) and not coalesce(c.is_internal, false)
			   and coalesce(c.primary_group, '') not in ('vendor', 'no_reply')
			   and lower(trim(e.from_address)) ~ ${EMAIL_RE}
			   and split_part(lower(trim(e.from_address)), '@', 2) <> all($2::text[])`, [orgId, domains]);
		await c.query(`create temp table em on commit drop as
			with conv as (select distinct email, conversation_id from pe),
			     cc as materialized (
			       select v.email, c.id, c.primary_group, c.sub_tags, c.status, c.reader_language, c.sentiment, c.last_inbound_at, c.last_outbound_at, c.ai_extract, c.answers, c.price_items,
			              b.stage as bulk_stage, b.value as bulk_value
			         from conv v join conversations c on c.id = v.conversation_id left join bulk_requests b on b.conversation_id = c.id),
			     pa as (
			       select p.email, (array_agg(p.from_name order by p.sent_at desc) filter (where p.from_name is not null))[1] as name,
			              count(*)::int as emails_in, count(distinct p.conversation_id)::int as conversations, min(p.sent_at) as first_email, max(p.sent_at) as last_email
			         from pe p group by p.email)
			select pa.*, x.*,
			       (select array_agg(distinct k) from cc c2, jsonb_array_elements_text(case when jsonb_typeof(c2.ai_extract->'kalyan_numbers') = 'array' then c2.ai_extract->'kalyan_numbers' else '[]'::jsonb end) k where c2.email = pa.email) as kalyan_numbers,
			       (select array_agg(distinct t) from (
			          select coalesce(bt.name, nullif(trim(pi->>'code'), '')) as t from cc c4, jsonb_array_elements(case when jsonb_typeof(c4.price_items) = 'array' then c4.price_items else '[]'::jsonb end) pi
			            left join book_titles bt on bt.org_id = $1 and bt.code = pi->>'code' where c4.email = pa.email
			          union
			          select nullif(trim(bk->>'title'), '') from cc c3, jsonb_array_elements(case when jsonb_typeof(c3.ai_extract->'books') = 'array' then c3.ai_extract->'books' else '[]'::jsonb end) bk where c3.email = pa.email
			          limit 30) z where t is not null) as books
			  from pa join lateral (
			    select array_remove(array_agg(distinct cc.primary_group), null) as groups,
			           count(*) filter (where cc.primary_group in ('order_status', 'order_issues'))::int as order_queries,
			           count(*) filter (where cc.primary_group = 'order_issues')::int as order_issues,
			           count(*) filter (where cc.primary_group in ('order_status', 'order_issues') and cc.status in ('open', 'in_progress')
			                           and cc.last_inbound_at > now() - interval '90 days' and (cc.last_outbound_at is null or cc.last_outbound_at < cc.last_inbound_at))::int as open_issues,
			           mode() within group (order by cc.reader_language) as language,
			           (array_agg(cc.sentiment order by cc.last_inbound_at desc nulls last) filter (where cc.sentiment is not null))[1] as sentiment,
			           count(cc.bulk_stage)::int as bulk_requests, coalesce(sum(cc.bulk_value), 0) as bulk_value,
			           (array_agg(cc.bulk_stage order by cc.last_inbound_at desc nulls last) filter (where cc.bulk_stage is not null))[1] as bulk_stage,
			           coalesce(bool_or('free_books' = any(cc.sub_tags)), false) as free_books,
			           (array_agg(coalesce(nullif(cc.answers->>'country', ''), nullif(cc.ai_extract->'customer'->>'country', '')) order by cc.last_inbound_at desc nulls last)
			              filter (where coalesce(nullif(cc.answers->>'country', ''), nullif(cc.ai_extract->'customer'->>'country', '')) is not null))[1] as country,
			           (array_agg(nullif(cc.ai_extract->'customer'->>'city', '') order by cc.last_inbound_at desc nulls last) filter (where nullif(cc.ai_extract->'customer'->>'city', '') is not null))[1] as city,
			           (array_agg(nullif(cc.ai_extract->'customer'->>'state', '') order by cc.last_inbound_at desc nulls last) filter (where nullif(cc.ai_extract->'customer'->>'state', '') is not null))[1] as state,
			           (array_agg(nullif(cc.ai_extract->'customer'->>'pin', '') order by cc.last_inbound_at desc nulls last) filter (where nullif(cc.ai_extract->'customer'->>'pin', '') is not null))[1] as pin
			      from cc where cc.email = pa.email) x on true`, [orgId]);
		// ── book orders ──
		await c.query(`create temp table eo on commit drop as
			select lower(trim(o.email)) as email,
			       (array_agg(nullif(coalesce(nullif(o.customer_name, ''), o.ship_name), '') order by o.ordered_at desc nulls last))[1] as name,
			       (array_agg(coalesce(o.phone10, o.ship_phone10) order by o.ordered_at desc nulls last) filter (where coalesce(o.phone10, o.ship_phone10) is not null))[1] as phone,
			       (array_agg(o.ship_address order by o.ordered_at desc nulls last) filter (where nullif(o.ship_address, '') is not null))[1] as address,
			       (array_agg(o.ship_city order by o.ordered_at desc nulls last) filter (where nullif(o.ship_city, '') is not null))[1] as city,
			       (array_agg(o.ship_pin order by o.ordered_at desc nulls last) filter (where nullif(o.ship_pin, '') is not null))[1] as pin,
			       count(*)::int as orders_count, coalesce(sum(o.total), 0) as orders_spend, min(o.ordered_at) as first_order, max(o.ordered_at) as last_order,
			       count(*) filter (where o.ordered_at > now() - interval '12 months')::int as orders_12m, coalesce(sum(o.total) filter (where o.ordered_at > now() - interval '12 months'), 0) as spend_12m,
			       (array_agg(o.status_label order by o.ordered_at desc nulls last))[1] as last_status,
			       array_remove(array_agg(distinct o.site), null) as sites, array_remove(array_agg(distinct o.payment_method), null) as payment_methods,
			       count(*) filter (where ${UNFULFILLED_SQL})::int as unfulfilled,
			       array_remove(array_agg(distinct o.customer_id), null) as customer_ids
			  from orders o where o.org_id=$1 and o.email_ok and lower(trim(o.email)) ~ ${EMAIL_RE}
			 group by 1`, [orgId]);
		// ── Kalyan: by the email in the Kalyan tracking export, and by the same person found through the mobile number ──
		await c.query(`create temp table ek on commit drop as
			with byemail as (select lower(trim(s.email)) as email, s.custno, s.name, s.phone10, s.address, s.city, s.state, s.state_norm, s.pin, s.sub_type, s.mode, s.last_dispatch, s.renewal_est
			                   from kalyan_subscribers s where s.org_id=$1 and s.email_ok and lower(trim(s.email)) ~ ${EMAIL_RE}),
			     byperson as (select o.email, s.custno, s.name, s.phone10, s.address, s.city, s.state, s.state_norm, s.pin, s.sub_type, s.mode, s.last_dispatch, s.renewal_est
			                   from eo o join kalyan_subscribers s on s.org_id=$1 and s.customer_id = any(o.customer_ids)),
			     allk as (select * from byemail union select * from byperson)
			select a.email, array_agg(distinct a.custno) as custnos,
			       (array_agg(nullif(a.name, '') order by a.last_dispatch desc nulls last))[1] as name,
			       (array_agg(a.phone10 order by a.last_dispatch desc nulls last) filter (where a.phone10 is not null))[1] as phone,
			       (array_agg(nullif(a.address, '') order by a.last_dispatch desc nulls last) filter (where nullif(a.address, '') is not null))[1] as address,
			       (array_agg(nullif(a.city, '') order by a.last_dispatch desc nulls last) filter (where nullif(a.city, '') is not null))[1] as city,
			       (array_agg(coalesce(a.state_norm, nullif(a.state, '')) order by a.last_dispatch desc nulls last) filter (where coalesce(a.state_norm, nullif(a.state, '')) is not null))[1] as state,
			       (array_agg(nullif(a.pin, '') order by a.last_dispatch desc nulls last) filter (where nullif(a.pin, '') is not null))[1] as pin,
			       (array_agg(nullif(a.sub_type, '') order by a.last_dispatch desc nulls last) filter (where nullif(a.sub_type, '') is not null))[1] as sub_type,
			       (array_agg(nullif(a.mode, '') order by a.last_dispatch desc nulls last) filter (where nullif(a.mode, '') is not null))[1] as mode,
			       max(a.last_dispatch) as last_dispatch, max(a.renewal_est) as renewal
			  from allk a group by a.email`, [orgId]);
		// a Kalyan number named in an email, checked against the Kalyan customer file
		await c.query(`create temp table emk on commit drop as
			select m.email, array_agg(distinct k.custno) as custnos, (array_agg(k.sub_type))[1] as sub_type
			  from em m, unnest(coalesce(m.kalyan_numbers, '{}')) n join kalyan_customers k on k.org_id=$1 and k.custno = n
			 group by m.email`, [orgId]);
		await c.query(`create temp table ids on commit drop as select email from em union select email from eo union select email from ek`);
		await c.query('delete from customer_profiles where org_id=$1', [orgId]);
		const ins = await c.query(`
			insert into customer_profiles (org_id, email, customer_id, name, phone, address, city, state, pin, country, international, sources, gp_customer, kalyan_customer,
			  kalyan_custnos, kalyan_type, kalyan_last_dispatch, kalyan_renewal, kalyan_mode, orders_count, orders_spend, first_order, last_order, orders_12m, spend_12m,
			  last_order_status, sites, payment_methods, unfulfilled, unfulfilled_why, emails_in, conversations, first_email, last_email, order_queries, order_issues, open_issues,
			  groups, language, sentiment, bulk_requests, bulk_value, bulk_stage, enquiries_no_order, free_books, books_asked, lifecycle, value_tier, rfm, refreshed_at)
			select $1, i.email, o.customer_ids[1],
			       coalesce(o.name, k.name, m.name), coalesce(o.phone, k.phone), coalesce(o.address, k.address), coalesce(o.city, k.city, m.city), coalesce(k.state, m.state),
			       coalesce(o.pin, k.pin, m.pin), x.country, x.intl,
			       array_remove(array[case when o.email is not null then 'orders' end, case when k.email is not null then 'kalyan' end, case when m.email is not null then 'email' end], null),
			       x.gp, x.kal,
			       coalesce((select array_agg(distinct v) from unnest(coalesce(k.custnos, '{}') || coalesce(mk.custnos, '{}')) v), '{}'),
			       coalesce(k.sub_type, mk.sub_type), k.last_dispatch, k.renewal, k.mode,
			       coalesce(o.orders_count, 0), coalesce(o.orders_spend, 0), o.first_order, o.last_order, coalesce(o.orders_12m, 0), coalesce(o.spend_12m, 0),
			       o.last_status, coalesce(o.sites, '{}'), coalesce(o.payment_methods, '{}'),
			       coalesce(o.unfulfilled, 0) + case when m.bulk_stage in ('confirmed', 'paid') then 1 else 0 end + coalesce(m.open_issues, 0),
			       array_remove(array[case when coalesce(o.unfulfilled, 0) > 0 then o.unfulfilled || ' order(s) not yet shipped' end,
			                          case when m.bulk_stage in ('confirmed', 'paid') then 'bulk order ' || m.bulk_stage || ', not dispatched' end,
			                          case when coalesce(m.open_issues, 0) > 0 then m.open_issues || ' open order query or issue' end], null),
			       coalesce(m.emails_in, 0), coalesce(m.conversations, 0), m.first_email, m.last_email,
			       coalesce(m.order_queries, 0), coalesce(m.order_issues, 0), coalesce(m.open_issues, 0),
			       coalesce(m.groups, '{}'), m.language, m.sentiment, coalesce(m.bulk_requests, 0), coalesce(m.bulk_value, 0), m.bulk_stage,
			       (coalesce(o.orders_count, 0) = 0 and coalesce(m.groups, '{}') && array['retail_order', 'bulk_order', 'international']), coalesce(m.free_books, false), coalesce(m.books, '{}'),
			       case
			         when coalesce(o.orders_count, 0) = 0 and x.kal then 'kalyan_only'
			         when coalesce(o.orders_count, 0) = 0 and coalesce(m.groups, '{}') && array['retail_order', 'bulk_order', 'international'] then 'prospect'
			         when coalesce(o.orders_count, 0) = 0 then 'contact'
			         when o.last_order < now() - interval '365 days' then 'lapsed'
			         when o.orders_count >= 4 then 'loyal'
			         when o.last_order < now() - interval '180 days' then 'at_risk'
			         when o.orders_count = 1 and o.first_order > now() - interval '90 days' then 'new'
			         when o.orders_count = 1 then 'one_time'
			         else 'active' end,
			       case when coalesce(o.orders_spend, 0) + x.bulk_won >= 10000 then 'platinum' when coalesce(o.orders_spend, 0) + x.bulk_won >= 3000 then 'gold'
			            when coalesce(o.orders_spend, 0) + x.bulk_won >= 1000 then 'silver' when coalesce(o.orders_count, 0) > 0 or x.bulk_won > 0 then 'regular' else null end,
			       case when o.email is null then null else
			         'R' || case when o.last_order > now() - interval '30 days' then 5 when o.last_order > now() - interval '90 days' then 4 when o.last_order > now() - interval '180 days' then 3 when o.last_order > now() - interval '365 days' then 2 else 1 end
			         || 'F' || case when o.orders_count >= 6 then 5 when o.orders_count >= 4 then 4 else o.orders_count end
			         || 'M' || case when o.orders_spend >= 5000 then 5 when o.orders_spend >= 1500 then 4 when o.orders_spend >= 700 then 3 when o.orders_spend >= 300 then 2 else 1 end end,
			       now()
			  from ids i
			  left join eo o on o.email = i.email
			  left join ek k on k.email = i.email
			  left join em m on m.email = i.email
			  left join emk mk on mk.email = i.email
			  cross join lateral (select
			      coalesce(m.country, case when o.email is not null or k.email is not null then 'India' end) as country,
			      (coalesce(m.groups, '{}') && array['international'] or (m.country is not null and lower(m.country) not in ('india', 'bharat', 'in', 'भारत'))) as intl,
			      (o.email is not null or coalesce(m.groups, '{}') && array['order_status', 'order_issues', 'retail_order', 'bulk_order', 'international']) as gp,
			      (k.email is not null or mk.email is not null or coalesce(m.groups, '{}') && array['kalyan']) as kal,
			      case when m.bulk_stage in ('confirmed', 'paid', 'dispatched', 'closed') then coalesce(m.bulk_value, 0) else 0 end as bulk_won) x`, [orgId]);
		// readers abroad whose country Claude did not read: the country named in their emails (USA, UK, UAE, Canada …)
		const unknown = (await c.query(`select p.email, string_agg(e.subject || ' ' || left(coalesce(nullif(e.body_clean, ''), e.body_text), 1500), ' ' order by e.sent_at desc) as text
			from customer_profiles p join emails e on e.org_id = p.org_id and e.direction = 'inbound' and lower(trim(e.from_address)) = p.email
			where p.org_id=$1 and p.international and p.country is null group by p.email limit 5000`, [orgId])).rows;
		for (const u of unknown) {
			const country = countryInText(String(u.text || '').slice(0, 6000));
			if (country) await c.query('update customer_profiles set country=$3 where org_id=$1 and email=$2', [orgId, u.email, country]);
		}
		return ins.rowCount || 0;
	});
	return { profiles: n, seconds: Math.round((Date.now() - started) / 100) / 10 };
}

// ── The list: filters, sort, paging ────────────────────────────────────────────────────────────────────────
export interface PeopleFilter {
	q?: string; kind?: string; international?: string; ordersMin?: string; ordersMax?: string; unfulfilled?: string; query?: string; issue?: string; openIssue?: string;
	lifecycle?: string; tier?: string; language?: string; state?: string; city?: string; country?: string; source?: string; hasPhone?: string; dnc?: string; tag?: string;
	lastOrderFrom?: string; lastOrderTo?: string; spendMin?: string; bulk?: string; segment?: string; kalyanType?: string; renewal?: string;
}
export const SORTS: Record<string, string> = {
	name: 'p.name', email: 'p.email', orders: 'p.orders_count', spend: 'p.orders_spend', last_order: 'p.last_order', first_order: 'p.first_order', emails: 'p.emails_in',
	last_email: 'p.last_email', queries: 'p.order_queries', unfulfilled: 'p.unfulfilled', city: 'p.city', state: 'p.state', renewal: 'p.kalyan_renewal', recent: 'greatest(p.last_order, p.last_email, p.kalyan_last_dispatch::timestamptz)',
};

/** The where clause for a filter (params from $2; $1 is the organisation). */
export function whereFor(f: PeopleFilter, params: unknown[]): string {
	const w: string[] = ['p.org_id=$1'];
	const add = (v: unknown) => { params.push(v); return `$${params.length + 1}`; };
	const t = (f.q || '').trim();
	if (t) { const p = add(`%${t}%`); w.push(`(p.email ilike ${p} or p.name ilike ${p} or p.phone ilike ${p} or p.city ilike ${p} or p.pin ilike ${p} or ${add(t)} = any(p.kalyan_custnos))`); }
	const K: Record<string, string> = {
		gp: 'p.gp_customer', kalyan: 'p.kalyan_customer', both: 'p.gp_customer and p.kalyan_customer', gp_only: 'p.gp_customer and not p.kalyan_customer',
		kalyan_only: 'p.kalyan_customer and not p.gp_customer', neither: 'not p.gp_customer and not p.kalyan_customer',
	};
	if (f.kind && K[f.kind]) w.push(K[f.kind]);
	if (f.international === 'yes') w.push('p.international'); else if (f.international === 'no') w.push('not p.international');
	if (f.ordersMin !== undefined && f.ordersMin !== '') w.push(`p.orders_count >= ${add(Number(f.ordersMin) || 0)}`);
	if (f.ordersMax !== undefined && f.ordersMax !== '') w.push(`p.orders_count <= ${add(Number(f.ordersMax) || 0)}`);
	if (f.unfulfilled === 'yes') w.push('p.unfulfilled > 0');
	if (f.query === 'yes') w.push('p.order_queries > 0'); else if (f.query === 'no') w.push('p.order_queries = 0');
	if (f.issue === 'yes') w.push('p.order_issues > 0');
	if (f.openIssue === 'yes') w.push('p.open_issues > 0');
	if (f.lifecycle) w.push(`p.lifecycle = any(${add(f.lifecycle.split(','))}::text[])`);
	if (f.tier) w.push(`p.value_tier = any(${add(f.tier.split(','))}::text[])`);
	if (f.language) w.push(`p.language = ${add(f.language)}`);
	if (f.state) w.push(`p.state ilike ${add(f.state)}`);
	if (f.city) w.push(`p.city ilike ${add(`${f.city}%`)}`);
	if (f.country) w.push(`p.country ilike ${add(f.country)}`);
	if (f.source) w.push(`${add(f.source)} = any(p.sources)`);
	if (f.hasPhone === 'yes') w.push('p.phone is not null'); else if (f.hasPhone === 'no') w.push('p.phone is null');
	if (f.dnc === 'only') w.push('coalesce(m.do_not_contact, false)'); else if (f.dnc === 'exclude') w.push('not coalesce(m.do_not_contact, false)');
	if (f.tag) w.push(`${add(f.tag)} = any(coalesce(m.tags, '{}'))`);
	if (f.lastOrderFrom) w.push(`p.last_order >= ${add(f.lastOrderFrom)}::date`);
	if (f.lastOrderTo) w.push(`p.last_order < (${add(f.lastOrderTo)}::date + 1)`);
	if (f.spendMin) w.push(`p.orders_spend >= ${add(Number(f.spendMin) || 0)}`);
	if (f.bulk === 'yes') w.push('p.bulk_requests > 0');
	if (f.kalyanType) w.push(`p.kalyan_type = ${add(f.kalyanType)}`);
	if (f.renewal === 'due') w.push(`p.kalyan_renewal between current_date and current_date + 60`);
	else if (f.renewal === 'lapsed') w.push(`p.kalyan_renewal < current_date and coalesce(p.kalyan_type, '') <> 'LM'`);
	if (f.segment) { const seg = SEGMENTS.find((s) => s.key === f.segment); if (seg) w.push(`(${seg.where})`); }
	return w.join(' and ');
}

export async function listPeople(orgId: number, f: PeopleFilter, opts: { sort?: string; dir?: string; limit?: number; offset?: number }) {
	const p2: unknown[] = [];
	const w = whereFor(f, p2);
	const all = [orgId, ...p2];
	const sort = SORTS[opts.sort || ''] || SORTS.recent;
	const dir = opts.dir === 'asc' ? 'asc' : 'desc';
	const limit = Math.min(Math.max(1, opts.limit || 50), 100000);
	const rows = await q<any>(
		`select p.*, p.orders_spend::float as orders_spend, p.bulk_value::float as bulk_value, p.spend_12m::float as spend_12m, coalesce(m.tags, '{}') as tags, coalesce(m.do_not_contact, false) as do_not_contact, coalesce(m.notes, '') as notes
		   from customer_profiles p left join customer_marketing m on m.org_id=p.org_id and m.email=p.email
		  where ${w} order by ${sort} ${dir} nulls last, p.email limit ${limit} offset ${Math.max(0, opts.offset || 0)}`, all);
	const total = (await one<any>(`select count(*)::int n from customer_profiles p left join customer_marketing m on m.org_id=p.org_id and m.email=p.email where ${w}`, all))!.n;
	const at = await one<any>('select max(refreshed_at) as at from customer_profiles where org_id=$1', [orgId]);
	return { rows, total, refreshedAt: at?.at || null };
}

export const EXPORT_HEADER = ['Email', 'Name', 'Phone', 'Address', 'City', 'State', 'PIN', 'Country', 'International', 'Gita Press customer', 'Kalyan customer', 'Kalyan numbers', 'Kalyan type', 'Kalyan last dispatch', 'Kalyan renewal (est.)',
	'Orders', 'Spend (₹)', 'First order', 'Last order', 'Orders 12 months', 'Spend 12 months (₹)', 'Last order status', 'Not yet fulfilled', 'Why', 'Emails', 'Last email', 'Order queries', 'Order issues', 'Open issues',
	'Bulk requests', 'Bulk value (₹)', 'Email topics', 'Language', 'Books asked about', 'Stage', 'Value tier', 'RFM', 'Sources', 'Tags', 'Do not contact', 'Notes'];
const d = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : '');
export const exportRow = (r: any) => [r.email, r.name, r.phone, r.address, r.city, r.state, r.pin, r.country, r.international ? 'yes' : '', r.gp_customer ? 'yes' : '', r.kalyan_customer ? 'yes' : '', (r.kalyan_custnos || []).join(' '), r.kalyan_type, d(r.kalyan_last_dispatch), d(r.kalyan_renewal),
	r.orders_count, r.orders_spend, d(r.first_order), d(r.last_order), r.orders_12m, r.spend_12m, r.last_order_status, r.unfulfilled || '', (r.unfulfilled_why || []).join('; '), r.emails_in, d(r.last_email), r.order_queries, r.order_issues, r.open_issues,
	r.bulk_requests, r.bulk_value, (r.groups || []).map((g: string) => GROUP_LABEL[g] || g).join(', '), r.language, (r.books_asked || []).join('; '), LIFECYCLE_LABEL[r.lifecycle] || r.lifecycle, r.value_tier, r.rfm, (r.sources || []).join(', '), (r.tags || []).join(', '), r.do_not_contact ? 'yes' : '', r.notes];

export const GROUP_LABEL: Record<string, string> = {
	order_status: 'Order status', order_issues: 'Order issues', kalyan: 'Kalyan', bulk_order: 'Bulk order', retail_order: 'Retail / price enquiry', international: 'International', others: 'Others', vendor: 'Vendor', no_reply: 'No reply',
};
export const LIFECYCLE_LABEL: Record<string, string> = {
	new: 'New buyer (first order in 90 days)', active: 'Active repeat buyer', loyal: 'Loyal (4+ orders)', one_time: 'One-time buyer', at_risk: 'At risk (no order 6–12 months)', lapsed: 'Lapsed (no order 12+ months)',
	prospect: 'Prospect (asked, never ordered)', kalyan_only: 'Kalyan only (no book orders)', contact: 'Wrote to us only',
};

/** One person: the profile, what staff added, their orders, emails and Kalyan records. */
export async function personDetail(orgId: number, email: string) {
	const e = email.toLowerCase().trim();
	const p = await one<any>(`select p.*, p.orders_spend::float as orders_spend, p.bulk_value::float as bulk_value, coalesce(m.tags, '{}') as tags, coalesce(m.do_not_contact, false) as do_not_contact, coalesce(m.notes, '') as notes
		from customer_profiles p left join customer_marketing m on m.org_id=p.org_id and m.email=p.email where p.org_id=$1 and p.email=$2`, [orgId, e]);
	if (!p) return null;
	const [orders, conversations, kalyan] = await Promise.all([
		q<any>(`select order_id, ordered_at, site, total::float as total, status_label, payment_method, tracking_id, partner, ship_city, ship_pin, (${UNFULFILLED_SQL}) as unfulfilled
		          from orders o where org_id=$1 and email_ok and lower(trim(email))=$2 order by ordered_at desc nulls last limit 200`, [orgId, e]),
		q<any>(`select c.id, c.subject, c.primary_group, c.sub_tags, c.status, c.reply_status, c.last_inbound_at, c.summary, b.stage as bulk_stage, b.value::float as bulk_value
		          from conversations c left join bulk_requests b on b.conversation_id=c.id
		         where c.org_id=$1 and c.id in (select conversation_id from emails where org_id=$1 and direction='inbound' and lower(trim(from_address))=$2)
		         order by c.last_inbound_at desc nulls last limit 100`, [orgId, e]),
		p.kalyan_custnos?.length ? q<any>(`select s.custno, s.name, s.city, s.pin, s.sub_type, s.mode, s.last_dispatch, s.renewal_est, s.dispatches, k.regdate, k.year_start, k.year_end, k.dead
		          from kalyan_subscribers s left join kalyan_customers k on k.org_id=s.org_id and k.custno=s.custno where s.org_id=$1 and s.custno = any($2::text[])`, [orgId, p.kalyan_custnos]) : Promise.resolve([]),
	]);
	return { ...p, orders, conversations, kalyan };
}

export async function savePersonMarketing(orgId: number, userId: number, email: string, b: { tags?: unknown; do_not_contact?: unknown; notes?: unknown }) {
	const e = email.toLowerCase().trim();
	const cur = await one<any>('select * from customer_marketing where org_id=$1 and email=$2', [orgId, e]);
	const tags = b.tags === undefined ? cur?.tags || [] : (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(',')).map((x: unknown) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 20);
	const dnc = b.do_not_contact === undefined ? !!cur?.do_not_contact : !!b.do_not_contact;
	const notes = b.notes === undefined ? cur?.notes || '' : String(b.notes || '').slice(0, 2000);
	await q(`insert into customer_marketing (org_id, email, tags, do_not_contact, notes, updated_by) values ($1,$2,$3,$4,$5,$6)
	         on conflict (org_id, email) do update set tags=excluded.tags, do_not_contact=excluded.do_not_contact, notes=excluded.notes, updated_at=now(), updated_by=excluded.updated_by`, [orgId, e, tags, dnc, notes, userId]);
	return { tags, do_not_contact: dnc, notes };
}

// ── Dashboard ───────────────────────────────────────────────────────────────────────────────────────────────
export async function peopleDashboard(orgId: number) {
	const k = await one<any>(`
		select count(*)::int as total, count(*) filter (where phone is not null)::int as with_phone,
		       count(*) filter (where gp_customer)::int as gp, count(*) filter (where kalyan_customer)::int as kalyan,
		       count(*) filter (where gp_customer and kalyan_customer)::int as both, count(*) filter (where gp_customer and not kalyan_customer)::int as gp_only,
		       count(*) filter (where kalyan_customer and not gp_customer)::int as kalyan_only, count(*) filter (where not gp_customer and not kalyan_customer)::int as neither,
		       count(*) filter (where international)::int as international,
		       count(*) filter (where orders_count > 0)::int as buyers, count(*) filter (where orders_count >= 2)::int as repeat_buyers,
		       coalesce(sum(orders_count), 0)::int as orders, coalesce(sum(orders_spend), 0)::float as spend,
		       coalesce(sum(orders_12m), 0)::int as orders_12m, coalesce(sum(spend_12m), 0)::float as spend_12m,
		       count(*) filter (where last_order > now() - interval '90 days')::int as active_90,
		       count(*) filter (where first_order > now() - interval '30 days')::int as new_30,
		       count(*) filter (where lifecycle = 'lapsed')::int as lapsed, count(*) filter (where lifecycle = 'at_risk')::int as at_risk,
		       count(*) filter (where unfulfilled > 0)::int as unfulfilled_people, coalesce(sum(unfulfilled), 0)::int as unfulfilled_items,
		       count(*) filter (where order_queries > 0)::int as with_queries, coalesce(sum(order_queries), 0)::int as queries,
		       count(*) filter (where order_issues > 0)::int as with_issues, count(*) filter (where open_issues > 0)::int as open_issues,
		       count(*) filter (where enquiries_no_order)::int as prospects,
		       count(*) filter (where groups && array['retail_order', 'bulk_order', 'international'])::int as enquirers,
		       count(*) filter (where groups && array['retail_order', 'bulk_order', 'international'] and orders_count > 0)::int as enquirers_bought,
		       count(*) filter (where kalyan_renewal between current_date and current_date + 60)::int as renewals_due,
		       count(*) filter (where kalyan_renewal < current_date and coalesce(kalyan_type, '') <> 'LM')::int as kalyan_lapsed,
		       count(*) filter (where bulk_requests > 0)::int as bulk_people, coalesce(sum(bulk_value), 0)::float as bulk_value,
		       count(*) filter (where free_books)::int as free_books, count(*) filter (where emails_in > 0)::int as wrote,
		       max(refreshed_at) as refreshed_at
		  from customer_profiles where org_id=$1`, [orgId]);
	const dnc = (await one<any>('select count(*)::int n from customer_marketing where org_id=$1 and do_not_contact', [orgId]))!.n;
	const [lifecycle, tiers, states, countries, languages, freq, newBuyers, contacts, books, rfm, topics, sources] = await Promise.all([
		q<any>(`select lifecycle as k, count(*)::int n from customer_profiles where org_id=$1 and lifecycle is not null group by 1 order by 2 desc`, [orgId]),
		q<any>(`select value_tier as k, count(*)::int n, coalesce(sum(orders_spend), 0)::float as spend from customer_profiles where org_id=$1 and value_tier is not null group by 1`, [orgId]),
		q<any>(`select initcap(state) as k, count(*)::int n, count(*) filter (where orders_count > 0)::int as buyers from customer_profiles where org_id=$1 and nullif(state, '') is not null and not international group by 1 order by 2 desc limit 15`, [orgId]),
		q<any>(`select country as k, count(*)::int n from customer_profiles where org_id=$1 and international and country is not null group by 1 order by 2 desc limit 15`, [orgId]),
		q<any>(`select coalesce(language, 'not known') as k, count(*)::int n from customer_profiles where org_id=$1 and emails_in > 0 group by 1 order by 2 desc`, [orgId]),
		q<any>(`select case when orders_count = 1 then '1 order' when orders_count = 2 then '2 orders' when orders_count = 3 then '3 orders' when orders_count <= 5 then '4–5 orders' when orders_count <= 10 then '6–10 orders' else '11+ orders' end as k,
		               min(orders_count) as o, count(*)::int n from customer_profiles where org_id=$1 and orders_count > 0 group by 1 order by 2`, [orgId]),
		q<any>(`select to_char(date_trunc('month', first_order), 'YYYY-MM') as k, count(*)::int n from customer_profiles where org_id=$1 and first_order > now() - interval '13 months' group by 1 order by 1`, [orgId]),
		q<any>(`select to_char(date_trunc('month', first_email), 'YYYY-MM') as k, count(*)::int n from customer_profiles where org_id=$1 and first_email > now() - interval '13 months' group by 1 order by 1`, [orgId]),
		q<any>(`select b as k, count(*)::int n from customer_profiles, unnest(books_asked) b where org_id=$1 group by 1 order by 2 desc limit 15`, [orgId]),
		q<any>(`select substring(rfm from 2 for 1)::int as r, substring(rfm from 4 for 1)::int as f, count(*)::int n from customer_profiles where org_id=$1 and rfm is not null group by 1, 2`, [orgId]),
		q<any>(`select g as k, count(*)::int n from customer_profiles, unnest(groups) g where org_id=$1 group by 1 order by 2 desc`, [orgId]),
		q<any>(`select array_to_string(sources, ' + ') as k, count(*)::int n from customer_profiles where org_id=$1 group by 1 order by 2 desc`, [orgId]),
	]);
	return { kpi: { ...k, dnc }, lifecycle, tiers, states, countries, languages, freq, newBuyers, contacts, books, rfm, topics: topics.map((t) => ({ ...t, label: GROUP_LABEL[t.k] || t.k })), sources };
}

// ── Marketing: groups of people and the message proposed for each ───────────────────────────────────────────
export interface Segment {
	key: string; name: string; who: string; why: string; where: string; goal: string; timing: string; channel: string;
	subject: string; body: string; subject_hi: string; body_hi: string; kind: 'marketing' | 'service';
}
const OPT_OUT = '\n\nIf you would rather not receive such letters from us, simply reply "stop" and we will not write again.';
const OPT_OUT_HI = '\n\nयदि आप ऐसे पत्र नहीं पाना चाहते, तो केवल "stop" लिखकर उत्तर दें; हम फिर नहीं लिखेंगे।';
const SIGN = '\n\nWith regards,\nGita Press, Gorakhpur\nwww.gitapress.org';
const SIGN_HI = '\n\nसादर,\nगीताप्रेस, गोरखपुर\nwww.gitapress.org';

export const SEGMENTS: Segment[] = [
	{
		key: 'kalyan_no_books', kind: 'marketing', name: 'Kalyan readers who have not bought books',
		who: 'Kalyan customers with no book order on the Gita Press website.', why: 'They already trust Gita Press every month; books are the natural next step.',
		where: 'p.kalyan_customer and p.orders_count = 0', goal: 'First book order', timing: 'With the next Kalyan issue; festival weeks', channel: 'Email (and a leaflet in the Kalyan envelope)',
		subject: 'For Kalyan readers: the Gita Press books that go with every issue',
		body: 'Dear {name},\n\nThank you for reading Kalyan with us. Many Kalyan readers also keep the Gita Press books that the magazine draws on: the Shrimad Bhagavad Gita with commentary, Shri Ramcharitmanas, Sundarkand, and the small books for daily path.\n\nThey can be ordered on www.gitapress.org and are sent from Gorakhpur. Orders above ₹1,000 (up to ₹5,000) are sent free of postage.\n\nIf you would like help choosing, reply to this email with the books you are looking for and the language you prefer.' + SIGN + OPT_OUT,
		subject_hi: 'कल्याण पाठकों के लिए: गीताप्रेस की पुस्तकें',
		body_hi: 'आदरणीय {name},\n\nकल्याण पढ़ने के लिए आपका धन्यवाद। बहुत से कल्याण पाठक गीताप्रेस की पुस्तकें भी घर में रखते हैं: श्रीमद्भगवद्गीता (टीका सहित), श्रीरामचरितमानस, सुन्दरकाण्ड और नित्य पाठ की छोटी पुस्तकें।\n\nये www.gitapress.org पर मँगाई जा सकती हैं और गोरखपुर से भेजी जाती हैं। ₹1,000 से ₹5,000 तक के ऑर्डर पर डाक व्यय नहीं लगता।\n\nपुस्तक चुनने में सहायता चाहें तो इस पत्र के उत्तर में पुस्तकों के नाम और भाषा लिख दें।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'books_no_kalyan', kind: 'marketing', name: 'Book buyers who do not take Kalyan',
		who: 'People who ordered books but are not Kalyan customers.', why: 'Proven buyers; Kalyan gives a monthly reason to stay in touch.',
		where: 'p.orders_count > 0 and not p.kalyan_customer and not p.international', goal: 'New Kalyan subscription', timing: 'Before the Kalyan year starts (Jan) and the special issue', channel: 'Email',
		subject: 'Kalyan, every month: an invitation for our book readers',
		body: 'Dear {name},\n\nThank you for ordering books from Gita Press. We would like to invite you to Kalyan, the monthly magazine Gita Press has published since 1926: devotion, scripture, stories of saints and practical guidance, with a special issue every year.\n\nTo subscribe, reply to this email or write to kalyan@gitapress.org with your full postal address; we will send the subscription details and how to pay.' + SIGN + OPT_OUT,
		subject_hi: 'कल्याण — हर माह: हमारे पुस्तक-पाठकों के लिए निमन्त्रण',
		body_hi: 'आदरणीय {name},\n\nगीताप्रेस से पुस्तकें मँगाने के लिए धन्यवाद। हम आपको "कल्याण" का सदस्य बनने के लिए आमन्त्रित करते हैं — 1926 से प्रकाशित मासिक पत्रिका: भक्ति, शास्त्र, संतों की कथाएँ और जीवनोपयोगी मार्गदर्शन, तथा प्रति वर्ष एक विशेषांक।\n\nसदस्यता हेतु इस पत्र का उत्तर दें या kalyan@gitapress.org पर अपना पूरा पता लिखें; हम सदस्यता शुल्क और भुगतान का विवरण भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'both_devotees', kind: 'marketing', name: 'Devoted readers (books and Kalyan)',
		who: 'Kalyan customers who also buy books.', why: 'The most engaged readers: best for new releases, life membership and seva appeals.',
		where: 'p.kalyan_customer and p.orders_count > 0', goal: 'New releases, Kalyan life membership, gifting', timing: 'New editions; Gita Jayanti; Diwali', channel: 'Email',
		subject: 'New from Gita Press, for our closest readers',
		body: 'Dear {name},\n\nYou read Kalyan and keep Gita Press books at home: thank you. We wanted you to hear first about the new editions and reprints now available, listed on www.gitapress.org.\n\nMany readers also give Gita Press books as gifts at festivals and family occasions. For 20 or more copies, write to us for the bulk-order discount.\n\nIf you are a yearly Kalyan subscriber, you may also like to know about life membership; reply and we will send the details.' + SIGN + OPT_OUT,
		subject_hi: 'गीताप्रेस से नया — हमारे निकटतम पाठकों के लिए',
		body_hi: 'आदरणीय {name},\n\nआप कल्याण पढ़ते हैं और गीताप्रेस की पुस्तकें भी रखते हैं — आपका हार्दिक धन्यवाद। नए संस्करण और पुनर्मुद्रित पुस्तकें अब उपलब्ध हैं; सूची www.gitapress.org पर है।\n\nबहुत से पाठक पर्व और पारिवारिक अवसरों पर गीताप्रेस की पुस्तकें भेंट करते हैं। 20 या अधिक प्रतियों के लिए थोक छूट हेतु हमें लिखें।\n\nयदि आप कल्याण के वार्षिक सदस्य हैं, तो आजीवन सदस्यता का विवरण भी उत्तर देने पर भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'kalyan_renewal_due', kind: 'service', name: 'Kalyan renewals due (next 60 days)',
		who: 'Kalyan subscribers whose estimated renewal falls in the next 60 days (not life members).', why: 'A timely reminder keeps the issues coming without a gap.',
		where: `p.kalyan_renewal between current_date and current_date + 60 and coalesce(p.kalyan_type, '') <> 'LM'`, goal: 'Renewal before the gap', timing: '45–60 days before renewal', channel: 'Email (SMS where only a mobile is known)',
		subject: 'Your Kalyan subscription is due for renewal',
		body: 'Dear {name},\n\nYour Kalyan subscription (customer no. {kalyan_no}) is due for renewal soon. To keep receiving every issue without a break, please renew before the due date.\n\nReply to this email or write to kalyan@gitapress.org with your customer number; we will send the renewal amount and payment details.' + SIGN,
		subject_hi: 'आपकी कल्याण सदस्यता के नवीनीकरण का समय',
		body_hi: 'आदरणीय {name},\n\nआपकी कल्याण सदस्यता (ग्राहक संख्या {kalyan_no}) का नवीनीकरण शीघ्र देय है। बिना अन्तराल के प्रत्येक अंक पाते रहने के लिए कृपया समय से नवीनीकरण करा लें।\n\nइस पत्र का उत्तर दें या अपनी ग्राहक संख्या के साथ kalyan@gitapress.org पर लिखें; हम नवीनीकरण राशि और भुगतान का विवरण भेज देंगे।' + SIGN_HI,
	},
	{
		key: 'kalyan_lapsed', kind: 'marketing', name: 'Kalyan subscriptions lapsed',
		who: 'Kalyan subscribers whose estimated renewal date has passed (not life members).', why: 'Win back readers who simply forgot to renew.',
		where: `p.kalyan_renewal < current_date and coalesce(p.kalyan_type, '') <> 'LM'`, goal: 'Win back', timing: 'Once, then again before the special issue', channel: 'Email',
		subject: 'We miss you at Kalyan',
		body: 'Dear {name},\n\nYour Kalyan subscription (customer no. {kalyan_no}) appears to have ended. If you would like to continue, we will be glad to restart it; this year\'s issues and the special issue are on their way to readers now.\n\nReply to this email with your customer number and we will send the renewal details.' + SIGN + OPT_OUT,
		subject_hi: 'कल्याण आपकी प्रतीक्षा में है',
		body_hi: 'आदरणीय {name},\n\nआपकी कल्याण सदस्यता (ग्राहक संख्या {kalyan_no}) समाप्त हो गई प्रतीत होती है। यदि आप इसे जारी रखना चाहें तो हमें प्रसन्नता होगी; इस वर्ष के अंक और विशेषांक पाठकों को भेजे जा रहे हैं।\n\nअपनी ग्राहक संख्या के साथ उत्तर दें, हम नवीनीकरण का विवरण भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'loyal_buyers', kind: 'marketing', name: 'Loyal book buyers (3+ orders)',
		who: 'People who have ordered three times or more.', why: 'They buy regularly; tell them first about new editions and sets.',
		where: 'p.orders_count >= 3', goal: 'Repeat order, sets and combos', timing: 'New editions; before festivals', channel: 'Email',
		subject: 'Thank you for being a regular Gita Press reader',
		body: 'Dear {name},\n\nYou have ordered from Gita Press {orders} times: thank you. As one of our regular readers, we would like you to know about the multi-volume sets and combos (for example the Mahabharata, Shrimad Bhagavat and Valmiki Ramayana sets) and the new editions now on www.gitapress.org.\n\nOrders above ₹1,000 and below ₹5,000 are sent free of postage; for larger orders write to us for the bulk discount.' + SIGN + OPT_OUT,
		subject_hi: 'गीताप्रेस के नियमित पाठक होने के लिए धन्यवाद',
		body_hi: 'आदरणीय {name},\n\nआपने गीताप्रेस से {orders} बार पुस्तकें मँगाई हैं — धन्यवाद। नियमित पाठक के रूप में आपको बहु-खण्डीय सेट (जैसे महाभारत, श्रीमद्भागवत, वाल्मीकि रामायण) और नए संस्करणों की जानकारी देना चाहते हैं; सब www.gitapress.org पर हैं।\n\n₹1,000 से ₹5,000 तक के ऑर्डर पर डाक व्यय नहीं लगता; बड़े ऑर्डर पर थोक छूट के लिए लिखें।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'one_time_recent', kind: 'marketing', name: 'One-time buyers (ordered 1–6 months ago)',
		who: 'People with exactly one order, placed 30 to 180 days ago.', why: 'The second order is the step that makes a regular reader.',
		where: `p.orders_count = 1 and p.last_order between now() - interval '180 days' and now() - interval '30 days'`, goal: 'Second order', timing: '30–60 days after the first order', channel: 'Email',
		subject: 'Books that readers often add after their first order',
		body: 'Dear {name},\n\nWe hope the books you ordered from Gita Press reached you well. Readers who start with one book often add a few companions: the Gita with word-by-word meaning, Hanuman Chalisa and Sundarkand for daily path, and the stories of saints for children.\n\nYou can order them on www.gitapress.org. Orders above ₹1,000 (up to ₹5,000) are sent free of postage.' + SIGN + OPT_OUT,
		subject_hi: 'पहले ऑर्डर के बाद पाठक प्रायः ये पुस्तकें भी मँगाते हैं',
		body_hi: 'आदरणीय {name},\n\nआशा है गीताप्रेस से मँगाई पुस्तकें आपको सकुशल मिल गई होंगी। बहुत से पाठक इसके साथ ये पुस्तकें भी मँगाते हैं: पदच्छेद-अन्वय सहित गीता, नित्य पाठ के लिए हनुमानचालीसा और सुन्दरकाण्ड, तथा बच्चों के लिए संत-कथाएँ।\n\nये www.gitapress.org पर उपलब्ध हैं। ₹1,000 से ₹5,000 तक के ऑर्डर पर डाक व्यय नहीं लगता।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'lapsed_buyers', kind: 'marketing', name: 'Lapsed book buyers (no order in 12 months)',
		who: 'People who bought before but not in the last 12 months.', why: 'Re-engage before they forget us; mention what is new.',
		where: `p.orders_count > 0 and p.last_order < now() - interval '365 days'`, goal: 'Reactivation', timing: 'Festival season (Navratri to Diwali), Gita Jayanti', channel: 'Email',
		subject: 'It has been a while: what is new at Gita Press',
		body: 'Dear {name},\n\nIt has been some time since your last order from Gita Press, and we wanted to share what is new: fresh editions, reprints of long-awaited titles, and sets that make good gifts for the festival season.\n\nEverything is on www.gitapress.org, and orders above ₹1,000 (up to ₹5,000) are sent free of postage.' + SIGN + OPT_OUT,
		subject_hi: 'गीताप्रेस में नया क्या है',
		body_hi: 'आदरणीय {name},\n\nआपके पिछले ऑर्डर को कुछ समय हो गया है; हम बताना चाहते हैं कि गीताप्रेस में नया क्या है: नए संस्करण, बहुप्रतीक्षित पुस्तकों का पुनर्मुद्रण, और पर्वों पर भेंट देने योग्य सेट।\n\nसब www.gitapress.org पर उपलब्ध है; ₹1,000 से ₹5,000 तक के ऑर्डर पर डाक व्यय नहीं लगता।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'international', kind: 'marketing', name: 'Readers abroad',
		who: 'People outside India (an international email, or a country other than India).', why: 'Diaspora readers often buy in larger parcels; postage clarity converts them.',
		where: 'p.international', goal: 'Order by India Post abroad', timing: 'Ahead of Diwali and Gita Jayanti (allow 2–4 weeks for delivery)', channel: 'Email',
		subject: 'Gita Press books, sent to you abroad by India Post',
		body: 'Dear {name},\n\nGita Press sends books abroad from Gorakhpur by India Post. Postage is charged at the India Post rate for your country and the weight of the parcel (ITPS for smaller parcels, Air Parcel or EMS for larger ones), so a combined parcel is the most economical.\n\nReply with the books you would like and your country, and we will send you a price table with the postage, and the bank details (with SWIFT) for payment.' + SIGN + OPT_OUT,
		subject_hi: 'गीताप्रेस की पुस्तकें विदेश में — इंडिया पोस्ट द्वारा',
		body_hi: 'आदरणीय {name},\n\nगीताप्रेस गोरखपुर से इंडिया पोस्ट द्वारा विदेश में पुस्तकें भेजता है। डाक व्यय आपके देश और पार्सल के भार के अनुसार इंडिया पोस्ट की दर से लगता है, इसलिए एक साथ मँगाना सबसे किफ़ायती है।\n\nपुस्तकों के नाम और अपना देश लिखकर उत्तर दें; हम डाक व्यय सहित मूल्य-तालिका और भुगतान हेतु बैंक विवरण (SWIFT सहित) भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'bulk_institutions', kind: 'marketing', name: 'Bulk buyers, temples, trusts and booksellers',
		who: 'People who asked for books in quantity (bulk-order emails).', why: 'High value; plan festival and event distribution with them early.',
		where: 'p.bulk_requests > 0 or \'bulk_order\' = any(p.groups)', goal: 'Bulk order for festivals and events', timing: '6–8 weeks before Gita Jayanti, Ram Navami, Janmashtami, Diwali', channel: 'Email, then a phone call',
		subject: 'Planning books for your next festival or event',
		body: 'Dear {name},\n\nThank you for ordering books from Gita Press in quantity. If you are planning distribution for a coming festival, yagya, school or temple event, we can prepare the books in good time.\n\nOn bulk orders: 10% off from ₹2,001, 20% off from ₹5,001, and a further 5% on the net above ₹15,000. Postage on discounted orders is charged at actual cost. Books are packed in full cartons where possible.\n\nReply with the books and quantities and we will send a price table.' + SIGN + OPT_OUT,
		subject_hi: 'आगामी पर्व या आयोजन के लिए पुस्तकों की योजना',
		body_hi: 'आदरणीय {name},\n\nगीताप्रेस से अधिक संख्या में पुस्तकें मँगाने के लिए धन्यवाद। यदि आप आगामी पर्व, यज्ञ, विद्यालय या मंदिर के आयोजन में वितरण की योजना बना रहे हैं, तो हम समय से पुस्तकें तैयार कर सकते हैं।\n\nथोक छूट: ₹2,001 से 10%, ₹5,001 से 20%, और ₹15,000 से अधिक पर शेष राशि पर 5% अतिरिक्त। छूट वाले ऑर्डर पर डाक व्यय वास्तविक लगता है।\n\nपुस्तकें और संख्या लिखकर उत्तर दें, हम मूल्य-तालिका भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'enquired_not_ordered', kind: 'marketing', name: 'Asked about books but never ordered',
		who: 'People who wrote with a price, availability, bulk or overseas enquiry and have no order.', why: 'Warm leads: a helpful follow-up often converts.',
		where: 'p.enquiries_no_order', goal: 'Convert the enquiry', timing: '7–14 days after the enquiry', channel: 'Email (reply on the same thread where possible)',
		subject: 'Following up on the books you asked about',
		body: 'Dear {name},\n\nYou wrote to us recently about Gita Press books{books}. We wanted to make sure you have everything needed to order: the prices are in our earlier reply, and the books can also be ordered on www.gitapress.org.\n\nIf anything is unclear (availability, postage or payment) just reply here and we will help.' + SIGN + OPT_OUT,
		subject_hi: 'आपके द्वारा पूछी गई पुस्तकों के विषय में',
		body_hi: 'आदरणीय {name},\n\nआपने हाल में गीताप्रेस की पुस्तकों{books} के विषय में लिखा था। ऑर्डर करने के लिए आवश्यक सब जानकारी हमारे पिछले उत्तर में है, और पुस्तकें www.gitapress.org पर भी मँगाई जा सकती हैं।\n\nउपलब्धता, डाक व्यय या भुगतान के बारे में कुछ पूछना हो तो इसी पत्र का उत्तर दें।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'issue_recovery', kind: 'service', name: 'Had an order issue (service recovery)',
		who: 'People who reported a problem with an order (not received, damaged, wrong book, refund) and have no open issue now.', why: 'A personal follow-up after a problem builds lasting trust.',
		where: 'p.order_issues > 0 and p.open_issues = 0', goal: 'Restore trust, invite feedback', timing: '2–3 weeks after the issue was resolved', channel: 'Email',
		subject: 'Did everything reach you well?',
		body: 'Dear {name},\n\nSome time ago you wrote to us about a problem with your order. We hope it was put right to your satisfaction. If anything is still not as it should be, please reply to this email and we will look into it at once.\n\nThank you for your patience and for reading Gita Press books.' + SIGN,
		subject_hi: 'क्या सब कुछ ठीक से पहुँच गया?',
		body_hi: 'आदरणीय {name},\n\nकुछ समय पहले आपने अपने ऑर्डर में एक समस्या के बारे में लिखा था। आशा है उसका समाधान आपकी संतुष्टि के अनुसार हो गया होगा। यदि अब भी कुछ ठीक न हो, तो कृपया इस पत्र का उत्तर दें, हम तुरन्त देखेंगे।\n\nआपके धैर्य और गीताप्रेस की पुस्तकें पढ़ने के लिए धन्यवाद।' + SIGN_HI,
	},
	{
		key: 'unfulfilled', kind: 'service', name: 'Orders not yet fulfilled (status update)',
		who: 'People with an order not yet shipped, a confirmed or paid bulk order not dispatched, or an open order query.', why: 'A proactive update prevents complaints and repeat emails. Not marketing: send before any campaign.',
		where: 'p.unfulfilled > 0', goal: 'Fewer "where is my order" emails', timing: 'Now, then weekly until dispatched', channel: 'Email (one by one, from the Emails page where a thread exists)',
		subject: 'An update on your Gita Press order',
		body: 'Dear {name},\n\nThank you for your order with Gita Press. We wanted to let you know that it is being prepared and has not been dispatched yet. As soon as it is sent we will share the tracking number.\n\nIf you have any question in the meantime, please reply to this email.' + SIGN,
		subject_hi: 'आपके गीताप्रेस ऑर्डर की जानकारी',
		body_hi: 'आदरणीय {name},\n\nगीताप्रेस से ऑर्डर करने के लिए धन्यवाद। आपका ऑर्डर तैयार किया जा रहा है और अभी भेजा नहीं गया है। भेजते ही हम ट्रैकिंग संख्या बता देंगे।\n\nइस बीच कोई प्रश्न हो तो इस पत्र का उत्तर दें।' + SIGN_HI,
	},
	{
		key: 'free_books', kind: 'marketing', name: 'Asked for free books (seva and sponsorship)',
		who: 'People who asked for books free of charge (temples, libraries, prisons, students).', why: 'Connect them with donors and sponsorship, or low-cost books for distribution.',
		where: 'p.free_books', goal: 'Low-cost distribution order or sponsored books', timing: 'Before festivals', channel: 'Email',
		subject: 'Low-cost Gita Press books for distribution',
		body: 'Dear {name},\n\nYou wrote to us about books for distribution. Gita Press books are already priced at or below cost, so that everyone can have them; many readers distribute the small books (Hanuman Chalisa, Gita, Sundarkand, Vishnu Sahasranama) for a few rupees a copy.\n\nIf you tell us the purpose and the number of copies, we will send a price table with the bulk discount. Well-wishers sometimes sponsor such distribution too.' + SIGN + OPT_OUT,
		subject_hi: 'वितरण हेतु कम मूल्य की गीताप्रेस पुस्तकें',
		body_hi: 'आदरणीय {name},\n\nआपने वितरण हेतु पुस्तकों के विषय में लिखा था। गीताप्रेस की पुस्तकें लागत या उससे भी कम मूल्य पर दी जाती हैं ताकि सबको सुलभ हों; बहुत से पाठक छोटी पुस्तकें (हनुमानचालीसा, गीता, सुन्दरकाण्ड, विष्णुसहस्रनाम) कुछ ही रुपयों में वितरित करते हैं।\n\nउद्देश्य और प्रतियों की संख्या बताएँ, हम थोक छूट सहित मूल्य-तालिका भेज देंगे।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'hindi_readers', kind: 'marketing', name: 'Hindi-speaking readers',
		who: 'People who write to us in Hindi.', why: 'Send every campaign to them in Hindi; good for Hindi-only titles and Kalyan.',
		where: `p.language = 'hi'`, goal: 'Hindi campaigns', timing: 'Any campaign (use the Hindi text)', channel: 'Email in Hindi',
		subject: 'गीताप्रेस से नई पुस्तकें', body: 'Dear {name},\n\n(Use the Hindi message for this group.)' + SIGN,
		subject_hi: 'गीताप्रेस की नई पुस्तकें और पुनर्मुद्रण',
		body_hi: 'आदरणीय {name},\n\nगीताप्रेस की नई पुस्तकें, पुनर्मुद्रित ग्रन्थ और भेंट योग्य सेट अब उपलब्ध हैं। पूरी सूची www.gitapress.org पर है; ₹1,000 से ₹5,000 तक के ऑर्डर पर डाक व्यय नहीं लगता।\n\nपुस्तक चुनने में सहायता चाहें तो इस पत्र का उत्तर दें।' + SIGN_HI + OPT_OUT_HI,
	},
	{
		key: 'high_value', kind: 'marketing', name: 'High-value readers (₹3,000+ spent)',
		who: 'Gold and platinum readers by total spend (orders, and bulk orders once confirmed).', why: 'Personal attention: early access, sets, life membership, gifting.',
		where: `p.value_tier in ('gold', 'platinum')`, goal: 'Personal relationship, larger orders', timing: 'Quarterly; before Diwali', channel: 'Email, then a personal call',
		subject: 'A personal note from Gita Press',
		body: 'Dear {name},\n\nThank you for your many orders over the years. We wanted to write personally to let you know about the complete sets and new editions now available, and that we are glad to help with any larger order or gift you are planning: just reply to this email.' + SIGN + OPT_OUT,
		subject_hi: 'गीताप्रेस की ओर से एक व्यक्तिगत पत्र',
		body_hi: 'आदरणीय {name},\n\nवर्षों से आपके निरन्तर ऑर्डर के लिए हार्दिक धन्यवाद। सम्पूर्ण सेट और नए संस्करण अब उपलब्ध हैं; किसी बड़े ऑर्डर या भेंट की योजना में सहायता के लिए इस पत्र का उत्तर दें।' + SIGN_HI + OPT_OUT_HI,
	},
];

/** The segments with their size (people who can be contacted) and the message as staff last saved it. */
export async function listSegments(orgId: number) {
	const texts = new Map((await q<any>('select * from marketing_segment_texts where org_id=$1', [orgId])).map((r) => [r.segment, r]));
	const out = [];
	for (const s of SEGMENTS) {
		const r = await one<any>(`select count(*)::int as n, count(*) filter (where not coalesce(m.do_not_contact, false))::int as reachable,
		         count(*) filter (where p.language = 'hi')::int as hindi, coalesce(sum(p.orders_spend), 0)::float as spend
		    from customer_profiles p left join customer_marketing m on m.org_id=p.org_id and m.email=p.email where p.org_id=$1 and (${s.where})`, [orgId]);
		const t = texts.get(s.key);
		const last = await one<any>('select created_at, audience from marketing_campaigns where org_id=$1 and segment=$2 order by created_at desc limit 1', [orgId, s.key]);
		out.push({
			key: s.key, kind: s.kind, name: s.name, who: s.who, why: s.why, goal: s.goal, timing: s.timing, channel: s.channel, ...r,
			subject: t?.subject || s.subject, body: t?.body || s.body, subject_hi: t?.subject_hi || s.subject_hi, body_hi: t?.body_hi || s.body_hi, edited: !!t, lastCampaign: last,
		});
	}
	return out;
}

/** The people in a segment who can be contacted, with the message filled in for each (name, orders, Kalyan number, books). */
export async function segmentAudience(orgId: number, key: string, opts: { includeDnc?: boolean; limit?: number } = {}) {
	const s = SEGMENTS.find((x) => x.key === key);
	if (!s) return null;
	const t = await one<any>('select * from marketing_segment_texts where org_id=$1 and segment=$2', [orgId, key]);
	const rows = await q<any>(`select p.email, p.name, p.phone, p.city, p.state, p.pin, p.country, p.language, p.orders_count, p.orders_spend::float as orders_spend, p.last_order, p.kalyan_custnos, p.kalyan_renewal, p.books_asked, p.lifecycle
		  from customer_profiles p left join customer_marketing m on m.org_id=p.org_id and m.email=p.email
		 where p.org_id=$1 and (${s.where}) ${opts.includeDnc ? '' : 'and not coalesce(m.do_not_contact, false)'}
		 order by p.orders_spend desc nulls last, p.email limit ${Math.min(opts.limit || 100000, 100000)}`, [orgId]);
	const subject = t?.subject || s.subject, body = t?.body || s.body, subject_hi = t?.subject_hi || s.subject_hi, body_hi = t?.body_hi || s.body_hi;
	const fill = (txt: string, r: any, hi: boolean) => txt
		.replace(/\{name\}/g, (r.name || '').trim() || (hi ? 'पाठक' : 'Reader'))
		.replace(/\{orders\}/g, String(r.orders_count || 0))
		.replace(/\{kalyan_no\}/g, (r.kalyan_custnos || []).join(', ') || '—')
		.replace(/\{books\}/g, r.books_asked?.length ? `${hi ? ' (' : ' ('}${r.books_asked.slice(0, 3).join(', ')})` : '')
		.replace(/\{city\}/g, r.city || '');
	return { segment: s, subject, body, subject_hi, body_hi, rows: rows.map((r) => { const hi = r.language === 'hi'; return { ...r, use_hindi: hi, mail_subject: hi ? subject_hi : subject, mail_body: fill(hi ? body_hi : body, r, hi) }; }) };
}
