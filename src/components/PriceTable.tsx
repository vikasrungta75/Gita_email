/**
 * The price table in a reply. Every field can be changed by staff: books and quantities, the unit price and the line
 * total (a hand price is kept and marked), the discount (as the slab gives it, a percentage or an amount), the postage
 * (as the rules give it, an amount, free, or extra at actual cost) and, abroad, the country and the parcel weight.
 * Nothing changes the reply until it is saved; "Finalise" saves and locks the table (prices stay as they are even if
 * the book list changes) until it is reopened.
 *
 * Postage rules (Master data → Freight charges): with any discount, postage is extra at actual cost; with no discount,
 * above ₹1,000 and below ₹5,000 it is free. Abroad, the India Post international tariff by weight is added.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAdd, MdCheckCircle, MdClose, MdLock, MdLockOpen, MdRestartAlt, MdSave } from 'react-icons/md';
import { api } from '../api/client';
import { useToast } from '../contexts/ToastContext';

const money = (n: number | null | undefined) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
type Row = { code: string; qty: number; qty_stated: boolean; title: string; hindi?: string | null; unit: number | null; listUnit?: number | null; hand?: boolean; available: boolean | null; branch?: string | null; parts?: { code: string; title: string; copies: number }[]; setKind?: string | null; carton?: number | null };
const rowsOf = (t: any): Row[] => (t?.lines || []).map((l: any) => ({ code: l.code, qty: l.qty, qty_stated: l.qty_stated, title: l.title, hindi: l.hindi, unit: l.unit, listUnit: l.handPrice ? l.listUnit ?? null : l.unit, hand: !!l.handPrice, available: l.available, branch: l.branch, parts: l.parts, setKind: l.setKind, carton: l.carton }));
const partsLabel = (parts?: Row['parts']) => (!parts?.length ? '' : parts.length === 1 && parts[0].copies > 1 ? `${parts[0].copies} copies of ${parts[0].code} ${parts[0].title}` : `Books: ${parts.map((x) => `${x.code} ${x.title}${x.copies > 1 ? ` ×${x.copies}` : ''}`).join('; ')}`);

export function Availability({ v, branch }: { v: boolean | null; branch?: string | null }) {
	if (v === null) return <span className="xs faint" title="Stock not uploaded">not known</span>;
	return <span className={`avail ${v ? 'yes' : 'no'}`}>{v ? 'Available' : 'Currently unavailable'}{branch ? <span className="xs faint"> · also at {branch}</span> : null}</span>;
}

/** The lines under the books (same wording as the email: server/email/prices.ts footRows). */
export function footRows(t: any, hindi: boolean): [string, string][] {
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const foot: [string, string][] = [];
	const ab = t.abroad;
	const intl = t.kind === 'international';
	const actuals = t.postageMode === 'actuals';
	const hasPost = intl ? ab?.postage != null || actuals : t.postageMode != null;
	const extra = !!(t.discount && t.discount.amount) || hasPost;
	if (extra) foot.push([L('Books total', 'पुस्तकों का मूल्य'), money(t.bookValue)]);
	if (t.discount && t.discount.amount) foot.push([`${L('Discount', 'छूट')} (${t.discount.label})`, `− ${money(t.discount.amount)}`]);
	const est = intl && !!ab?.estimated && ab?.postage != null && ab?.source !== 'hand';
	const about = (v: string) => (est ? `${L('about', 'लगभग')} ${v}` : v);
	if (actuals) foot.push([L('Postage (extra, at actual cost; we will confirm the amount at dispatch)', 'डाक व्यय (अतिरिक्त, वास्तविक खर्च के अनुसार; भेजते समय राशि बताई जाएगी)'), L('at actuals', 'वास्तविक')]);
	else if (!intl && t.postageMode != null) foot.push([L('Postage', 'डाक खर्च'), t.postage === 0 ? L('Free', 'निःशुल्क') : money(t.postage)]);
	else if (intl && ab && ab.postage != null) {
		if (ab.source === 'hand') foot.push([L(`Postage to ${ab.tariffCountry || ab.country || 'your country'}`, `डाक व्यय — ${ab.tariffCountry || ab.country || ''}`), ab.postage === 0 ? L('Free', 'निःशुल्क') : money(ab.postage)]);
		else {
			const kg = ab.grams ? `${est ? L('about ', 'लगभग ') : ''}${(ab.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : '';
			const note = est ? L('; estimated from the book sizes, confirmed at dispatch', '; पुस्तकों के आकार से अनुमानित, भेजते समय पक्का होगा') : '';
			const gst = ab.gstPct ? L(`, incl. ${ab.gstPct}% GST`, `, ${ab.gstPct}% जीएसटी सहित`) : '';
			const svc = ab.source === 'tariff' ? `India Post${ab.service ? ` ${ab.service}` : ''}` : 'India Post air parcel';
			const pk = ab.source === 'tariff' ? ((ab.packages || 0) > 1 ? L(`, ${ab.packages} packages`, `, ${ab.packages} पैकेट`) : '') : ab.parcels > 1 ? L(`, ${ab.parcels} parcels`, `, ${ab.parcels} पार्सल`) : '';
			foot.push([L(`Postage by ${svc} to ${ab.tariffCountry} (${kg}${pk}${gst}${note})`, `${svc} डाक व्यय — ${ab.tariffCountry} (${kg}${pk}${gst}${note})`), about(money(ab.postage))]);
		}
	}
	const grand = actuals ? L('Grand total for the books (postage extra, at actual cost)', 'पुस्तकों की कुल देय राशि (डाक व्यय अतिरिक्त, वास्तविक)')
		: est ? L('Grand total (about; postage confirmed at dispatch)', 'कुल देय राशि (लगभग; डाक व्यय भेजते समय पक्का होगा)')
		: t.kind === 'bulk' || extra ? L('Grand total (amount to pay)', 'कुल देय राशि') : L('Grand total', 'कुल योग');
	foot.push([grand, t.total == null ? L('to confirm', 'पुष्टि होनी है') : about(money(t.total))]);
	return foot;
}

/** The table as it appears in the reply (read-only), where the draft has {{PRICE_TABLE}}. */
export function PriceTableView({ table, hindi }: { table: any; hindi?: boolean }) {
	if (!table?.lines?.length) return <div className="xs faint">[price table: no books yet]</div>;
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const foot = footRows(table, !!hindi);
	return (
		<table className="price-view">
			<thead><tr><th>{L('Book', 'पुस्तक')}</th><th>{L('Quantity', 'संख्या')}</th><th>{L('Unit price (₹)', 'मूल्य प्रति (₹)')}</th><th>{L('Total (₹)', 'कुल (₹)')}</th></tr></thead>
			<tbody>{table.lines.map((l: any, i: number) => <tr key={i}><td>{hindi && l.hindi ? l.hindi : l.title} ({L('code', 'कोड')} {l.code}){l.parts?.length ? <div className="xs faint">{partsLabel(l.parts)}</div> : null}</td><td>{l.qty}</td><td>{l.unit === null ? L('to confirm', 'पुष्टि होनी है') : money(l.unit)}</td><td>{money(l.total)}</td></tr>)}</tbody>
			<tfoot>{foot.map(([a, b], i) => <tr key={i} className={i === foot.length - 1 ? 'grand' : ''}><td colSpan={3}>{a}</td><td>{b}</td></tr>)}</tfoot>
		</table>
	);
}

function BookSearch({ onPick }: { onPick: (b: any) => void }) {
	const [text, setText] = useState('');
	const [deb, setDeb] = useState('');
	const [open, setOpen] = useState(false);
	useEffect(() => { const t = setTimeout(() => setDeb(text.trim()), 250); return () => clearTimeout(t); }, [text]);
	const found = useQuery({ queryKey: ['book-search', deb], enabled: deb.length >= 1, queryFn: () => api(`/books/search?q=${encodeURIComponent(deb)}`) });
	return (
		<div className="book-search">
			<input className="input sm" placeholder="Add a book: code or title (Hindi or English)" value={text} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
				onChange={(e) => { setText(e.target.value); setOpen(true); }} aria-label="Find a book to add" />
			{open && deb && (found.data || []).length > 0 && (
				<div className="book-results" role="listbox">
					{found.data.map((b: any) => (
						<button key={b.code} role="option" className="book-result" onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(b); setText(''); setOpen(false); }}>
							<span className="mono xs">{b.code}</span> <span className="grow">{b.name}{b.hindi_title ? <span className="xs faint"> · {b.hindi_title}</span> : null}</span> <span className="xs">{b.price === null ? 'no price' : `₹${money(b.price)}`}</span>
						</button>
					))}
				</div>
			)}
			{open && deb && found.data && !found.data.length && <div className="book-results"><div className="xs faint" style={{ padding: 8 }}>No book found for "{deb}"</div></div>}
		</div>
	);
}

type Disc = { mode: 'auto' | 'pct' | 'amount'; value: string };
type Post = { mode: 'auto' | 'charge' | 'free' | 'actuals'; amount: string };
interface Draft { rows: Row[]; disc: Disc; post: Post; country: string; grams: string; note: string }
const draftOf = (t: any): Draft => {
	const ov = t?.overrides || {};
	return {
		rows: rowsOf(t),
		disc: ov.discount?.pct != null ? { mode: 'pct', value: String(ov.discount.pct) } : ov.discount?.amount != null ? { mode: 'amount', value: String(ov.discount.amount) } : { mode: 'auto', value: '' },
		post: ov.postage?.mode ? { mode: ov.postage.mode, amount: ov.postage.amount != null ? String(ov.postage.amount) : '' } : { mode: 'auto', amount: '' },
		country: t?.abroad?.country || '', grams: t?.abroad?.given && t?.abroad?.grams ? String(t.abroad.grams) : '', note: ov.note || '',
	};
};
const sig = (d: Draft) => JSON.stringify([d.rows.map((r) => [r.code, r.qty, r.hand ? r.unit : null]), d.disc, d.post, d.country, d.grams, d.note]);
const num = (v: string) => (v === '' || v === null || v === undefined ? null : Number(v));

export function PriceTableEditor({ emailId, table, canEdit: canEdit0, header }: { emailId: number; table: any; canEdit: boolean; header?: React.ReactNode }) {
	const toast = useToast();
	const qc = useQueryClient();
	const [server, setServer] = useState<any>(table);
	const [d, setD] = useState<Draft>(draftOf(table));
	const saved = useRef(sig(draftOf(table)));
	useEffect(() => { setServer(table); const x = draftOf(table); setD(x); saved.current = sig(x); }, [table]);
	const final = server?.status === 'final';
	const canEdit = canEdit0 && !final;
	const intl = server?.kind === 'international';
	const countries = useQuery({ queryKey: ['intl-countries'], enabled: intl && canEdit0, queryFn: () => api('/intl-countries'), staleTime: 3600_000 });
	const put = useMutation({
		mutationFn: (body: any) => api(`/emails/${emailId}/price-items`, { method: 'PUT', body }),
		onSuccess: (t: any, body: any) => {
			setServer(t); const x = draftOf(t); setD(x); saved.current = sig(x);
			qc.invalidateQueries({ queryKey: ['email', emailId] }); qc.invalidateQueries({ queryKey: ['emails'] });
			toast(body.action === 'finalize' ? 'Price table finalised: the reply uses it as it is' : body.action === 'reopen' ? 'Price table reopened for changes' : body.reset ? 'Books taken from the email again' : 'Price table saved');
		},
		onError: (e: any) => toast(e.message, 'error'),
	});
	const dirty = sig(d) !== saved.current;
	const body = (action?: 'save' | 'finalize') => ({
		action,
		items: d.rows.map((r) => ({ code: r.code, qty: r.qty })),
		units: Object.fromEntries([...d.rows.map((r) => [r.code, r.hand && r.unit !== null ? r.unit : null]), ...(server?.lines || []).filter((l: any) => !d.rows.some((r) => r.code === l.code)).map((l: any) => [l.code, null])]),
		discount: d.disc.mode === 'pct' ? { pct: num(d.disc.value) ?? 0 } : d.disc.mode === 'amount' ? { amount: num(d.disc.value) ?? 0 } : null,
		postage: d.post.mode === 'auto' ? null : { mode: d.post.mode, amount: d.post.mode === 'charge' ? num(d.post.amount) ?? 0 : null },
		note: d.note,
		...(intl ? { country: d.country || null, parcelGrams: num(d.grams) } : {}),
	});
	const setRow = (i: number, patch: Partial<Row>) => setD({ ...d, rows: d.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
	const setQty = (i: number, v: string) => setRow(i, { qty: Math.max(1, Math.min(100000, Math.round(Number(v) || 1))), qty_stated: true });
	const setUnit = (i: number, v: string) => setRow(i, v === '' ? { unit: d.rows[i].listUnit ?? null, hand: false } : { unit: Math.max(0, Number(v)), hand: true });
	const setLineTotal = (i: number, v: string) => { const r = d.rows[i]; if (v === '') return setUnit(i, ''); setRow(i, { unit: Math.round((Math.max(0, Number(v)) / r.qty) * 100) / 100, hand: true }); };
	// live figures while editing; the rules (slab discount, postage) are worked out again on Save
	const bookValue = useMemo(() => d.rows.reduce((a, r) => a + (r.unit === null ? 0 : r.unit * r.qty), 0), [d.rows]);
	const booksChanged = Math.abs(bookValue - (server?.bookValue || 0)) > 0.004;
	const discAmt: number | null = d.disc.mode === 'pct' ? Math.round(bookValue * (num(d.disc.value) || 0)) / 100 : d.disc.mode === 'amount' ? Math.min(bookValue, num(d.disc.value) || 0) : booksChanged ? null : server?.discount?.amount || 0;
	const postMode = d.post.mode === 'auto' ? (dirty ? null : server?.postageMode) : d.post.mode;
	const postAmt: number | null = d.post.mode === 'charge' ? num(d.post.amount) || 0 : d.post.mode === 'free' || d.post.mode === 'actuals' ? 0 : dirty ? null : server?.postage ?? null;
	const grand = discAmt === null || (postAmt === null && postMode !== 'actuals') || d.rows.some((r) => r.unit === null) ? null : Math.round((bookValue - discAmt + (postMode === 'actuals' ? 0 : postAmt || 0)) * 100) / 100;
	const flagged = d.rows.filter((r) => !r.qty_stated).length;
	const ab = server?.abroad || {};
	const est = intl && !!ab.estimated && ab.postage != null && !dirty;
	const statusBadge = final ? <span className="badge" style={{ background: '#166534', color: '#fff' }}><MdLock /> Final{server?.finalAt ? ` · ${new Date(server.finalAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}</span>
		: server?.status === 'saved' && !dirty ? <span className="badge" style={{ background: '#E0F2FE', color: '#075985' }}><MdCheckCircle /> Saved</span>
		: dirty ? <span className="badge" style={{ background: '#FEF3C7', color: '#92400E' }}>Unsaved changes</span> : null;
	return (
		<div className={`price-editor ${final ? 'is-final' : ''}`}>
			<div className="row-between">
				<span className="small"><b>Price table</b> {statusBadge} <span className="xs faint">prices from the book list{server?.stockAsOf ? ` · stock as of ${server.stockAsOf}` : ''}{server?.edited ? ' · books changed by hand' : ''}</span></span>
				<span className="row gap-8">{header}{canEdit && server?.edited && <button className="btn ghost sm" disabled={put.isPending} onClick={() => put.mutate({ reset: true })} title="Use the books and quantities from the email again, and clear prices set by hand"><MdRestartAlt /> From the email</button>}</span>
			</div>
			<div className="table-wrap mt-8"><table className="table price-table">
				<thead><tr><th>Book</th><th className="num">Quantity</th><th className="num">Price (₹)</th><th className="num">Total (₹)</th><th>Availability</th><th /></tr></thead>
				<tbody>
					{d.rows.map((r, i) => (
						<tr key={`${r.code}-${i}`}>
							<td className="small">{r.title}{r.parts?.length ? <span className="badge set-badge">set</span> : null}{r.hindi ? <div className="xs faint">{r.hindi}</div> : null}<div className="xs faint mono">code {r.code}</div>{r.parts?.length ? <div className="xs faint">{partsLabel(r.parts)}</div> : null}{/^Old Amazon/.test(r.setKind || '') ? <div className="xs qty-flag">An old Amazon combo code, not in the combo list: check these are the right books before sending.</div> : null}</td>
							<td className="num">
								<input className={`input sm qty ${!r.qty_stated ? 'flag' : ''}`} type="number" min={1} value={r.qty} disabled={!canEdit} onChange={(e) => setQty(i, e.target.value)} aria-label={`Quantity of ${r.title}`} />
								{!r.qty_stated && <div className="xs qty-flag" title="The reader did not say how many; 1 is assumed">not stated, 1 assumed</div>}
								{server?.kind === 'bulk' && r.carton && r.qty >= r.carton ? <div className="xs faint" title={`${r.carton} per carton (Suchi)`}>{Math.floor(r.qty / r.carton)} carton{Math.floor(r.qty / r.carton) > 1 ? 's' : ''}{r.qty % r.carton ? ` + ${r.qty % r.carton}` : ''}</div> : null}
							</td>
							<td className="num small">
								<MoneyIn value={r.unit} disabled={!canEdit} label={`Price of ${r.title}`} hand={r.hand} onChange={(v) => setUnit(i, v)} placeholder="price" />
								{r.hand && <div className="xs qty-flag" title={r.listUnit != null ? `Book list: ₹${money(r.listUnit)}` : 'No book-list price'}>set by hand{r.listUnit != null ? ` (list ${money(r.listUnit)})` : ''}</div>}
								{r.unit === null && !r.hand && <div className="xs fact-missing">no price</div>}
							</td>
							<td className="num small"><MoneyIn value={r.unit === null ? null : Math.round(r.unit * r.qty * 100) / 100} disabled={!canEdit} label={`Total for ${r.title}`} onChange={(v) => setLineTotal(i, v)} /></td>
							<td><Availability v={r.available} branch={r.branch} /></td>
							<td>{canEdit && <button className="btn ghost icon sm" onClick={() => setD({ ...d, rows: d.rows.filter((_x, j) => j !== i) })} aria-label={`Remove ${r.title}`}><MdClose /></button>}</td>
						</tr>
					))}
					{!d.rows.length && <tr><td colSpan={6} className="small faint">No books yet. Add them below.</td></tr>}
				</tbody>
				<tfoot>
					<tr><td colSpan={3}>Books total</td><td className="num">{money(bookValue)}</td><td colSpan={2} /></tr>
					<tr>
						<td colSpan={3}>
							<div className="row gap-8 wrap">
								<span>Discount</span>
								<select className="input sm" style={{ width: 'auto' }} disabled={!canEdit} value={d.disc.mode} onChange={(e) => setD({ ...d, disc: { mode: e.target.value as Disc['mode'], value: e.target.value === 'pct' && server?.discount?.pct ? String(server.discount.pct) : e.target.value === 'amount' && server?.discount?.amount ? String(server.discount.amount) : '' } })} aria-label="Discount">
									<option value="auto">{server?.kind === 'bulk' ? 'by the slabs' : 'none'}</option><option value="pct">percentage</option><option value="amount">amount (₹)</option>
								</select>
								{d.disc.mode !== 'auto' && <input className="input sm num-in" type="number" min={0} disabled={!canEdit} value={d.disc.value} onChange={(e) => setD({ ...d, disc: { ...d.disc, value: e.target.value } })} aria-label={d.disc.mode === 'pct' ? 'Discount %' : 'Discount amount'} placeholder={d.disc.mode === 'pct' ? '%' : '₹'} />}
								{d.disc.mode === 'auto' && server?.discount?.amount && !booksChanged ? <span className="xs faint">{server.discount.label}</span> : null}
							</div>
						</td>
						<td className="num">{discAmt === null ? <span className="xs faint">on save</span> : discAmt ? `− ${money(discAmt)}` : 'none'}</td><td colSpan={2} />
					</tr>
					<tr>
						<td colSpan={3}>
							<div className="row gap-8 wrap">
								<span>{intl ? 'Postage abroad' : 'Postage'}</span>
								<select className="input sm" style={{ width: 'auto' }} disabled={!canEdit} value={d.post.mode} onChange={(e) => setD({ ...d, post: { mode: e.target.value as Post['mode'], amount: e.target.value === 'charge' && server?.postage ? String(server.postage) : '' } })} aria-label="Postage">
									<option value="auto">{intl ? 'India Post tariff' : 'by the rules'}</option><option value="charge">amount (₹)</option><option value="free">free</option><option value="actuals">at actual cost</option>
								</select>
								{d.post.mode === 'charge' && <input className="input sm num-in" type="number" min={0} disabled={!canEdit} value={d.post.amount} onChange={(e) => setD({ ...d, post: { ...d.post, amount: e.target.value } })} aria-label="Postage amount" placeholder="₹" />}
							</div>
							{d.post.mode === 'auto' && !dirty && <div className="xs faint mt-4">
								{intl ? (ab.tariffCountry && ab.postage != null ? `India Post ${ab.source === 'tariff' ? ab.service || '' : 'air parcel'} to ${ab.tariffCountry}, ${est ? 'about ' : ''}${ab.grams ? `${(ab.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : ''}${(ab.packages || 0) > 1 ? `, ${ab.packages} packages` : ''}${ab.gstPct ? `, incl. ${ab.gstPct}% GST` : ''}${est ? ' — estimated from the book sizes; the reply says it is confirmed at dispatch' : ab.given ? ' — from the parcel weight you gave' : ''}`
									: ab.notAvailable ? `India Post does not deliver to ${ab.tariffCountry} (Not available in the tariff)` : !ab.country ? 'Needs the country' : !ab.tariffCountry ? `${ab.country} is not in the India Post tariff` : `Needs a weight${ab.missingWeights?.length ? ` for ${ab.missingWeights.join(', ')}` : ''}`)
									: server?.postageMode === 'actuals' ? `Extra, at actual cost: ${server?.postageWhy || 'rule'}` : server?.postageWhy || ''}
							</div>}
							{intl && (
								<div className="row gap-8 wrap mt-4">
									<span className="xs faint">Country</span>
									<input className="input sm" list={`intl-countries-${emailId}`} style={{ width: 170 }} disabled={!canEdit} value={d.country} onChange={(e) => setD({ ...d, country: e.target.value })} placeholder="country" aria-label="Country" />
									<datalist id={`intl-countries-${emailId}`}>{(countries.data || []).map((c: string) => <option key={c} value={c} />)}</datalist>
									<span className="xs faint">Parcel weighed</span>
									<input className="input sm parcel-in" type="number" min={1} disabled={!canEdit} placeholder="grams" value={d.grams} onChange={(e) => setD({ ...d, grams: e.target.value })} aria-label="Parcel weight in grams" title="The weight of the packed parcel in grams, if it has been weighed; empty uses the estimate from the books" />
								</div>
							)}
						</td>
						<td className="num">{postMode === 'actuals' ? 'at actuals' : postMode === 'free' ? 'Free' : postAmt === null ? <span className="xs faint">{dirty ? 'on save' : 'to confirm'}</span> : `${est ? '≈ ' : ''}${money(postAmt)}`}</td><td colSpan={2} />
					</tr>
					<tr className="grand"><td colSpan={3}>{postMode === 'actuals' ? 'Grand total for the books (postage extra, at actual cost)' : est ? 'Grand total (about; postage confirmed at dispatch)' : 'Grand total (amount to pay)'}</td><td className="num">{grand === null ? (dirty ? <span className="xs faint">on save</span> : 'to confirm') : `${est ? '≈ ' : ''}${money(grand)}`}</td><td colSpan={2} /></tr>
				</tfoot>
			</table></div>
			{canEdit && <div className="row gap-8 mt-8"><MdAdd className="faint" /><BookSearch onPick={(b) => d.rows.some((r) => r.code === b.code) ? toast(`${b.name} is already in the table`) : setD({ ...d, rows: [...d.rows, { code: b.code, qty: 1, qty_stated: true, title: b.name, hindi: b.hindi_title, unit: b.price ?? null, listUnit: b.price ?? null, available: null }] })} /></div>}
			<div className="row gap-8 mt-8 wrap">
				<input className="input sm grow" disabled={!canEdit} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="Note for staff about these prices (not sent)" aria-label="Note" />
				{canEdit0 && !final && <button className="btn sm" disabled={!dirty || put.isPending} onClick={() => put.mutate(body('save'))}><MdSave /> {put.isPending ? 'Saving…' : 'Save'}</button>}
				{canEdit0 && !final && <button className="btn primary sm" disabled={put.isPending || !d.rows.length} onClick={() => put.mutate(body('finalize'))} title="Save and lock the table: the reply uses it as it is, and prices do not change with the book list"><MdLock /> Finalise</button>}
				{canEdit0 && final && <button className="btn sm" disabled={put.isPending} onClick={() => put.mutate({ action: 'reopen' })}><MdLockOpen /> Reopen to change</button>}
				{dirty && canEdit && <button className="btn ghost sm" onClick={() => setD(draftOf(server))}>Undo changes</button>}
			</div>
			{final && <div className="xs mt-8 faint">This table is final: the reply uses these prices, discount and postage as they are. Reopen it to change anything.</div>}
			{flagged > 0 && <div className="xs mt-8 qty-flag">{flagged} quantit{flagged > 1 ? 'ies were' : 'y was'} not given by the reader: 1 is assumed. Check before sending.</div>}
			{server?.unmatched?.length > 0 && <div className="xs mt-8" style={{ color: 'var(--amber)' }}>Not found in the book list: {server.unmatched.join(', ')}. Add the right book above.</div>}
			{server?.missing?.length > 0 && <div className="xs mt-8" style={{ color: 'var(--amber)' }}>No price for {server.missing.join(', ')}: type a price in the table, add it in Master data → Books, or answer the question in the reply.</div>}
		</div>
	);
}

/** A rupee figure that can be typed over; an empty box goes back to the book-list figure. */
function MoneyIn({ value, disabled, label, onChange, hand, placeholder }: { value: number | null; disabled: boolean; label: string; onChange: (v: string) => void; hand?: boolean; placeholder?: string }) {
	const [v, setV] = useState(value === null ? '' : String(value));
	const [focus, setFocus] = useState(false);
	useEffect(() => { if (!focus) setV(value === null ? '' : String(value)); }, [value, focus]);
	if (disabled) return <>{value === null ? '–' : money(value)}</>;
	return <input className={`input sm money-in ${hand ? 'hand' : ''}`} type="number" min={0} step="0.01" value={v} placeholder={placeholder} aria-label={label}
		onFocus={() => setFocus(true)} onBlur={() => { setFocus(false); if (v !== (value === null ? '' : String(value))) onChange(v); }}
		onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} onChange={(e) => setV(e.target.value)} />;
}
