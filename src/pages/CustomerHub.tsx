/**
 * Customer database: one row per email address, built from book orders, Kalyan dispatches and email.
 *  - Dashboard: the figures that matter for running and growing the reader base.
 *  - Customers: every person, with filters (Kalyan / Gita Press / both, abroad, how many orders, not yet fulfilled,
 *    order queries …), downloads, and a card per person (orders, emails, Kalyan, tags, notes, do not contact).
 *  - Marketing: groups of people to write to, each with a proposed message in English and Hindi, the audience to
 *    download (message filled in per person), and a log of campaigns.
 *  - Kalyan customers: the uploaded Kalyan files stay in their own section, not merged (link).
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdCampaign, MdContentCopy, MdDownload, MdEdit, MdLightbulb, MdOpenInNew, MdRefresh, MdSearch } from 'react-icons/md';
import { api, qs } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Card, Empty, Facts, Kpi, Loader, Modal, PageHead, Segmented } from '../components/ui';
import { BarList, KpiRow, pct, shortInr } from '../components/dash';
import Chart from '../components/Chart';
import { COLORS, ago, fmtDate } from '../lib/format';
import { inr, num } from '../lib/purposes';
import { download } from '../lib/files';

const TABS = [{ v: 'dashboard', l: 'Dashboard' }, { v: 'list', l: 'Customers' }, { v: 'marketing', l: 'Targeted marketing' }, { v: 'kalyan', l: 'Kalyan customers (uploaded)' }];
export const LIFECYCLE: Record<string, string> = {
	new: 'New buyer', active: 'Active repeat buyer', loyal: 'Loyal (4+ orders)', one_time: 'One-time buyer', at_risk: 'At risk (6–12 months)', lapsed: 'Lapsed (12+ months)',
	prospect: 'Prospect (asked, never ordered)', kalyan_only: 'Kalyan only', contact: 'Wrote to us only',
};
const TIER: Record<string, string> = { platinum: 'Platinum (₹10,000+)', gold: 'Gold (₹3,000+)', silver: 'Silver (₹1,000+)', regular: 'Regular' };
const TIER_COLOR: Record<string, string> = { platinum: '#475569', gold: '#B7791F', silver: '#94A3B8', regular: COLORS.grey };
const GROUP: Record<string, string> = { order_status: 'Order status', order_issues: 'Order issues', kalyan: 'Kalyan', bulk_order: 'Bulk order', retail_order: 'Retail / price', international: 'International', others: 'Others' };
const SOURCE: Record<string, string> = { orders: 'Orders', kalyan: 'Kalyan', email: 'Email' };
const FILTERS = ['q', 'kind', 'international', 'ordersMin', 'ordersMax', 'unfulfilled', 'query', 'issue', 'openIssue', 'lifecycle', 'tier', 'language', 'state', 'city', 'country', 'source', 'hasPhone', 'dnc', 'tag', 'lastOrderFrom', 'lastOrderTo', 'spendMin', 'bulk', 'segment', 'kalyanType', 'renewal', 'sort', 'dir'];

export default function CustomerHub() {
	const [sp, setSp] = useSearchParams();
	const nav = useNavigate();
	const tab = TABS.find((t) => t.v === sp.get('tab'))?.v || 'dashboard';
	const toast = useToast();
	const qc = useQueryClient();
	const refresh = useMutation({
		mutationFn: () => api('/people/refresh', { method: 'POST' }),
		onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['people'] }); qc.invalidateQueries({ queryKey: ['people-dash'] }); qc.invalidateQueries({ queryKey: ['segments'] }); toast(`${num(r.profiles)} customers brought up to date in ${r.seconds}s`); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	/** Opens the customer list with these filters. */
	const openList = (f: Record<string, string>) => setSp({ tab: 'list', ...f });
	return (
		<>
			<PageHead kw="Customer" rest="database"
				sub="One row per email address, built from book orders, Kalyan dispatches and every email. Kalyan customers without an email address stay in the Kalyan section, which is kept separate."
				actions={<button className="btn sm" disabled={refresh.isPending} onClick={() => refresh.mutate()} title="Rebuild from the latest orders, Kalyan and email"><MdRefresh /> {refresh.isPending ? 'Updating…' : 'Update now'}</button>} />
			<div className="mb-16"><Segmented value={tab} options={TABS} onChange={(v) => (v === 'kalyan' ? nav('/kalyan-customers') : setSp({ tab: v }, { replace: true }))} /></div>
			{tab === 'dashboard' ? <Dashboard onList={openList} /> : tab === 'marketing' ? <Marketing onList={openList} /> : <PeopleList />}
		</>
	);
}

