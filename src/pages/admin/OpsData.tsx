/**
 * Master data → Sets only: what replies use from the Gita Press operations playbook.
 * Sets and combos (one line in the price table, available when every book is), the price change log (the latest
 * dated price wins), book weights and the India Post international tariff by weight (postage abroad). Each can be
 * replaced by uploading its workbook.
 */
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdCalculate, MdUpload } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader, SortTh, useSort } from '../../components/ui';
import { COLORS, fmtDate } from '../../lib/format';
import { fileToBase64 } from '../../lib/purposes';

const inr = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

export function UploadButton({ path, label, onDone }: { path: string; label: string; onDone: (r: any) => void }) {
	const toast = useToast();
	const ref = useRef<HTMLInputElement>(null);
	const up = useMutation({
		mutationFn: async (f: File) => api(path, { body: { fileName: f.name, type: f.type, data: await fileToBase64(f) } }),
		onSuccess: onDone, onError: (e: any) => toast(e.message, 'error'),
	});
	return (
		<>
			<input ref={ref} type="file" accept=".xlsx,.xlsm,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ''; }} />
			<button className="btn sm" disabled={up.isPending} onClick={() => ref.current?.click()}><MdUpload /> {up.isPending ? 'Reading…' : label}</button>
		</>
	);
}

export default function OpsData() {
	const toast = useToast();
	const qc = useQueryClient();
	const { can } = useAuth();
	const manager = can('manager');
	const { data, isLoading } = useQuery({ queryKey: ['master-ops'], queryFn: () => api('/master/ops') });
	const done = (msg: string) => () => { qc.invalidateQueries({ queryKey: ['master-ops'] }); toast(msg); };
	const [setFilter, setSetFilter] = useState('');
	const [weight, setWeight] = useState({ code: '', g: '' });
	const saveWeight = useMutation({ mutationFn: () => api(`/master/ops/weights/${encodeURIComponent(weight.code)}`, { method: 'PUT', body: { weight: weight.g } }), onSuccess: () => { setWeight({ code: '', g: '' }); done('Weight saved')(); }, onError: (e: any) => toast(e.message, 'error') });
	if (isLoading || !data) return <Loader />;
	const sets = data.sets.filter((s: any) => !setFilter || `${s.code} ${s.title_en} ${s.title_hi} ${s.codes.join(' ')}`.toLowerCase().includes(setFilter.toLowerCase()));
	return (
		<div className="col gap-16">
			<Card title="Sets and combos" accent={COLORS.saffron}
				sub="A set (CB003 = 26 + 27), a combo of different books or a pack of copies (CB048 = 3 × 787) is one line in a reply's price table, at its own price or the sum of its books, with the books named. It is available when every book is in stock at Gorakhpur, or stock is held under the set code itself."
				actions={manager && <UploadButton path="/master/ops/sets/upload" label="Upload the combo list" onDone={(r) => done(`${r.sets} sets loaded`)()} />}>
				<div className="row gap-8 mb-8"><input className="input sm" style={{ maxWidth: 320 }} placeholder="Find a set by code, title or book code" value={setFilter} onChange={(e) => setSetFilter(e.target.value)} /><span className="xs faint">{data.sets.filter((s: any) => s.source === 'combo').length} from the combo list, {data.sets.filter((s: any) => s.source === 'suchi').length} from the Suchi{data.sets.some((s: any) => s.source === 'legacy') ? `, ${data.sets.filter((s: any) => s.source === 'legacy').length} old Amazon combo codes to confirm (add them to the combo list to replace)` : ''}</span></div>
				<SetsTable rows={sets} />
			</Card>

			<Card title="Price change log" accent={COLORS.maroon}
				sub="When a book's price changes, the latest dated row here is the price replies use; then the Suchi, then the price list, then the Gorakhpur stock rate."
				actions={manager && <UploadButton path="/master/ops/price-changes/upload" label="Upload the price change log" onDone={(r) => done(`${r.rows} price changes read`)()} />}>
				<div className="small mb-8">{data.priceChanges.rows} changes for {data.priceChanges.codes} books; latest {data.priceChanges.latest ? fmtDate(data.priceChanges.latest) : '–'}.</div>
				<PriceLogTable rows={data.priceChanges.recent} />
			</Card>

			{data.asins && (
				<Card title="Amazon ASINs" accent={COLORS.maroon}
					sub="An ASIN, ISBN or amazon.in/dp/ link in an email is read into the price table as the book or set it is listed under. From the Amazon master playbook and the Amazon links in Book links; upload the ASIN master (an ASIN column and a code or SKU column) to add more."
					actions={manager && <UploadButton path="/master/ops/asins/upload" label="Upload ASINs" onDone={(r) => done(`${r.asins} ASINs saved`)()} />}>
					<div className="small">{data.asins.n.toLocaleString('en-IN')} ASINs for {data.asins.codes.toLocaleString('en-IN')} codes{data.asins.from_links ? ` (${data.asins.from_links.toLocaleString('en-IN')} from the book links)` : ''}.</div>
				</Card>
			)}

			<SizesCard sizes={data.sizes} manager={manager} onSaved={done('Book sizes and weights saved: replies abroad are being worked out again')} />

			<Card title="Book weights" accent={COLORS.teal}
				sub={`A book's own weight, used before the estimate from its size. ${data.weights.known} of ${data.weights.books} books have one. Postage abroad itself is under Freight charges → International.`}
				actions={manager && <UploadButton path="/master/ops/weights/upload" label="Upload weights" onDone={(r) => done(`${r.books} weights saved`)()} />}>
				<div className="row gap-8 mb-8">
					<input className="input sm" style={{ width: 110 }} placeholder="Code" value={weight.code} onChange={(e) => setWeight({ ...weight, code: e.target.value })} aria-label="Book code" />
					<input className="input sm" style={{ width: 130 }} type="number" placeholder="Weight (g)" value={weight.g} onChange={(e) => setWeight({ ...weight, g: e.target.value })} aria-label="Weight in grams" />
					<button className="btn sm" disabled={!weight.code || !weight.g || saveWeight.isPending} onClick={() => saveWeight.mutate()}>Save</button>
				</div>
				<div className="xs faint mb-8">A sheet with a code column and a weight column (grams, or kg in the heading) can be uploaded.</div>
				<WeightsTable rows={data.weights.list} />
			</Card>
		</div>
	);
}

