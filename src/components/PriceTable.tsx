/**
 * The price table in a reply. Staff can change books and quantities: a book is found in the catalogue by code or
 * title, the unit price is always the one in the book list (read-only), totals change at once, and the reply is
 * rebuilt with the new table (Recompose uses it too). A quantity the reader did not state is 1 and flagged.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAdd, MdClose, MdRestartAlt } from 'react-icons/md';
import { api } from '../api/client';
import { useToast } from '../contexts/ToastContext';

const money = (n: number | null | undefined) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
type Row = { code: string; qty: number; qty_stated: boolean; title: string; hindi?: string | null; unit: number | null; available: boolean | null; branch?: string | null; parts?: { code: string; title: string; copies: number }[] };
const rowsOf = (t: any): Row[] => (t?.lines || []).map((l: any) => ({ code: l.code, qty: l.qty, qty_stated: l.qty_stated, title: l.title, hindi: l.hindi, unit: l.unit, available: l.available, branch: l.branch, parts: l.parts }));
const partsLabel = (parts?: Row['parts']) => (!parts?.length ? '' : parts.length === 1 && parts[0].copies > 1 ? `${parts[0].copies} copies of ${parts[0].code} ${parts[0].title}` : `Books: ${parts.map((x) => `${x.code} ${x.title}${x.copies > 1 ? ` ×${x.copies}` : ''}`).join('; ')}`);
const key = (rows: Row[]) => JSON.stringify(rows.map((r) => [r.code, r.qty]));

export function Availability({ v, branch }: { v: boolean | null; branch?: string | null }) {
	if (v === null) return <span className="xs faint" title="Stock not uploaded">not known</span>;
	return <span className={`avail ${v ? 'yes' : 'no'}`}>{v ? 'Available' : 'Currently unavailable'}{branch ? <span className="xs faint"> · also at {branch}</span> : null}</span>;
}

/** The table as it appears in the reply (read-only), where the draft has {{PRICE_TABLE}}. */
export function PriceTableView({ table, hindi }: { table: any; hindi?: boolean }) {
	if (!table?.lines?.length) return <div className="xs faint">[price table: no books yet]</div>;
	const L = (en: string, hi: string) => (hindi ? hi : en);
	const foot: [string, string][] = [];
	const extra = (table.discount && table.discount.amount) || (table.postage !== null && table.kind !== 'international');
	if (extra) foot.push([L('Books total', 'पुस्तकों का मूल्य'), money(table.bookValue)]);
	if (table.discount?.amount) foot.push([`${L('Discount', 'छूट')} (${table.discount.label})`, `− ${money(table.discount.amount)}`]);
	if (table.postage !== null && table.kind !== 'international') foot.push([L('Postage', 'डाक खर्च'), table.postage === 0 ? L('Free', 'निःशुल्क') : money(table.postage)]);
	const ab = table.abroad;
	if (table.kind === 'international' && ab?.postage != null) foot.push([L(`Postage by India Post air parcel to ${ab.tariffCountry} (${(ab.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg${ab.parcels > 1 ? `, ${ab.parcels} parcels` : ''}, incl. ${ab.gstPct}% GST)`, `इंडिया पोस्ट डाक व्यय — ${ab.tariffCountry} (${ab.gstPct}% जीएसटी सहित)`), money(ab.postage)]);
	foot.push([table.kind === 'bulk' || extra || ab?.postage != null ? L('Grand total (amount to pay)', 'कुल देय राशि') : L('Grand total', 'कुल योग'), table.total === null ? L('to confirm', 'पुष्टि होनी है') : money(table.total)]);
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

export function PriceTableEditor({ emailId, table, canEdit, header }: { emailId: number; table: any; canEdit: boolean; header?: React.ReactNode }) {
	const toast = useToast();
	const qc = useQueryClient();
	const [rows, setRows] = useState<Row[]>(rowsOf(table));
	const [server, setServer] = useState<any>(table);
	const savedKey = useRef(key(rowsOf(table)));
	useEffect(() => { setRows(rowsOf(table)); setServer(table); savedKey.current = key(rowsOf(table)); }, [table]);
	const save = useMutation({
		mutationFn: (body: any) => api(`/emails/${emailId}/price-items`, { method: 'PUT', body }),
		onSuccess: (t: any) => { setServer(t); savedKey.current = key(rowsOf(t)); setRows(rowsOf(t)); qc.invalidateQueries({ queryKey: ['email', emailId] }); qc.invalidateQueries({ queryKey: ['emails'] }); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	// save a moment after the last change
	const k = key(rows);
	useEffect(() => {
		if (k === savedKey.current || !canEdit) return;
		const t = setTimeout(() => save.mutate({ items: rows.map((r) => ({ code: r.code, qty: r.qty })) }), 700);
		return () => clearTimeout(t);
	}, [k]); // eslint-disable-line react-hooks/exhaustive-deps
	const bookValue = useMemo(() => rows.reduce((a, r) => a + (r.unit === null ? 0 : r.unit * r.qty), 0), [rows]);
	const settled = k === savedKey.current && !save.isPending;
	const setQty = (i: number, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, qty: Math.max(1, Math.min(100000, Math.round(Number(v) || 1))), qty_stated: true } : r)));
	const flagged = rows.filter((r) => !r.qty_stated).length;
	return (
		<div className="price-editor">
			<div className="row-between">
				<span className="small"><b>Price table</b> <span className="xs faint">prices from the book list{server?.stockAsOf ? ` · stock as of ${server.stockAsOf}` : ''}{server?.edited ? ' · changed by hand' : ''}</span></span>
				<span className="row gap-8">{header}{canEdit && server?.edited && <button className="btn ghost sm" disabled={save.isPending} onClick={() => save.mutate({ reset: true })} title="Use the books and quantities from the email again"><MdRestartAlt /> From the email</button>}</span>
			</div>
			<div className="table-wrap mt-8"><table className="table price-table">
				<thead><tr><th>Book</th><th className="num">Quantity</th><th className="num">Price (₹)</th><th className="num">Total (₹)</th><th>Availability</th><th /></tr></thead>
				<tbody>
					{rows.map((r, i) => (
						<tr key={`${r.code}-${i}`}>
							<td className="small">{r.title}{r.parts?.length ? <span className="badge set-badge">set</span> : null}{r.hindi ? <div className="xs faint">{r.hindi}</div> : null}<div className="xs faint mono">code {r.code}</div>{r.parts?.length ? <div className="xs faint">{partsLabel(r.parts)}</div> : null}</td>
							<td className="num">
								<input className={`input sm qty ${!r.qty_stated ? 'flag' : ''}`} type="number" min={1} value={r.qty} disabled={!canEdit} onChange={(e) => setQty(i, e.target.value)} aria-label={`Quantity of ${r.title}`} />
								{!r.qty_stated && <div className="xs qty-flag" title="The reader did not say how many; 1 is assumed">not stated, 1 assumed</div>}
							</td>
							<td className="num small">{r.unit === null ? <span className="fact-missing">no price</span> : money(r.unit)}</td>
							<td className="num small">{r.unit === null ? '–' : money(r.unit * r.qty)}</td>
							<td><Availability v={r.available} branch={r.branch} /></td>
							<td>{canEdit && <button className="btn ghost icon sm" onClick={() => setRows(rows.filter((_x, j) => j !== i))} aria-label={`Remove ${r.title}`}><MdClose /></button>}</td>
						</tr>
					))}
					{!rows.length && <tr><td colSpan={6} className="small faint">No books yet. Add them below.</td></tr>}
				</tbody>
				<tfoot>
					<tr><td colSpan={3}>Books total</td><td className="num">{money(bookValue)}</td><td colSpan={2} /></tr>
					{server?.kind === 'bulk' && <tr><td colSpan={3}>Discount {settled && server?.discount?.amount ? `(${server.discount.label})` : ''}</td><td className="num">{!settled ? '…' : server?.discount?.amount ? `− ${money(server.discount.amount)}` : 'none'}</td><td colSpan={2} /></tr>}
					{server?.kind !== 'international' && <tr><td colSpan={3}>Postage</td><td className="num">{!settled ? '…' : server?.postage === 0 ? 'Free' : money(server?.postage)}</td><td colSpan={2} /></tr>}
					{server?.kind === 'international' && <tr><td colSpan={3}>India Post air parcel{server?.abroad?.tariffCountry ? ` to ${server.abroad.tariffCountry}` : ''}{server?.abroad?.grams ? `, ${(server.abroad.grams / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : ''}{server?.abroad?.parcels > 1 ? `, ${server.abroad.parcels} parcels` : ''} (incl. {server?.abroad?.gstPct ?? 18}% GST)</td><td className="num">{!settled ? '…' : server?.abroad?.postage != null ? money(server.abroad.postage) : 'to confirm'}</td><td colSpan={2} className="xs faint">{server?.abroad?.postage == null ? (!server?.abroad?.country ? 'needs the country' : !server?.abroad?.tariffCountry ? 'country not in the tariff' : `needs a weight${server.abroad.missingWeights?.length ? ` for ${server.abroad.missingWeights.join(', ')}` : ''}`) : ''}</td></tr>}
					<tr className="grand"><td colSpan={3}>{server?.kind === 'international' && server?.total == null ? 'Grand total (postage to confirm)' : 'Grand total (amount to pay)'}</td><td className="num">{!settled ? '…' : server?.total === null ? 'to confirm' : money(server?.total)}</td><td colSpan={2} /></tr>
				</tfoot>
			</table></div>
			{canEdit && <div className="row gap-8 mt-8"><MdAdd className="faint" /><BookSearch onPick={(b) => rows.some((r) => r.code === b.code) ? toast(`${b.name} is already in the table`) : setRows([...rows, { code: b.code, qty: 1, qty_stated: true, title: b.name, hindi: b.hindi_title, unit: b.price ?? null, available: null }])} /></div>}
			{flagged > 0 && <div className="xs mt-8 qty-flag">{flagged} quantit{flagged > 1 ? 'ies were' : 'y was'} not given by the reader: 1 is assumed. Check before sending.</div>}
			{server?.unmatched?.length > 0 && <div className="xs mt-8" style={{ color: 'var(--amber)' }}>Not found in the book list: {server.unmatched.join(', ')}. Add the right book above.</div>}
			{server?.missing?.length > 0 && <div className="xs mt-8" style={{ color: 'var(--amber)' }}>No price for {server.missing.join(', ')}: add it in Master data → Books, or answer the question in the reply.</div>}
		</div>
	);
}