// ── Dashboard ───────────────────────────────────────────────────────────────────────────────────────────────
function Dashboard({ onList }: { onList: (f: Record<string, string>) => void }) {
	const { data: d, isLoading } = useQuery({ queryKey: ['people-dash'], queryFn: () => api('/people/dashboard') });
	if (isLoading || !d) return <Loader text="Building the customer database" />;
	const k = d.kpi;
	if (!k.total) return <Empty text="No customers yet: upload orders or Kalyan tracking, or read mail, then press Update now." />;
	const months = [...new Set([...d.newBuyers.map((r: any) => r.k), ...d.contacts.map((r: any) => r.k)])].sort();
	const rfm = (r: number, f: number) => d.rfm.find((x: any) => x.r === r && x.f === f)?.n || 0;
	const rfmMax = Math.max(1, ...d.rfm.map((x: any) => x.n));
	return (
		<div className="col gap-16">
			<KpiRow min={160}>
				<Kpi label="Customers (emails)" value={num(k.total)} accent={COLORS.maroon} foot={`${pct(k.with_phone, k.total)} with a mobile`} onClick={() => onList({})} />
				<Kpi label="Gita Press customers" value={num(k.gp)} accent={COLORS.saffron} foot={`${num(k.gp_only)} books only`} onClick={() => onList({ kind: 'gp' })} />
				<Kpi label="Kalyan customers" value={num(k.kalyan)} accent={COLORS.teal} foot={`${num(k.kalyan_only)} Kalyan only`} onClick={() => onList({ kind: 'kalyan' })} />
				<Kpi label="Both" value={num(k.both)} accent={COLORS.purple} foot={`${pct(k.both, k.kalyan)} of Kalyan readers buy books`} onClick={() => onList({ kind: 'both' })} />
				<Kpi label="Abroad" value={num(k.international)} accent={COLORS.blue} onClick={() => onList({ international: 'yes' })} />
				<Kpi label="Not yet fulfilled" value={num(k.unfulfilled_people)} accent={COLORS.red} foot={`${num(k.unfulfilled_items)} orders or issues open`} onClick={() => onList({ unfulfilled: 'yes' })} />
			</KpiRow>
			<KpiRow min={160}>
				<Kpi label="Buyers" value={num(k.buyers)} accent={COLORS.green} foot={`${num(k.orders)} orders`} onClick={() => onList({ ordersMin: '1' })} />
				<Kpi label="Repeat purchase rate" value={pct(k.repeat_buyers, k.buyers)} accent={COLORS.green} foot={`${num(k.repeat_buyers)} ordered twice or more`} onClick={() => onList({ ordersMin: '2' })} />
				<Kpi label="Book sales" value={shortInr(k.spend)} accent={COLORS.amber} foot={`average order ${inr(Math.round(k.orders ? k.spend / k.orders : 0))}`} />
				<Kpi label="Value per buyer" value={inr(Math.round(k.buyers ? k.spend / k.buyers : 0))} accent={COLORS.amber} foot={`${(k.buyers ? k.orders / k.buyers : 0).toFixed(2)} orders each`} />
				<Kpi label="Active (90 days)" value={num(k.active_90)} accent={COLORS.teal} foot={`${num(k.new_30)} new in 30 days`} />
				<Kpi label="At risk / lapsed" value={`${num(k.at_risk)} / ${num(k.lapsed)}`} accent={COLORS.red} onClick={() => onList({ lifecycle: 'at_risk,lapsed' })} />
			</KpiRow>
			<KpiRow min={160}>
				<Kpi label="Had an order query" value={num(k.with_queries)} accent={COLORS.blue} foot={`${num(k.queries)} emails about orders`} onClick={() => onList({ query: 'yes' })} />
				<Kpi label="Reported an issue" value={num(k.with_issues)} accent={COLORS.red} foot={`${num(k.open_issues)} still open`} onClick={() => onList({ issue: 'yes' })} />
				<Kpi label="Enquiry → order" value={pct(k.enquirers_bought, k.enquirers)} accent={COLORS.purple} foot={`${num(k.prospects)} asked but never ordered`} onClick={() => onList({ segment: 'enquired_not_ordered' })} />
				<Kpi label="Kalyan renewals due (60 days)" value={num(k.renewals_due)} accent={COLORS.teal} foot={`${num(k.kalyan_lapsed)} lapsed`} onClick={() => onList({ renewal: 'due' })} />
				<Kpi label="Bulk buyers" value={num(k.bulk_people)} accent={COLORS.saffron} foot={`${shortInr(k.bulk_value)} asked for`} onClick={() => onList({ bulk: 'yes' })} />
				<Kpi label="Do not contact" value={num(k.dnc)} accent={COLORS.general} foot="left out of every audience" onClick={() => onList({ dnc: 'only' })} />
			</KpiRow>
			<div className="xs faint">Updated {ago(k.refreshed_at)}. Select a figure to see the people behind it.</div>

			<div className="grid g-3" style={{ gap: 16 }}>
				<Card title="Who they are" sub="By where we know them from">
					<Chart type="donut" height={260} options={{ labels: ['Books only', 'Kalyan only', 'Both', 'Email only'], colors: [COLORS.saffron, COLORS.teal, COLORS.purple, COLORS.grey], legend: { position: 'bottom' }, dataLabels: { enabled: true } }}
						series={[k.gp_only, k.kalyan_only, k.both, k.neither]} />
				</Card>
				<Card title="How many times they ordered" sub="Book buyers">
					<Chart type="bar" height={260} options={{ xaxis: { categories: d.freq.map((r: any) => r.k) }, colors: [COLORS.saffron], plotOptions: { bar: { borderRadius: 3, columnWidth: '55%' } }, dataLabels: { enabled: true } }}
						series={[{ name: 'Buyers', data: d.freq.map((r: any) => r.n) }]} />
				</Card>
				<Card title="New buyers and new writers by month">
					{!months.length ? <Empty text="No dated orders or email yet." /> : <Chart type="line" height={260} options={{ xaxis: { categories: months }, colors: [COLORS.saffron, COLORS.blue], stroke: { width: 2 }, markers: { size: 4 } }}
						series={[{ name: 'First order', data: months.map((m) => d.newBuyers.find((r: any) => r.k === m)?.n || 0) }, { name: 'First email', data: months.map((m) => d.contacts.find((r: any) => r.k === m)?.n || 0) }]} />}
				</Card>
			</div>
			<div className="grid g-3" style={{ gap: 16 }}>
				<Card title="Stage" sub="Where each person is in their journey" flush>
					<BarList head="People" rows={d.lifecycle.map((r: any) => ({ k: LIFECYCLE[r.k] || r.k, n: r.n, on: () => onList({ lifecycle: r.k }) }))} height={300} />
				</Card>
				<Card title="Value tier" sub="By total spend (orders, and bulk orders once confirmed)" flush>
					<BarList head="People" extraHeads={['Spend']} rows={['platinum', 'gold', 'silver', 'regular'].map((t) => d.tiers.find((x: any) => x.k === t)).filter(Boolean).map((r: any) => ({ k: TIER[r.k], n: r.n, extra: [shortInr(r.spend)], on: () => onList({ tier: r.k }) }))} height={300} />
				</Card>
				<Card title="Recency × frequency" sub="Buyers: how recently (rows) and how often (columns) they ordered">
					<table className="table rfm-grid"><thead><tr><th />{[1, 2, 3, 4, 5].map((f) => <th key={f} className="num">{f === 5 ? '6+' : f === 4 ? '4–5' : f}</th>)}</tr></thead>
						<tbody>{[5, 4, 3, 2, 1].map((r) => <tr key={r}><td className="xs">{['', '12m+', '6–12m', '3–6m', '1–3m', '< 30 days'][r]}</td>{[1, 2, 3, 4, 5].map((f) => { const n = rfm(r, f); return <td key={f} className="num small" style={{ background: n ? `rgba(224,138,46,${0.12 + (0.75 * n) / rfmMax})` : undefined }}>{n ? num(n) : ''}</td>; })}</tr>)}</tbody></table>
					<div className="xs faint mt-8">Top right: your best readers. Top left: new, worth a second-order nudge. Bottom: lapsed, worth a win-back.</div>
				</Card>
			</div>
			<div className="grid g-3" style={{ gap: 16 }}>
				<Card title="States" sub="Customers in India" flush><BarList head="People" extraHeads={['Buyers']} rows={d.states.map((r: any) => ({ k: r.k, n: r.n, extra: [num(r.buyers)], on: () => onList({ state: r.k }) }))} height={300} share={false} empty="No states known yet." /></Card>
				<Card title="What they wrote about" sub="Email tabs" flush><BarList head="People" rows={d.topics.map((r: any) => ({ k: r.label, n: r.n }))} height={300} share={false} empty="No email yet." /></Card>
				<Card title="Books asked about in email" flush><BarList head="People" rows={d.books.map((r: any) => ({ k: r.k, n: r.n }))} height={300} share={false} empty="No books named in email yet." /></Card>
			</div>
			<div className="grid g-3" style={{ gap: 16 }}>
				<Card title="Countries abroad" flush><BarList head="People" rows={d.countries.map((r: any) => ({ k: r.k, n: r.n, on: () => onList({ country: r.k }) }))} height={240} empty="No readers abroad yet." /></Card>
				<Card title="Language they write in" flush><BarList head="People" rows={d.languages.map((r: any) => ({ k: r.k === 'hi' ? 'Hindi' : r.k === 'en' ? 'English' : r.k === 'mixed' ? 'Mixed' : r.k, n: r.n, on: ['hi', 'en', 'mixed'].includes(r.k) ? () => onList({ language: r.k }) : undefined }))} height={240} /></Card>
				<Card title="Known from" flush><BarList head="People" rows={d.sources.map((r: any) => ({ k: r.k.split(' + ').map((x: string) => SOURCE[x] || x).join(' + ') || '–', n: r.n }))} height={240} /></Card>
			</div>
		</div>
	);
}