const grams = (n: number | null | undefined) => (n === null || n === undefined ? '–' : n >= 1000 ? `${(n / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg` : `${n} g`);

/** Book sizes and weights: a range per Suchi size; a book is placed in its range by its pages. */
function SizesCard({ sizes, manager, onSaved }: { sizes: any[]; manager: boolean; onSaved: () => void }) {
	const toast = useToast();
	const [rows, setRows] = useState<any[] | null>(null);
	const view = rows || sizes;
	const changed = !!rows && JSON.stringify(rows.map(strip)) !== JSON.stringify(sizes.map(strip));
	const save = useMutation({
		mutationFn: () => api('/master/ops/sizes', { method: 'PUT', body: { rows: view.map(strip) } }),
		onSuccess: () => { setRows(null); onSaved(); }, onError: (e: any) => toast(e.message, 'error'),
	});
	const set = (i: number, k: string, v: string) => setRows(view.map((r, j) => (j === i ? { ...r, [k]: v === '' ? null : v } : r)));
	const num = (i: number, k: string, ph?: string) => (
		<input className="input sm num-in" type="number" min={0} disabled={!manager} value={view[i][k] ?? ''} placeholder={ph} onChange={(e) => set(i, k, e.target.value)} aria-label={`${view[i].size} ${k}`} />
	);
	return (
		<Card title="Book sizes and weights" accent={COLORS.saffron}
			sub="For postage abroad, a book without its own weight is weighed by its Suchi size: a book as thin as the thinnest of its size weighs the bottom of the range, one as thick as the thickest the top, and the rest in between by pages (the thinnest and thickest 5% of the book list are left out, so a stray entry does not stretch the scale). Replies then give the postage as an estimate, confirmed at dispatch. Pages left empty come from the book list."
			actions={manager && <span className="row gap-8">{changed && <button className="btn ghost sm" onClick={() => setRows(null)}>Undo</button>}<button className="btn sm primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>Save sizes</button></span>}>
			<div className="table-wrap"><table className="table sizes-table">
				<thead><tr><th>Size</th><th className="num">From (g)</th><th className="num">To (g)</th><th className="num">Pages at the bottom</th><th className="num">Pages at the top</th><th className="num">Books</th><th>A typical book</th></tr></thead>
				<tbody>{view.map((r: any, i: number) => (
					<tr key={r.size}>
						<td className="small"><b>{r.size}</b>{r.size_hi ? <div className="xs faint">{r.size_hi}</div> : null}</td>
						<td className="num">{num(i, 'from_g')}</td>
						<td className="num">{num(i, 'to_g')}</td>
						<td className="num">{Number(r.from_g) < Number(r.to_g) ? num(i, 'pages_lo', r.span?.lo != null ? String(r.span.lo) : '–') : <span className="xs faint">one weight</span>}</td>
						<td className="num">{Number(r.from_g) < Number(r.to_g) ? num(i, 'pages_hi', r.span?.hi != null ? String(r.span.hi) : '–') : null}</td>
						<td className="num small">{r.span?.books ?? 0}{r.weighed ? <div className="xs faint">{r.weighed} weighed</div> : null}</td>
						<td className="small">{r.typical && !rows ? <>{r.typical.pages} pages ≈ <b>{grams(r.typical.grams)}</b></> : rows ? <span className="xs faint">after saving</span> : '–'}</td>
					</tr>
				))}</tbody>
			</table></div>
			<div className="xs faint mt-8">The ranges you set: Small under 250 g, Medium up to 1 kg, Large 1–3 kg, Jumbo over 3 kg. Jumbo needs a top weight to place books in it; Tiny, Matchbox and Sticker have one weight each (set From and To the same). The discount PDF shows these weights to readers.</div>
		</Card>
	);
}
const strip = (r: any) => ({ size: r.size, size_hi: r.size_hi, from_g: r.from_g === null ? null : Number(r.from_g), to_g: r.to_g === null ? null : Number(r.to_g), pages_lo: r.pages_lo === null || r.pages_lo === undefined ? null : Number(r.pages_lo), pages_hi: r.pages_hi === null || r.pages_hi === undefined ? null : Number(r.pages_hi) });

/**
 * India Post postage abroad: the international tariff summary, a postage calculator and the per-country band viewer.
 * Self-contained (its own queries), rendered under Master data → Freight charges → International.
 */
export function IntlTariffCard({ manager }: { manager: boolean }) {
	const toast = useToast();
	const qc = useQueryClient();
	const [calc, setCalc] = useState({ country: 'USA', grams: '1000' });
	const [band, setBand] = useState<string>('');
	const { data } = useQuery({ queryKey: ['master-ops'], queryFn: () => api('/master/ops') });
	const countries = useQuery({ queryKey: ['master-ops-countries'], queryFn: () => api('/master/ops/countries') });
	const bands = useQuery({ queryKey: ['tariff-bands', band], enabled: !!band, queryFn: () => api(`/master/ops/tariff/${encodeURIComponent(band)}`) });
	const postage = useQuery({
		queryKey: ['postage', calc.country, calc.grams], enabled: !!calc.country && Number(calc.grams) > 0,
		queryFn: () => api(`/master/ops/postage?country=${encodeURIComponent(calc.country)}&grams=${Number(calc.grams)}`), retry: false,
	});
	const done = (msg: string) => () => { qc.invalidateQueries({ queryKey: ['master-ops'] }); qc.invalidateQueries({ queryKey: ['master-ops-countries'] }); toast(msg); };
	if (!data) return <Loader />;
	return (
		<Card title="India Post postage abroad" accent={COLORS.navy}
			sub={`India Post international tariff by weight: ${data.tariff.countries} countries, ${(data.tariff.bands?.n || 0).toLocaleString('en-IN')} bands of 100 g up to ${((data.tariff.bands?.top || 0) / 1000).toLocaleString('en-IN')} kg, each with the delivery charge to add, the number of packages and the service (${(data.tariff.services || []).map((x: any) => x.service).join(', ')}). ${data.abroad.tariffGstPct ? `${data.abroad.tariffGstPct}% GST is added; ` : 'No GST is added on top (change in the card above); '}packing ${data.abroad.packingGrams} g is added to the books. ${data.tariff.notAvailable?.length ? `Not available: ${data.tariff.notAvailable.join(', ')}.` : ''}${data.tariff.updated ? ` Loaded ${fmtDate(data.tariff.updated)}.` : ''}`}
			actions={manager && <UploadButton path="/master/ops/tariff/upload" label="Upload the tariff" onDone={(r) => done(`${r.countries} countries loaded${r.bands ? ` (${r.bands.toLocaleString('en-IN')} weight bands)` : ''}`)()} />}>
			<div className="small mb-8"><MdCalculate /> <b>Postage calculator</b></div>
			<div className="row gap-8 wrap">
				<select className="input sm" style={{ width: 'auto', maxWidth: 260 }} value={calc.country} onChange={(e) => setCalc({ ...calc, country: e.target.value })} aria-label="Country">
					{(countries.data || []).map((c: any) => <option key={c.country} value={c.country}>{c.country}{c.post_name && c.post_name !== c.country ? ` (${c.post_name})` : ''}</option>)}
				</select>
				<input className="input sm" type="number" style={{ width: 120 }} value={calc.grams} onChange={(e) => setCalc({ ...calc, grams: e.target.value })} aria-label="Weight in grams" /> <span className="small">g</span>
				<button className="btn ghost sm" onClick={() => setBand(band === calc.country ? '' : calc.country)}>{band === calc.country ? 'Hide' : 'See'} every band</button>
			</div>
			{postage.data && postage.data.available === false && <div className="small mt-12" style={{ color: 'var(--red)' }}>India Post does not deliver to {postage.data.country} at present (Not available).</div>}
			{postage.data && postage.data.available !== false && (
				<div className="postage-result mt-12">
					<div className="xs faint">{postage.data.source === 'tariff' ? `India Post ${(postage.data.services || []).join(' + ')}` : 'India Post air parcel (old tariff)'} to {postage.data.country}, {Number(postage.data.grams).toLocaleString('en-IN')} g{postage.data.packages > 1 ? `, ${postage.data.packages} packages` : postage.data.parcels > 1 ? ` in ${postage.data.parcels} parcels` : ''}</div>
					<div className="row gap-16 mt-4"><span className="small">Charge {inr(postage.data.net)}</span>{postage.data.gst ? <span className="small">GST {inr(postage.data.gst)}</span> : null}<b>Total {inr(postage.data.total)}</b></div>
				</div>
			)}
			{postage.error && <div className="xs mt-8" style={{ color: 'var(--red)' }}>{(postage.error as any).message}</div>}
			{band && bands.data && <BandTable rows={bands.data.bands} />}
		</Card>
	);
}

/** Sortable record tables (click a heading to sort; click again to reverse). */
function SetsTable({ rows }: { rows: any[] }) {
	const { sorted, sort, onSort } = useSort(rows);
	return (
		<div className="table-wrap" style={{ maxHeight: 360 }}><table className="table">
			<thead><tr><SortTh k="code" sort={sort} onSort={onSort}>Code</SortTh><SortTh k="title_en" sort={sort} onSort={onSort}>Set</SortTh><SortTh k="kind" sort={sort} onSort={onSort}>Kind</SortTh><th>Books</th><SortTh k="copies" className="num" sort={sort} onSort={onSort}>Copies</SortTh></tr></thead>
			<tbody>{sorted.map((s: any) => (
				<tr key={s.code}><td className="mono small">{s.code}</td><td className="small">{s.title_en || '–'}{s.title_hi ? <div className="xs faint">{s.title_hi}</div> : null}</td><td className="xs">{s.kind || (s.source === 'combo' ? '' : 'From the Suchi')}</td><td className="xs mono">{s.codes.join(', ')}</td><td className="num small">{s.copies > 1 ? `× ${s.copies}` : ''}</td></tr>
			))}</tbody>
		</table></div>
	);
}

function PriceLogTable({ rows }: { rows: any[] }) {
	const { sorted, sort, onSort } = useSort(rows);
	return (
		<div className="table-wrap" style={{ maxHeight: 300 }}><table className="table">
			<thead><tr><SortTh k="date" sort={sort} onSort={onSort}>Date</SortTh><SortTh k="code" sort={sort} onSort={onSort}>Code</SortTh><SortTh k="name" sort={sort} onSort={onSort}>Book</SortTh><SortTh k="prev" className="num" sort={sort} onSort={onSort}>Before</SortTh><SortTh k="cur" className="num" sort={sort} onSort={onSort}>Now</SortTh></tr></thead>
			<tbody>{sorted.map((r: any) => <tr key={`${r.code}-${r.date}`}><td className="xs nowrap">{fmtDate(r.date)}</td><td className="mono small">{r.code}</td><td className="small">{r.name}</td><td className="num small">{inr(r.prev)}</td><td className="num small"><b>{inr(r.cur)}</b></td></tr>)}</tbody>
		</table></div>
	);
}

function WeightsTable({ rows }: { rows: any[] }) {
	const { sorted, sort, onSort } = useSort(rows);
	return (
		<div className="table-wrap" style={{ maxHeight: 240 }}><table className="table">
			<thead><tr><SortTh k="code" sort={sort} onSort={onSort}>Code</SortTh><SortTh k="name" sort={sort} onSort={onSort}>Book</SortTh><SortTh k="weight_g" className="num" sort={sort} onSort={onSort}>Weight</SortTh></tr></thead>
			<tbody>{sorted.map((w: any) => <tr key={w.code}><td className="mono small">{w.code}</td><td className="small">{w.name}</td><td className="num small">{w.weight_g} g</td></tr>)}</tbody>
		</table></div>
	);
}

function BandTable({ rows }: { rows: any[] }) {
	const { sorted, sort, onSort } = useSort(rows);
	return (
		<div className="table-wrap mt-12" style={{ maxHeight: 280 }}><table className="table">
			<thead><tr><SortTh k="top_g" className="num" sort={sort} onSort={onSort}>Up to</SortTh><SortTh k="charge" className="num" sort={sort} onSort={onSort}>Charge</SortTh><SortTh k="packages" className="num" sort={sort} onSort={onSort}>Packages</SortTh><SortTh k="service" sort={sort} onSort={onSort}>Service</SortTh></tr></thead>
			<tbody>{sorted.map((b: any) => <tr key={b.top_g}><td className="num small">{b.top_g >= 1000 ? `${(b.top_g / 1000).toLocaleString('en-IN')} kg` : `${b.top_g} g`}</td><td className="num small">{b.charge === null ? 'Not available' : inr(b.charge)}</td><td className="num small">{b.packages}</td><td className="small">{b.service || '–'}</td></tr>)}</tbody>
		</table></div>
	);
}