// ── The list ────────────────────────────────────────────────────────────────────────────────────────────────
function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
	return (
		<label className="field-inline"><span className="xs faint">{label}</span>
			<select className="input sm" value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
		</label>
	);
}

function PeopleList() {
	const [sp, setSp] = useSearchParams();
	const f: Record<string, string> = Object.fromEntries(FILTERS.map((k) => [k, sp.get(k) || '']));
	const set = (p: Record<string, string>) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(p)) { if (v) n.set(k, v); else n.delete(k); } setSp(n, { replace: true }); setLimit(50); };
	const [search, setSearch] = useState(f.q);
	useEffect(() => { const t = setTimeout(() => search !== f.q && set({ q: search }), 350); return () => clearTimeout(t); }); // eslint-disable-line react-hooks/exhaustive-deps
	const [limit, setLimit] = useState(50);
	const [open, setOpen] = useState<string | null>(null);
	const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
	const { data, isLoading, isFetching } = useQuery({ queryKey: ['people', params, limit], queryFn: () => api(`/people${qs({ ...params, limit })}`), placeholderData: keepPreviousData });
	const segs = useQuery({ queryKey: ['segments'], queryFn: () => api('/marketing/segments') });
	const tags = useQuery({ queryKey: ['people-tags'], queryFn: () => api('/people/tags') });
	const toast = useToast();
	const filtered = Object.keys(params).some((k) => !['sort', 'dir'].includes(k));
	const sortBy = (k: string) => set({ sort: k, dir: f.sort === k && f.dir !== 'asc' ? 'asc' : '' });
	const Th = ({ k, children, num: isNum }: { k: string; children: ReactNode; num?: boolean }) => <th className={`${isNum ? 'num' : ''} click`} onClick={() => sortBy(k)}>{children}{f.sort === k ? (f.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>;
	const dl = (format: 'csv' | 'xlsx') => download(`/people${qs({ ...params, format })}`, `gitamail-customer-database-${new Date().toISOString().slice(0, 10)}.${format}`).catch((e) => toast(e.message, 'error'));
	return (
		<div className="col gap-12">
			<Card>
				<div className="row gap-8 wrap">
					<label className="field-inline grow" style={{ minWidth: 260 }}><span className="xs faint">Search</span><input className="input sm" placeholder="Email, name, mobile, city, PIN or Kalyan number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" /></label>
					<Sel label="Customer of" value={f.kind} onChange={(v) => set({ kind: v })} options={[['', 'Anyone'], ['gp', 'Gita Press (books)'], ['kalyan', 'Kalyan'], ['both', 'Both'], ['gp_only', 'Gita Press only'], ['kalyan_only', 'Kalyan only'], ['neither', 'Wrote only']]} />
					<Sel label="Abroad" value={f.international} onChange={(v) => set({ international: v })} options={[['', 'Any'], ['yes', 'Abroad'], ['no', 'India']]} />
					<label className="field-inline"><span className="xs faint">Orders</span>
						<span className="row gap-4"><input className="input sm num-in" type="number" min={0} placeholder="min" value={f.ordersMin} onChange={(e) => set({ ordersMin: e.target.value })} style={{ width: 64 }} />–<input className="input sm num-in" type="number" min={0} placeholder="max" value={f.ordersMax} onChange={(e) => set({ ordersMax: e.target.value })} style={{ width: 64 }} /></span></label>
					<Sel label="Not fulfilled" value={f.unfulfilled} onChange={(v) => set({ unfulfilled: v })} options={[['', 'Any'], ['yes', 'Has open orders or issues']]} />
					<Sel label="Order query" value={f.query} onChange={(v) => set({ query: v })} options={[['', 'Any'], ['yes', 'Asked about an order'], ['no', 'Never asked']]} />
					<Sel label="Issue" value={f.issue || f.openIssue} onChange={(v) => set(v === 'open' ? { openIssue: 'yes', issue: '' } : { issue: v, openIssue: '' })} options={[['', 'Any'], ['yes', 'Reported an issue'], ['open', 'Issue still open']]} />
				</div>
				<details className="mt-8" open={!!(f.lifecycle || f.tier || f.language || f.state || f.city || f.country || f.source || f.hasPhone || f.dnc || f.tag || f.lastOrderFrom || f.lastOrderTo || f.spendMin || f.bulk || f.segment || f.kalyanType || f.renewal)}>
					<summary className="small">More filters</summary>
					<div className="row gap-8 wrap mt-8">
						<Sel label="Stage" value={f.lifecycle} onChange={(v) => set({ lifecycle: v })} options={[['', 'Any'], ...Object.entries(LIFECYCLE)]} />
						<Sel label="Value tier" value={f.tier} onChange={(v) => set({ tier: v })} options={[['', 'Any'], ...Object.entries(TIER)]} />
						<Sel label="Writes in" value={f.language} onChange={(v) => set({ language: v })} options={[['', 'Any'], ['hi', 'Hindi'], ['en', 'English'], ['mixed', 'Mixed']]} />
						<Sel label="Known from" value={f.source} onChange={(v) => set({ source: v })} options={[['', 'Any'], ['orders', 'Orders'], ['kalyan', 'Kalyan tracking'], ['email', 'Email']]} />
						<Sel label="Kalyan type" value={f.kalyanType} onChange={(v) => set({ kalyanType: v })} options={[['', 'Any'], ['1Y', '1 year'], ['FY', '5 years'], ['LM', 'Life member']]} />
						<Sel label="Kalyan renewal" value={f.renewal} onChange={(v) => set({ renewal: v })} options={[['', 'Any'], ['due', 'Due in 60 days'], ['lapsed', 'Lapsed']]} />
						<Sel label="Bulk" value={f.bulk} onChange={(v) => set({ bulk: v })} options={[['', 'Any'], ['yes', 'Asked for bulk']]} />
						<Sel label="Mobile" value={f.hasPhone} onChange={(v) => set({ hasPhone: v })} options={[['', 'Any'], ['yes', 'Known'], ['no', 'Not known']]} />
						<Sel label="Contact" value={f.dnc} onChange={(v) => set({ dnc: v })} options={[['', 'Everyone'], ['exclude', 'Can be contacted'], ['only', 'Do not contact']]} />
						<Sel label="Tag" value={f.tag} onChange={(v) => set({ tag: v })} options={[['', 'Any'], ...((tags.data || []).map((t: any) => [t.tag, `${t.tag} (${t.n})`]) as [string, string][])]} />
						<Sel label="Marketing group" value={f.segment} onChange={(v) => set({ segment: v })} options={[['', 'Any'], ...((segs.data || []).map((s: any) => [s.key, s.name]) as [string, string][])]} />
						<label className="field-inline"><span className="xs faint">State</span><input className="input sm" value={f.state} onChange={(e) => set({ state: e.target.value })} style={{ width: 130 }} /></label>
						<label className="field-inline"><span className="xs faint">City</span><input className="input sm" value={f.city} onChange={(e) => set({ city: e.target.value })} style={{ width: 120 }} /></label>
						<label className="field-inline"><span className="xs faint">Country</span><input className="input sm" value={f.country} onChange={(e) => set({ country: e.target.value })} style={{ width: 110 }} /></label>
						<label className="field-inline"><span className="xs faint">Last order from</span><input className="input sm" type="date" value={f.lastOrderFrom} onChange={(e) => set({ lastOrderFrom: e.target.value })} /></label>
						<label className="field-inline"><span className="xs faint">to</span><input className="input sm" type="date" value={f.lastOrderTo} onChange={(e) => set({ lastOrderTo: e.target.value })} /></label>
						<label className="field-inline"><span className="xs faint">Spent at least (₹)</span><input className="input sm num-in" type="number" value={f.spendMin} onChange={(e) => set({ spendMin: e.target.value })} style={{ width: 90 }} /></label>
					</div>
				</details>
				<div className="row-between mt-8">
					<span className="small"><b>{num(data?.total)}</b> {filtered ? 'match' : 'customers'}{isFetching ? ' …' : ''}{data?.refreshedAt ? <span className="xs faint"> · updated {ago(data.refreshedAt)}</span> : null}</span>
					<span className="row gap-8">
						{filtered && <button className="btn ghost sm" onClick={() => { setSearch(''); setSp({ tab: 'list' }, { replace: true }); }}>Clear filters</button>}
						<button className="btn sm" onClick={() => dl('xlsx')}><MdDownload /> Excel</button>
						<button className="btn sm" onClick={() => dl('csv')}><MdDownload /> CSV</button>
					</span>
				</div>
			</Card>
			{isLoading ? <Loader /> : !data?.rows?.length ? <Empty text="No customers match these filters." /> : (
				<Card flush>
					<div className="table-wrap"><table className="table people-table">
						<thead><tr>
							<Th k="name">Customer</Th><th>Of</th><Th k="city">Place</Th><Th k="orders" num>Orders</Th><Th k="spend" num>Spend</Th><Th k="last_order">Last order</Th>
							<Th k="unfulfilled" num>Open</Th><Th k="queries" num>Queries</Th><Th k="last_email">Last email</Th><th>Stage</th>
						</tr></thead>
						<tbody>{data.rows.map((r: any) => (
							<tr key={r.email} className="click" onClick={() => setOpen(r.email)}>
								<td className="small"><b>{r.name || '–'}</b>{r.do_not_contact && <span className="badge" style={{ marginLeft: 6 }}>do not contact</span>}<div className="xs faint">{r.email}{r.phone ? ` · ${r.phone}` : ''}</div>{r.tags?.length ? <div className="xs">{r.tags.map((t: string) => <span key={t} className="chip" style={{ marginRight: 4 }}>{t}</span>)}</div> : null}</td>
								<td className="xs">{r.gp_customer && <span className="badge" style={{ background: '#FDECD8', color: '#8A4B0F' }}>Books</span>} {r.kalyan_customer && <span className="badge" style={{ background: '#DCEFEA', color: '#1F5A4E' }}>Kalyan</span>} {r.international && <span className="badge" style={{ background: '#E1ECF5', color: '#1E4A6E' }}>Abroad</span>}</td>
								<td className="small">{[r.city, r.state && !r.international ? r.state : r.country].filter(Boolean).join(', ') || '–'}{r.pin ? <div className="xs faint">{r.pin}</div> : null}</td>
								<td className="num small">{r.orders_count || '–'}</td>
								<td className="num small">{r.orders_spend ? inr(r.orders_spend) : '–'}</td>
								<td className="small">{r.last_order ? fmtDate(r.last_order) : '–'}{r.last_order_status ? <div className="xs faint">{r.last_order_status}</div> : null}</td>
								<td className="num small" title={(r.unfulfilled_why || []).join('; ')}>{r.unfulfilled ? <span style={{ color: 'var(--red)', fontWeight: 700 }}>{r.unfulfilled}</span> : ''}</td>
								<td className="num small">{r.order_queries || ''}{r.open_issues ? <div className="xs" style={{ color: 'var(--red)' }}>{r.open_issues} open</div> : null}</td>
								<td className="small">{r.last_email ? fmtDate(r.last_email) : '–'}{r.emails_in ? <div className="xs faint">{r.emails_in} email{r.emails_in > 1 ? 's' : ''}</div> : null}</td>
								<td className="xs">{LIFECYCLE[r.lifecycle] || ''}{r.value_tier && r.value_tier !== 'regular' ? <div><span className="badge" style={{ background: TIER_COLOR[r.value_tier], color: '#fff' }}>{r.value_tier}</span></div> : null}</td>
							</tr>
						))}</tbody>
					</table></div>
					{data.rows.length < data.total && <div className="row gap-8 p-12"><button className="btn sm" onClick={() => setLimit(limit + 100)}>Show 100 more</button><span className="xs faint">{num(data.rows.length)} of {num(data.total)} shown</span></div>}
				</Card>
			)}
			{open && <Person email={open} onClose={() => setOpen(null)} />}
		</div>
	);
}

function Person({ email, onClose }: { email: string; onClose: () => void }) {
	const toast = useToast();
	const qc = useQueryClient();
	const { data: p, isLoading } = useQuery({ queryKey: ['person', email], queryFn: () => api(`/people/${encodeURIComponent(email)}`) });
	const [m, setM] = useState<{ tags: string; notes: string; do_not_contact: boolean } | null>(null);
	useEffect(() => { if (p) setM({ tags: (p.tags || []).join(', '), notes: p.notes || '', do_not_contact: !!p.do_not_contact }); }, [p]);
	const save = useMutation({
		mutationFn: () => api(`/people/${encodeURIComponent(email)}`, { method: 'PATCH', body: m }),
		onSuccess: () => { qc.invalidateQueries({ queryKey: ['people'] }); qc.invalidateQueries({ queryKey: ['person', email] }); qc.invalidateQueries({ queryKey: ['people-tags'] }); toast('Saved'); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	return (
		<Modal wide title={p ? `${p.name || p.email}` : email} onClose={onClose}
			footer={m && <><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button></>}>
			{isLoading || !p ? <Loader /> : (
				<div className="col gap-12">
					<div className="grid g-2" style={{ gap: 16 }}>
						<Facts items={[
							['Email', p.email], ['Mobile', p.phone || '–'], ['Address', [p.address, p.city, p.state, p.pin].filter(Boolean).join(', ') || '–'], ['Country', p.country || '–'],
							['Customer of', [p.gp_customer && 'Gita Press (books)', p.kalyan_customer && 'Kalyan'].filter(Boolean).join(' and ') || 'Wrote to us only'],
							['Known from', (p.sources || []).map((s: string) => SOURCE[s] || s).join(', ')], ['Stage', LIFECYCLE[p.lifecycle] || '–'], ['Value', `${p.value_tier ? TIER[p.value_tier] || p.value_tier : '–'}${p.rfm ? ` · ${p.rfm}` : ''}`],
						]} />
						<Facts items={[
							['Orders', `${p.orders_count}${p.orders_count ? ` · ${inr(p.orders_spend)} · first ${fmtDate(p.first_order)} · last ${fmtDate(p.last_order)}` : ''}`],
							['Not yet fulfilled', p.unfulfilled ? (p.unfulfilled_why || []).join('; ') : 'nothing open'],
							['Emails', `${p.emails_in}${p.emails_in ? ` in ${p.conversations} conversation${p.conversations > 1 ? 's' : ''}, last ${fmtDate(p.last_email)}` : ''}`],
							['Order queries / issues', `${p.order_queries} / ${p.order_issues}${p.open_issues ? ` (${p.open_issues} open)` : ''}`],
							['Bulk', p.bulk_requests ? `${p.bulk_requests} request(s), ${inr(p.bulk_value)}${p.bulk_stage ? `, ${p.bulk_stage}` : ''}` : '–'],
							['Kalyan', p.kalyan_custnos?.length ? `${p.kalyan_custnos.join(', ')}${p.kalyan_type ? ` · ${p.kalyan_type}` : ''}${p.kalyan_last_dispatch ? ` · last sent ${fmtDate(p.kalyan_last_dispatch)}` : ''}${p.kalyan_renewal ? ` · renewal ${fmtDate(p.kalyan_renewal, 'MMM yyyy')} (est.)` : ''}` : '–'],
							['Writes in', p.language === 'hi' ? 'Hindi' : p.language === 'en' ? 'English' : p.language || '–'],
							['Books asked about', (p.books_asked || []).join(', ') || '–'],
						]} />
					</div>
					{m && (
						<Card title="For marketing" accent={COLORS.saffron}>
							<div className="grid g-2" style={{ gap: 12 }}>
								<div className="field"><label>Tags (comma separated)</label><input className="input" value={m.tags} onChange={(e) => setM({ ...m, tags: e.target.value })} placeholder="e.g. temple trust, Diwali 2026" /></div>
								<label className="row gap-8 small" style={{ alignSelf: 'end' }}><input type="checkbox" checked={m.do_not_contact} onChange={(e) => setM({ ...m, do_not_contact: e.target.checked })} /> Do not contact (left out of every marketing audience)</label>
							</div>
							<div className="field mt-8"><label>Notes</label><textarea className="input" rows={2} value={m.notes} onChange={(e) => setM({ ...m, notes: e.target.value })} /></div>
						</Card>
					)}
					{p.orders?.length > 0 && <Card title={`Orders (${p.orders.length})`} flush><div className="table-wrap" style={{ maxHeight: 220 }}><table className="table"><thead><tr><th>Order</th><th>Date</th><th className="num">Total</th><th>Status</th><th>Tracking</th></tr></thead>
						<tbody>{p.orders.map((o: any) => <tr key={o.order_id}><td className="mono small">{o.order_id}</td><td className="small">{fmtDate(o.ordered_at)}</td><td className="num small">{inr(o.total)}</td><td className="small">{o.status_label}{o.unfulfilled && <span className="badge" style={{ marginLeft: 6, background: '#FDE8E8', color: '#9B1C1C' }}>not shipped</span>}</td><td className="small">{o.tracking_id || '–'}{o.partner ? <div className="xs faint">{o.partner}</div> : null}</td></tr>)}</tbody></table></div></Card>}
					{p.conversations?.length > 0 && <Card title={`Emails (${p.conversations.length})`} flush><div className="table-wrap" style={{ maxHeight: 220 }}><table className="table"><thead><tr><th>Subject</th><th>Tab</th><th>Date</th><th>Reply</th><th /></tr></thead>
						<tbody>{p.conversations.map((c: any) => <tr key={c.id}><td className="small">{c.subject}{c.summary ? <div className="xs faint">{c.summary}</div> : null}</td><td className="xs">{GROUP[c.primary_group] || c.primary_group}{c.bulk_stage ? ` · ${c.bulk_stage}` : ''}</td><td className="small">{fmtDate(c.last_inbound_at)}</td><td className="xs">{c.reply_status}</td><td><Link to={`/emails?tab=all&open=${c.id}`} className="btn ghost icon sm" title="Open the email"><MdOpenInNew /></Link></td></tr>)}</tbody></table></div></Card>}
					{p.kalyan?.length > 0 && <Card title="Kalyan" flush><div className="table-wrap"><table className="table"><thead><tr><th>Customer no.</th><th>Name</th><th>Type</th><th>Mode</th><th>Last dispatch</th><th>Registered</th></tr></thead>
						<tbody>{p.kalyan.map((k: any) => <tr key={k.custno}><td className="mono small">{k.custno}</td><td className="small">{k.name}<div className="xs faint">{[k.city, k.pin].filter(Boolean).join(' ')}</div></td><td className="small">{k.sub_type}</td><td className="small">{k.mode}</td><td className="small">{fmtDate(k.last_dispatch)}</td><td className="small">{fmtDate(k.regdate)}{k.dead ? ' · inactive' : ''}</td></tr>)}</tbody></table></div></Card>}
				</div>
			)}
		</Modal>
	);
}

// ── Targeted marketing ──────────────────────────────────────────────────────────────────────────────────────
function Marketing({ onList }: { onList: (f: Record<string, string>) => void }) {
	const { can } = useAuth();
	const toast = useToast();
	const qc = useQueryClient();
	const { data: segs, isLoading } = useQuery({ queryKey: ['segments'], queryFn: () => api('/marketing/segments') });
	const camps = useQuery({ queryKey: ['campaigns'], queryFn: () => api('/marketing/campaigns') });
	const [edit, setEdit] = useState<any>(null);
	const [kind, setKind] = useState<'all' | 'marketing' | 'service'>('all');
	const record = useMutation({
		mutationFn: (s: any) => api('/marketing/campaigns', { body: { segment: s.key } }),
		onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['campaigns'] }); qc.invalidateQueries({ queryKey: ['segments'] }); toast(`Campaign recorded: ${num(r.audience)} people`); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	const copy = async (s: any) => {
		try {
			const r = await api(`/marketing/segments/${s.key}/audience?emails=1&limit=1`);
			await navigator.clipboard.writeText((r.emails || []).join(', '));
			toast(`${num(r.emails?.length)} addresses copied: paste them in Bcc`);
		} catch (e: any) { toast(e.message, 'error'); }
	};
	const shown = useMemo(() => (segs || []).filter((s: any) => kind === 'all' || s.kind === kind), [segs, kind]);
	if (isLoading || !segs) return <Loader text="Working out the groups" />;
	return (
		<div className="col gap-16">
			<Card accent={COLORS.saffron} title="How to use these groups" sub="Each group is worked out from the customer database every time it is updated. People marked “do not contact” are always left out.">
				<ol className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
					<li>Pick a group, check who is in it (<b>See people</b>) and read the proposed message; change it if you like (<b>Edit message</b>) — it is saved for next time.</li>
					<li><b>Download</b> the audience: one row per person with the subject and the message already filled in with their name (in Hindi for readers who write in Hindi).</li>
					<li>Send from Gmail (mail merge) or your bulk-mail tool, or copy the addresses into Bcc. Gita Mail never sends marketing mail by itself.</li>
					<li><b>Record campaign</b> keeps who it went to and when, so the same people are not written to too often. Every marketing message ends with a line to opt out; mark those who reply “stop” as <i>do not contact</i>.</li>
				</ol>
			</Card>
			<div className="row-between"><Segmented value={kind} options={[{ v: 'all', l: 'All groups' }, { v: 'marketing', l: 'Marketing' }, { v: 'service', l: 'Service updates' }]} onChange={setKind} /><span className="xs faint">{segs.length} groups</span></div>
			<div className="grid g-2" style={{ gap: 16 }}>
				{shown.map((s: any) => (
					<Card key={s.key} accent={s.kind === 'service' ? COLORS.blue : COLORS.saffron}
						title={<div><h2 style={{ margin: 0 }}>{s.name}</h2><div className="xs faint">{s.kind === 'service' ? 'Service update' : 'Marketing'}{s.edited ? ' · message edited' : ''}{s.lastCampaign ? ` · last sent to ${num(s.lastCampaign.audience)} on ${fmtDate(s.lastCampaign.created_at)}` : ''}</div></div>}
						actions={<div className="kpi-value" style={{ fontSize: 22 }} title="People who can be contacted">{num(s.reachable)}</div>}>
						<div className="small">{s.who}</div>
						<div className="xs faint mt-4">{s.why}</div>
						<div className="row gap-12 wrap xs mt-8"><span><b>Goal:</b> {s.goal}</span><span><b>When:</b> {s.timing}</span><span><b>How:</b> {s.channel}</span></div>
						<div className="xs mt-4 faint">{num(s.n)} in the group{s.n !== s.reachable ? `, ${num(s.n - s.reachable)} marked do not contact` : ''}{s.hindi ? ` · ${num(s.hindi)} get the Hindi message` : ''}{s.spend ? ` · ${shortInr(s.spend)} bought so far` : ''}</div>
						<div className="proposed-mail mt-8"><div className="xs"><b>Subject:</b> {s.subject}</div><div className="xs faint mail-preview">{s.body.slice(0, 260)}{s.body.length > 260 ? '…' : ''}</div></div>
						<div className="row gap-8 wrap mt-8">
							<button className="btn ghost sm" onClick={() => onList({ segment: s.key, dnc: 'exclude' })}><MdSearch /> See people</button>
							<button className="btn ghost sm" onClick={() => setEdit(s)}><MdEdit /> {can('manager') ? 'Edit message' : 'Message'}</button>
							<button className="btn sm" disabled={!s.reachable} onClick={() => download(`/marketing/segments/${s.key}/audience?format=xlsx`, `gitamail-${s.key}-${new Date().toISOString().slice(0, 10)}.xlsx`).catch((e) => toast(e.message, 'error'))}><MdDownload /> Download</button>
							<button className="btn ghost sm" disabled={!s.reachable} onClick={() => copy(s)}><MdContentCopy /> Copy addresses</button>
							{can('manager') && <button className="btn ghost sm" disabled={!s.reachable || record.isPending} onClick={() => record.mutate(s)}><MdCampaign /> Record campaign</button>}
						</div>
					</Card>
				))}
			</div>
			<Ideas k={segs} />
			<Card title="Campaigns" sub="What was sent to which group, and when" flush>
				{!camps.data?.length ? <div className="p-12"><Empty text="No campaign recorded yet." /></div> : (
					<div className="table-wrap"><table className="table"><thead><tr><th>Date</th><th>Campaign</th><th>Subject</th><th className="num">People</th><th>Status</th><th>By</th></tr></thead>
						<tbody>{camps.data.map((c: any) => <CampaignRow key={c.id} c={c} />)}</tbody></table></div>
				)}
			</Card>
			{edit && <EditMessage s={edit} onClose={() => setEdit(null)} />}
		</div>
	);
}

function CampaignRow({ c }: { c: any }) {
	const { can } = useAuth();
	const qc = useQueryClient();
	const set = useMutation({ mutationFn: (status: string) => api(`/marketing/campaigns/${c.id}`, { method: 'PATCH', body: { status } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }) });
	return (
		<tr><td className="small">{fmtDate(c.created_at)}</td><td className="small">{c.name}</td><td className="small">{c.subject}</td><td className="num small">{num(c.audience)}</td>
			<td>{can('manager') ? <select className="input sm" style={{ width: 'auto' }} value={c.status} onChange={(e) => set.mutate(e.target.value)}><option value="planned">Planned</option><option value="exported">Exported</option><option value="sent">Sent</option></select> : c.status}</td>
			<td className="small">{c.created_by || '–'}</td></tr>
	);
}

function EditMessage({ s, onClose }: { s: any; onClose: () => void }) {
	const { can } = useAuth();
	const toast = useToast();
	const qc = useQueryClient();
	const [t, setT] = useState({ subject: s.subject, body: s.body, subject_hi: s.subject_hi, body_hi: s.body_hi });
	const [lang, setLang] = useState<'en' | 'hi'>('en');
	const save = useMutation({
		mutationFn: (body: any) => api(`/marketing/segments/${s.key}`, { method: 'PUT', body }),
		onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['segments'] }); toast('Message saved'); if (r) setT({ subject: r.subject, body: r.body, subject_hi: r.subject_hi, body_hi: r.body_hi }); onClose(); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	const m = can('manager');
	const sk = lang === 'en' ? 'subject' : 'subject_hi', bk = lang === 'en' ? 'body' : 'body_hi';
	return (
		<Modal wide title={`Message: ${s.name}`} onClose={onClose}
			footer={<>{m && s.edited && <button className="btn ghost" onClick={() => save.mutate({ reset: true })}>Back to the proposed message</button>}<button className="btn" onClick={onClose}>Close</button>{m && <button className="btn primary" disabled={save.isPending} onClick={() => save.mutate(t)}>Save</button>}</>}>
			<div className="row-between mb-8"><Segmented value={lang} options={[{ v: 'en', l: 'English' }, { v: 'hi', l: 'हिन्दी' }]} onChange={setLang} /><span className="xs faint">Fill-ins: {'{name}'} {'{orders}'} {'{kalyan_no}'} {'{books}'} {'{city}'}</span></div>
			<div className="field"><label>Subject</label><input className="input" disabled={!m} value={(t as any)[sk]} onChange={(e) => setT({ ...t, [sk]: e.target.value })} /></div>
			<div className="field mt-8"><label>Message</label><textarea className="input" rows={14} disabled={!m} value={(t as any)[bk]} onChange={(e) => setT({ ...t, [bk]: e.target.value })} /></div>
			<div className="xs faint mt-8">Readers who write in Hindi get the Hindi message; everyone else the English one. Keep the opt-out line at the end of marketing messages.</div>
		</Modal>
	);
}

/** Other ways to use the data for marketing: a calendar, quick wins and what to watch. */
function Ideas({ k }: { k: any[] }) {
	const n = (key: string) => k.find((s) => s.key === key)?.reachable || 0;
	return (
		<Card title={<span><MdLightbulb style={{ verticalAlign: -3, color: COLORS.saffron }} /> More ways to use the database</span>} accent={COLORS.amber}>
			<div className="grid g-2" style={{ gap: 16 }}>
				<div className="small">
					<b>Festival calendar</b> (send 4–6 weeks ahead; abroad 6–8 weeks):
					<ul className="mt-4" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
						<li>Gita Jayanti (Margashirsha Shukla Ekadashi): Gita editions to everyone; bulk Gitas to temples and trusts.</li>
						<li>Kalyan year and special issue (Jan): renewals due, lapsed Kalyan, book buyers without Kalyan.</li>
						<li>Ram Navami, Hanuman Jayanti: Ramcharitmanas, Sundarkand, Hanuman Chalisa packs.</li>
						<li>Janmashtami, Navratri to Diwali: gift sets to loyal and high-value readers; win-back to lapsed buyers.</li>
					</ul>
				</div>
				<div className="small">
					<b>Quick wins now</b>
					<ul className="mt-4" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
						<li>Send the <b>status update</b> to {num(n('unfulfilled'))} people with open orders before any campaign: fewer “where is my order” emails.</li>
						<li>Cross-sell: {num(n('kalyan_no_books'))} Kalyan readers have never bought a book; {num(n('books_no_kalyan'))} book buyers do not take Kalyan.</li>
						<li>Follow up {num(n('enquired_not_ordered'))} people who asked prices but did not order (7–14 days after).</li>
						<li>Nudge {num(n('one_time_recent'))} one-time buyers towards a second order.</li>
					</ul>
				</div>
				<div className="small">
					<b>Good practice</b>
					<ul className="mt-4" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
						<li>Write to one person at most once a fortnight; check the campaign log first.</li>
						<li>Send in small batches (a few hundred a day) from a Gita Press address, so mail is not marked as spam.</li>
						<li>Use tags for groups you build by hand (e.g. “temple trust”, “school”, “Diwali 2026”) and filter by them.</li>
						<li>Readers who write in Hindi get Hindi messages automatically.</li>
					</ul>
				</div>
				<div className="small">
					<b>What to watch after a campaign</b>
					<ul className="mt-4" style={{ paddingLeft: 18, lineHeight: 1.6 }}>
						<li>New orders from the group in the following 30 days (filter: marketing group + last order from the campaign date).</li>
						<li>Replies and opt-outs (mark <i>do not contact</i>).</li>
						<li>On the dashboard: repeat purchase rate, enquiry → order, renewals, and the recency × frequency grid moving up.</li>
					</ul>
				</div>
			</div>
		</Card>
	);
}
